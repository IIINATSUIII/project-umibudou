/**
 * 公開問診票のサーバー側一時保存ストア（Issue #163）。
 *
 * 設計方針（#124 の個人情報・健康情報管理と整合）:
 * - 提出済み問診（questionnaires）とは別の保存領域に保管し、提出数・受付・来店数に影響させない。
 * - Google Sheets には複製せず、PostgreSQL またはサーバー側ローカルJSONにのみ短期間保管する。
 * - 再開コードは 120bit（Crockford Base32 24文字）の推測困難な値とし、DB/ファイルには SHA-256 ハッシュのみ保存する。
 * - 再開期限は「保存から24時間」と「予約の問診URL有効期限」の早い方とし、期限切れのデータは定期ジョブで削除する。
 */

import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { query, withTransaction } from './db'
import { withStoreWriteLock } from './storeLock'
import { getQuestionnaireExpiry } from './questionnaireToken'
import { assertLocalJsonStoreAllowed } from './dataStoreSelection'

export const QUESTIONNAIRE_DRAFT_STEPS = [
  'basic',
  'health',
  'today',
  'experience',
  'agree',
] as const

export type QuestionnaireDraftStep = (typeof QUESTIONNAIRE_DRAFT_STEPS)[number]

/** 下書きの再開可能期間（最大24時間）。予約の問診URL期限がより早い場合はそちらを上限とする。 */
export const QUESTIONNAIRE_DRAFT_TTL_MS = 24 * 60 * 60 * 1000
/** 1予約あたりの下書き最小上限件数（参加人数×3 またはこの値の大きい方を上限とする）。 */
export const MIN_DRAFTS_PER_RESERVATION = 10

export class DraftStoreUnavailableError extends Error {
  constructor(message = '一時保存機能は現在の保存設定では利用できません。') {
    super(message)
    this.name = 'DraftStoreUnavailableError'
  }
}

export class DraftLimitExceededError extends Error {
  constructor(message = 'この予約の一時保存件数が上限に達しています。不要な一時保存を破棄するか、時間をおいてお試しください。') {
    super(message)
    this.name = 'DraftLimitExceededError'
  }
}

export function maxDraftsForReservation(guestCount?: number): number {
  const count = typeof guestCount === 'number' && Number.isFinite(guestCount) && guestCount > 0
    ? Math.floor(guestCount)
    : 1
  return Math.max(count * 3, MIN_DRAFTS_PER_RESERVATION)
}

const CROCKFORD_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const RESUME_CODE_BYTES = 15 // 120 bits -> 24 Base32 chars
const RESUME_CODE_LENGTH = 24
const RESUME_CODE_PATTERN = /^[0-9A-HJKMNP-TV-Z]{24}$/

const STRING_FIELDS = [
  'lastName',
  'firstName',
  'lastNameKana',
  'firstNameKana',
  'birthDate',
  'gender',
  'postalCode',
  'email',
  'address',
  'phone',
  'emergencyName',
  'emergencyRelation',
  'emergencyPhone',
  'medicationName',
  'sleepCategory',
  'conditionDetails',
  'condition',
  'cCardType',
  'cCardOrg',
  'lastDiveDate',
  'lastDivePeriod',
  'totalDives',
] as const

const NULLABLE_BOOLEAN_FIELDS = [
  'hypertension',
  'medicalCertificate',
  'heartDisease',
  'respiratoryDisease',
  'earDisease',
  'epilepsy',
  'diabetes',
  'pregnant',
  'panicDisorder',
  'medication',
  'latexAllergy',
  'alcoholLastNight',
  'alcoholToday',
  'flightWithin48h',
  'agreePhoto',
] as const

const BOOLEAN_FIELDS = [
  'hasCCard',
  'agreeRisk',
  'agreeMedical',
] as const

