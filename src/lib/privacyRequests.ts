/**
 * 個人情報・健康情報の訂正・削除・開示対応記録と対象データ追跡（Issue #124）。
 * 顧客本人からの訂正・削除依頼について、本人確認方法・対応状況・影響する正本/複製/バックアップ範囲を記録・追跡する。
 */
import type { QuestionnaireData, Reservation, RosterEntry } from '@/types'

export type PrivacyRequestType = 'correction' | 'deletion' | 'disclosure'
export type PrivacyRequestStatus = 'received' | 'in_progress' | 'completed' | 'rejected'
export type PrivacyTargetScope =
  | 'customer_ledger'
  | 'questionnaires'
  | 'reservations'
  | 'roster'
  | 'sheets_sync'
  | 'backups'

export interface PrivacyRequestEntry {
  id: string
  recordedAt: string
  recordedBy: string
  requestType: PrivacyRequestType
  verificationMethod: string
  status: PrivacyRequestStatus
  targetScopes: PrivacyTargetScope[]
  summary: string
}

export interface PrivacyRequestInput {
  requestType: PrivacyRequestType
  verificationMethod: string
  status: PrivacyRequestStatus
  targetScopes: PrivacyTargetScope[]
  summary: string
}

export const PRIVACY_REQUEST_TYPES: readonly PrivacyRequestType[] = ['correction', 'deletion', 'disclosure']
export const PRIVACY_REQUEST_STATUSES: readonly PrivacyRequestStatus[] = ['received', 'in_progress', 'completed', 'rejected']
export const PRIVACY_TARGET_SCOPES: readonly PrivacyTargetScope[] = [
  'customer_ledger',
  'questionnaires',
  'reservations',
  'roster',
  'sheets_sync',
  'backups',
]

export const PRIVACY_REQUEST_TYPE_LABELS: Record<PrivacyRequestType, string> = {
  correction: '訂正',
  deletion: '削除',
  disclosure: '開示',
}

export const PRIVACY_REQUEST_STATUS_LABELS: Record<PrivacyRequestStatus, string> = {
  received: '受付済',
  in_progress: '対応中',
  completed: '完了',
  rejected: '対応不可・却下',
}

export const PRIVACY_TARGET_SCOPE_LABELS: Record<PrivacyTargetScope, string> = {
  customer_ledger: '顧客台帳（正本）',
  questionnaires: '問診・同意記録',
  reservations: '予約記録',
  roster: '名簿',
  sheets_sync: 'Google Sheets 同期先',
  backups: 'バックアップ・暗号化CSV',
}

const MAX_ENTRIES = 50

export class PrivacyRequestLogLimitError extends Error {
  constructor() {
    super(`訂正・削除対応記録が上限（${MAX_ENTRIES}件）に達しているため追記できません。`)
    this.name = 'PrivacyRequestLogLimitError'
  }
}

function isValidEntry(value: unknown): value is PrivacyRequestEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.id === 'string' &&
    typeof v.recordedAt === 'string' &&
    typeof v.recordedBy === 'string' &&
    PRIVACY_REQUEST_TYPES.includes(v.requestType as PrivacyRequestType) &&
    typeof v.verificationMethod === 'string' &&
    PRIVACY_REQUEST_STATUSES.includes(v.status as PrivacyRequestStatus) &&
    Array.isArray(v.targetScopes) &&
    v.targetScopes.every((s) => PRIVACY_TARGET_SCOPES.includes(s as PrivacyTargetScope)) &&
    typeof v.summary === 'string'
  )
}

export function parsePrivacyRequestLogs(raw?: string): PrivacyRequestEntry[] {
  if (!raw || !raw.trim()) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isValidEntry)
  } catch {
    return []
  }
}

export function validatePrivacyRequestInput(
  raw: unknown,
): { ok: true; data: PrivacyRequestInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '対応記録の形式が不正です' }
  }
  const v = raw as Record<string, unknown>
  if (!PRIVACY_REQUEST_TYPES.includes(v.requestType as PrivacyRequestType)) {
    return { ok: false, error: '依頼種別（訂正・削除・開示）が不正です' }
  }
  if (!PRIVACY_REQUEST_STATUSES.includes(v.status as PrivacyRequestStatus)) {
    return { ok: false, error: '対応状況が不正です' }
  }
  const verificationMethod = typeof v.verificationMethod === 'string' ? v.verificationMethod.trim() : ''
  if (!verificationMethod || verificationMethod.length > 120) {
    return { ok: false, error: '本人確認方法を1〜120文字で入力してください' }
  }
  if (!Array.isArray(v.targetScopes) || v.targetScopes.length === 0) {
    return { ok: false, error: '対象範囲を1つ以上選択してください' }
  }
  const uniqueScopes = Array.from(new Set(v.targetScopes)).filter((s): s is PrivacyTargetScope =>
    PRIVACY_TARGET_SCOPES.includes(s as PrivacyTargetScope),
  )
  if (uniqueScopes.length !== v.targetScopes.length) {
    return { ok: false, error: '対象範囲の指定が不正です' }
  }
  const summary = typeof v.summary === 'string' ? v.summary.trim() : ''
  if (!summary || summary.length > 300) {
    return { ok: false, error: '対応内容・回答メモを1〜300文字で入力してください' }
  }
  return {
    ok: true,
    data: {
      requestType: v.requestType as PrivacyRequestType,
      verificationMethod,
      status: v.status as PrivacyRequestStatus,
      targetScopes: uniqueScopes,
      summary,
    },
  }
}