export type QuestionnaireDraftFormData =
  Partial<Record<(typeof STRING_FIELDS)[number], string>> &
  Partial<Record<(typeof NULLABLE_BOOLEAN_FIELDS)[number], boolean | null>> &
  Partial<Record<(typeof BOOLEAN_FIELDS)[number], boolean>> & {
    sleepHours?: number | null
  }

export interface StoredQuestionnaireDraft {
  id: string
  reservationId: string
  resumeCodeHash: string
  step: QuestionnaireDraftStep
  formData: QuestionnaireDraftFormData
  createdAt: string
  updatedAt: string
  expiresAt: string
}

export interface SavedDraftResult {
  resumeCode: string
  expiresAt: string
  updatedAt: string
  /** 既存の再開コードが期限切れ・破棄済みだったため新しい再開コードを発行した場合 true */
  rotated: boolean
}

export interface RestoredDraftResult {
  resumeCode: string
  step: QuestionnaireDraftStep
  formData: QuestionnaireDraftFormData
  expiresAt: string
  updatedAt: string
}

function draftFilePath(): string {
  assertLocalJsonStoreAllowed()
  return path.join(
    process.env.LOCAL_DATA_DIR || path.join(process.cwd(), 'data'),
    'questionnaire-drafts.json',
  )
}

function isPostgresDraftStore(): boolean {
  return process.env.DATA_STORE === 'postgres'
}

/**
 * Google Sheets 構成かを判定する。
 * サーバーレス環境ではローカル JSON にフォールバックしても複数インスタンス間で共有できず、
 * また健康情報を Sheets へ複製しない方針（#124）のため、Sheets モードでは明示的に拒否する。
 */
export function isSheetsDraftStore(): boolean {
  return (
    process.env.DATA_STORE === 'sheets' ||
    (!process.env.DATA_STORE &&
      Boolean(
        process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL &&
          process.env.GOOGLE_PRIVATE_KEY &&
          process.env.GOOGLE_SPREADSHEET_ID,
      ))
  )
}

function assertDraftStoreAvailable(): void {
  if (!isPostgresDraftStore() && isSheetsDraftStore()) {
    throw new DraftStoreUnavailableError()
  }
}

export function isQuestionnaireDraftStep(value: unknown): value is QuestionnaireDraftStep {
  return typeof value === 'string' && (QUESTIONNAIRE_DRAFT_STEPS as readonly string[]).includes(value)
}

/** 120bit エントロピーの再開コードを生成する（4文字区切りのハイフン表記）。 */
export function generateDraftResumeCode(): string {
  const bytes = randomBytes(RESUME_CODE_BYTES)
  let bits = 0
  let bitCount = 0
  let raw = ''
  for (const byte of bytes) {
    bits = (bits << 8) | byte
    bitCount += 8
    while (bitCount >= 5) {
      bitCount -= 5
      raw += CROCKFORD_ALPHABET[(bits >> bitCount) & 31]
    }
  }
  return raw.match(/.{1,4}/g)?.join('-') ?? raw
}

/** 入力された再開コードを正規化（空白・ハイフン除去、大文字化、紛らわしい文字の補正なし厳格照合）する。 */
export function normalizeDraftResumeCode(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const compact = input.normalize('NFKC').replace(/[\s\-‐‑‒–—ー−]/g, '').toUpperCase()
  if (compact.length !== RESUME_CODE_LENGTH || !RESUME_CODE_PATTERN.test(compact)) return null
  return compact
}

export function formatDraftResumeCode(compact: string): string {
  return compact.match(/.{1,4}/g)?.join('-') ?? compact
}

export function hashDraftResumeCode(compactCode: string): string {
  return createHash('sha256').update(compactCode).digest('hex')
}

function hashesMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

/** 下書きの有効期限を算出する（24時間後と予約の問診URL期限の早い方）。 */
export function computeDraftExpiry(
  reservation: { diveDate: string; questionnaireTokenExpiresAt?: string },
  nowMs = Date.now(),
): string {
  const candidates = [nowMs + QUESTIONNAIRE_DRAFT_TTL_MS]
  const tokenExpiry = reservation.questionnaireTokenExpiresAt
    ? Date.parse(reservation.questionnaireTokenExpiresAt)
    : Number.NaN
  if (Number.isFinite(tokenExpiry)) candidates.push(tokenExpiry)
  try {
    const diveExpiry = Date.parse(getQuestionnaireExpiry(reservation.diveDate))
    if (Number.isFinite(diveExpiry)) candidates.push(diveExpiry)
  } catch {
    // 呼び出し側で有効な予約のみ受け付ける
  }
  return new Date(Math.min(...candidates)).toISOString()
}

/** 下書き保存を許可する問診項目だけをホワイトリスト抽出し、長さ上限を適用する。 */
export function sanitizeDraftFormData(input: unknown): QuestionnaireDraftFormData | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const raw = input as Record<string, unknown>
  const result: QuestionnaireDraftFormData = {}

  for (const key of STRING_FIELDS) {
    const value = raw[key]
    if (typeof value === 'string') {
      const maxLen = key === 'conditionDetails' ? 1000 : 300
      result[key] = value.slice(0, maxLen)
    }
  }
  for (const key of NULLABLE_BOOLEAN_FIELDS) {
    const value = raw[key]
    if (typeof value === 'boolean' || value === null) {
      result[key] = value
    }
  }
  for (const key of BOOLEAN_FIELDS) {
    const value = raw[key]
    if (typeof value === 'boolean') {
      result[key] = value
    }
  }
  if (raw.sleepHours === null || (typeof raw.sleepHours === 'number' && Number.isFinite(raw.sleepHours))) {
    result.sleepHours = raw.sleepHours
  }
  return result
}

async function readLocalDrafts(): Promise<StoredQuestionnaireDraft[]> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(draftFilePath(), 'utf8'))
    return Array.isArray(parsed) ? (parsed as StoredQuestionnaireDraft[]) : []
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function writeLocalDrafts(rows: StoredQuestionnaireDraft[]): Promise<void> {
  const target = draftFilePath()
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, JSON.stringify(rows), { encoding: 'utf8', mode: 0o600 })
    await fs.rename(temporary, target)
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined)
    throw error
  }
}

/** 呼び出し側がロックを保持した状態で、中断された下書き専用の一時ファイルを回収する。 */
async function removeAbandonedLocalDraftWrites(): Promise<void> {
  const target = draftFilePath()
  const directory = path.dirname(target)
  const prefix = path.basename(target) + '.'
  const temporarySuffix = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  for (const entry of entries) {
    if (entry.isFile() && entry.name.startsWith(prefix) && temporarySuffix.test(entry.name.slice(prefix.length))) {
      await fs.rm(path.join(directory, entry.name), { force: true })
    }
  }
}

function isLiveDraft(row: StoredQuestionnaireDraft, nowMs: number): boolean {
  const expiry = Date.parse(row.expiresAt)
  return Number.isFinite(expiry) && expiry > nowMs
}

export async function cleanupExpiredQuestionnaireDrafts(nowMs = Date.now()): Promise<number> {
  if (isPostgresDraftStore()) {
    const result = await query('DELETE FROM questionnaire_drafts WHERE expires_at <= $1', [new Date(nowMs).toISOString()])
    return result.rowCount ?? 0
  }
  if (isSheetsDraftStore()) return 0

  return withStoreWriteLock(async () => {
    await removeAbandonedLocalDraftWrites()
    const all = await readLocalDrafts()
    const live = all.filter((row) => isLiveDraft(row, nowMs))
    if (live.length !== all.length) await writeLocalDrafts(live)
    return all.length - live.length
  })
}