export function appendPrivacyRequestLog(
  raw: string | undefined,
  input: PrivacyRequestInput,
  recordedBy: string,
  now = new Date().toISOString(),
): { serialized: string; entry: PrivacyRequestEntry; logs: PrivacyRequestEntry[] } {
  const existing = parsePrivacyRequestLogs(raw)
  if (existing.length >= MAX_ENTRIES) {
    throw new PrivacyRequestLogLimitError()
  }
  const entry: PrivacyRequestEntry = {
    id: `PR-${existing.length + 1}-${now}`,
    recordedAt: now,
    recordedBy: recordedBy.trim() || 'スタッフ',
    requestType: input.requestType,
    verificationMethod: input.verificationMethod,
    status: input.status,
    targetScopes: input.targetScopes,
    summary: input.summary,
  }
  const logs = [...existing, entry]
  return { serialized: JSON.stringify(logs), entry, logs }
}

/** 顧客統合時に統合元・統合先の訂正/削除対応記録を時刻順で結合し、見落としを防ぐ。 */
export function mergePrivacyRequestLogs(
  targetRaw: string | undefined,
  sourceRaw: string | undefined,
): string | undefined {
  const targetLogs = parsePrivacyRequestLogs(targetRaw)
  const sourceLogs = parsePrivacyRequestLogs(sourceRaw)
  if (targetLogs.length === 0 && sourceLogs.length === 0) return undefined
  const byId = new Map<string, PrivacyRequestEntry>()
  for (const entry of [...targetLogs, ...sourceLogs]) {
    if (!byId.has(entry.id)) byId.set(entry.id, entry)
  }
  const merged = Array.from(byId.values()).sort((a, b) =>
    a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id),
  )
  return JSON.stringify(merged)
}

export interface CustomerDataInventory {
  customerId: string
  reservationIds: string[]
  questionnaireIds: string[]
  rosterIds: string[]
  /** customerId 未設定だが氏名・連絡先等が一致し、削除・訂正時に手動照合が必要な問診ID */
  unlinkedQuestionnaireIds: string[]
  /** customerId 未設定だが氏名・連絡先等が一致し、削除・訂正時に手動照合が必要な名簿ID */
  unlinkedRosterIds: string[]
  /** 削除・訂正時に確認が必要な複製・バックアップ対象 */
  replicaScopes: PrivacyTargetScope[]
}

function normalizeCompact(value: string | undefined): string {
  return (value ?? '').normalize('NFKC').replace(/[\s・･.\-‐‑‒–—ー−]/g, '')
}

/**
 * 特定顧客の訂正・削除を受理した際に影響範囲（正本・関連記録・未紐付け候補・複製/バックアップ）を一覧化する。
 * 他顧客の確定済みデータは含めない。
 */
export function buildCustomerDataInventory(
  customerId: string,
  records: {
    reservations: Pick<Reservation, 'id' | 'customerId'>[]
    questionnaires: (Pick<QuestionnaireData, 'id' | 'customerId'> &
      Partial<Pick<QuestionnaireData, 'lastName' | 'firstName' | 'phone' | 'birthDate'>>)[]
    roster: (Pick<RosterEntry, 'id' | 'customerId'> &
      Partial<Pick<RosterEntry, 'name' | 'phone' | 'birthDate'>>)[]
  },
  profile?: { lastName?: string; firstName?: string; phone?: string; birthDate?: string },
): CustomerDataInventory {
  const targetName = normalizeCompact(`${profile?.lastName ?? ''}${profile?.firstName ?? ''}`)
  const targetPhone = normalizeCompact(profile?.phone)
  const targetBirth = normalizeCompact(profile?.birthDate)

  const matchesUnlinked = (name: string, phone?: string, birthDate?: string): boolean => {
    if (!targetName) return false
    if (normalizeCompact(name) !== targetName) return false
    if (targetBirth && birthDate) return normalizeCompact(birthDate) === targetBirth
    if (targetPhone && phone) return normalizeCompact(phone) === targetPhone
    return true
  }

  return {
    customerId,
    reservationIds: records.reservations
      .filter((r) => r.customerId === customerId)
      .map((r) => r.id),
    questionnaireIds: records.questionnaires
      .filter((q) => q.customerId === customerId)
      .map((q) => q.id),
    rosterIds: records.roster
      .filter((entry) => entry.customerId === customerId)
      .map((entry) => entry.id),
    unlinkedQuestionnaireIds: records.questionnaires
      .filter(
        (q) =>
          !q.customerId &&
          matchesUnlinked(`${q.lastName ?? ''}${q.firstName ?? ''}`, q.phone, q.birthDate),
      )
      .map((q) => q.id),
    unlinkedRosterIds: records.roster
      .filter(
        (entry) =>
          !entry.customerId &&
          matchesUnlinked(entry.name ?? '', entry.phone, entry.birthDate),
      )
      .map((entry) => entry.id),
    replicaScopes: ['sheets_sync', 'backups'],
  }
}