export async function saveQuestionnaireDraft(params: {
  reservationId: string
  step: QuestionnaireDraftStep
  formData: QuestionnaireDraftFormData
  expiresAt: string
  existingResumeCode?: string
  maxDraftsPerReservation?: number
  nowMs?: number
}): Promise<SavedDraftResult> {
  assertDraftStoreAvailable()
  const nowMs = params.nowMs ?? Date.now()
  const nowIso = new Date(nowMs).toISOString()
  const maxDrafts = params.maxDraftsPerReservation ?? MIN_DRAFTS_PER_RESERVATION
  const hadExistingCode = Boolean(params.existingResumeCode)
  const existingCompact = params.existingResumeCode
    ? normalizeDraftResumeCode(params.existingResumeCode)
    : null
  const existingHash = existingCompact ? hashDraftResumeCode(existingCompact) : null

  if (isPostgresDraftStore()) {
    // 従来の操作時の掃除も続ける。期限切れの行は予約単位のトランザクションの外で削除する。
    await cleanupExpiredQuestionnaireDrafts(nowMs)
    return withTransaction(async (client) => {
      // 予約単位で件数確認と挿入を直列化する。予約更新や問診提出の行ロックとは独立させる。
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext('umibudou:questionnaire-draft'), hashtext($1))",
        [params.reservationId],
      )
      if (existingCompact && existingHash) {
        const updated = await client.query(
          `UPDATE questionnaire_drafts
             SET step = $1, form_data = $2::jsonb, updated_at = $3, expires_at = $4
           WHERE reservation_id = $5 AND resume_code_hash = $6 AND expires_at > $3
           RETURNING updated_at, expires_at`,
          [
            params.step,
            JSON.stringify(params.formData),
            nowIso,
            params.expiresAt,
            params.reservationId,
            existingHash,
          ],
        )
        if (updated.rowCount && updated.rowCount > 0) {
          return {
            resumeCode: formatDraftResumeCode(existingCompact),
            expiresAt: new Date(updated.rows[0].expires_at).toISOString(),
            updatedAt: new Date(updated.rows[0].updated_at).toISOString(),
            rotated: false,
          }
        }
      }

      const countResult = await client.query(
        'SELECT COUNT(*) AS count FROM questionnaire_drafts WHERE reservation_id = $1 AND expires_at > $2',
        [params.reservationId, nowIso],
      )
      if (Number(countResult.rows[0]?.count ?? 0) >= maxDrafts) {
        throw new DraftLimitExceededError()
      }

      const freshFormatted = generateDraftResumeCode()
      const freshCompact = normalizeDraftResumeCode(freshFormatted)!
      const freshHash = hashDraftResumeCode(freshCompact)
      await client.query(
        `INSERT INTO questionnaire_drafts
           (id, reservation_id, resume_code_hash, step, form_data, created_at, updated_at, expires_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $6, $7)`,
        [
          randomUUID(),
          params.reservationId,
          freshHash,
          params.step,
          JSON.stringify(params.formData),
          nowIso,
          params.expiresAt,
        ],
      )
      return {
        resumeCode: freshFormatted,
        expiresAt: params.expiresAt,
        updatedAt: nowIso,
        rotated: hadExistingCode,
      }
    })
  }

  return withStoreWriteLock(async () => {
    const live = (await readLocalDrafts()).filter((row) => isLiveDraft(row, nowMs))
    if (existingCompact && existingHash) {
      const idx = live.findIndex(
        (row) => row.reservationId === params.reservationId && hashesMatch(row.resumeCodeHash, existingHash),
      )
      if (idx >= 0) {
        live[idx] = {
          ...live[idx],
          step: params.step,
          formData: params.formData,
          updatedAt: nowIso,
          expiresAt: params.expiresAt,
        }
        await writeLocalDrafts(live)
        return {
          resumeCode: formatDraftResumeCode(existingCompact),
          expiresAt: params.expiresAt,
          updatedAt: nowIso,
          rotated: false,
        }
      }
    }

    const activeCount = live.filter((row) => row.reservationId === params.reservationId).length
    if (activeCount >= maxDrafts) {
      throw new DraftLimitExceededError()
    }

    const freshFormatted = generateDraftResumeCode()
    const freshCompact = normalizeDraftResumeCode(freshFormatted)!
    const freshHash = hashDraftResumeCode(freshCompact)
    live.push({
      id: randomUUID(),
      reservationId: params.reservationId,
      resumeCodeHash: freshHash,
      step: params.step,
      formData: params.formData,
      createdAt: nowIso,
      updatedAt: nowIso,
      expiresAt: params.expiresAt,
    })
    await writeLocalDrafts(live)
    return {
      resumeCode: freshFormatted,
      expiresAt: params.expiresAt,
      updatedAt: nowIso,
      rotated: hadExistingCode,
    }
  })
}

export async function restoreQuestionnaireDraft(
  reservationId: string,
  resumeCode: string,
  nowMs = Date.now(),
): Promise<RestoredDraftResult | null> {
  assertDraftStoreAvailable()
  const compact = normalizeDraftResumeCode(resumeCode)
  if (!compact) return null
  const formattedCode = formatDraftResumeCode(compact)
  const codeHash = hashDraftResumeCode(compact)
  const nowIso = new Date(nowMs).toISOString()

  if (isPostgresDraftStore()) {
    await cleanupExpiredQuestionnaireDrafts(nowMs)
    const result = await query(
      `SELECT step, form_data AS "formData", updated_at AS "updatedAt", expires_at AS "expiresAt"
         FROM questionnaire_drafts
        WHERE reservation_id = $1 AND resume_code_hash = $2 AND expires_at > $3`,
      [reservationId, codeHash, nowIso],
    )
    const row = result.rows[0]
    if (!row || !isQuestionnaireDraftStep(row.step)) return null
    const sanitized = sanitizeDraftFormData(row.formData)
    if (!sanitized) return null
    return {
      resumeCode: formattedCode,
      step: row.step,
      formData: sanitized,
      updatedAt: new Date(row.updatedAt).toISOString(),
      expiresAt: new Date(row.expiresAt).toISOString(),
    }
  }

  return withStoreWriteLock(async () => {
    const all = await readLocalDrafts()
    const live = all.filter((row) => isLiveDraft(row, nowMs))
    if (live.length !== all.length) {
      await writeLocalDrafts(live)
    }
    const matched = live.find(
      (row) => row.reservationId === reservationId && hashesMatch(row.resumeCodeHash, codeHash),
    )
    if (!matched || !isQuestionnaireDraftStep(matched.step)) return null
    return {
      resumeCode: formattedCode,
      step: matched.step,
      formData: matched.formData,
      updatedAt: matched.updatedAt,
      expiresAt: matched.expiresAt,
    }
  })
}

export async function deleteQuestionnaireDraft(
  reservationId: string,
  resumeCode: string,
  nowMs = Date.now(),
): Promise<boolean> {
  assertDraftStoreAvailable()
  const compact = normalizeDraftResumeCode(resumeCode)
  if (!compact) return false
  const codeHash = hashDraftResumeCode(compact)
  const nowIso = new Date(nowMs).toISOString()

  if (isPostgresDraftStore()) {
    const result = await query(
      `DELETE FROM questionnaire_drafts
        WHERE reservation_id = $1 AND resume_code_hash = $2 AND expires_at > $3`,
      [reservationId, codeHash, nowIso],
    )
    return (result.rowCount ?? 0) > 0
  }

  return withStoreWriteLock(async () => {
    const previous = await readLocalDrafts()
    const live = previous.filter((row) => isLiveDraft(row, nowMs))
    let deleted = false
    const remaining = live.filter((row) => {
      if (row.reservationId === reservationId && hashesMatch(row.resumeCodeHash, codeHash)) {
        deleted = true
        return false
      }
      return true
    })
    if (remaining.length !== previous.length) {
      await writeLocalDrafts(remaining)
    }
    return deleted
  })
}
