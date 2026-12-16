import { google } from 'googleapis'
import type {
  Reservation,
  ReservationInput,
  ReservationEmail,
  QuestionnaireData,
  Customer,
  RosterEntry,
} from '@/types'
import {
  HEADERS as STORE_HEADERS,
  assertKnownHeaders,
  assertQuestionnaireAliases,
  normalizeQuestionnaireForMigration,
  normalizeRecord,
  type StoreKind,
  type RecordValue,
} from './storeSchema'
import { withStoreWriteLock } from './storeLock'
import { RateLimitedError, withRetry } from './withRetry'
import { invalidateReadCache, reserveSharedSheetsReadSlot } from './readCache'
import { matchesCustomer } from './customerSearch'
import { matchesQuestionnaire, nextQuestionnaireId } from './questionnaireUtils'
import { normalizeReservationInput, normalizeReservationPatch } from './reservationNormalization'
import {
  createReservationQuestionnaireToken,
  questionnaireTokenExpiryForDiveDate,
} from './reservationQuestionnaireToken'
export const HEADERS = {
  ...STORE_HEADERS,
  RESERVATIONS: [...STORE_HEADERS.RESERVATIONS, 'questionnaireIds'],
  QUESTIONNAIRES: [
    ...STORE_HEADERS.QUESTIONNAIRES,
    'highBloodPressure',
    'doctorDivingPermit',
    'staffReviewStatus',
    'staffReviewNotes',
    'submissionId',
  ],
  CUSTOMERS: [...STORE_HEADERS.CUSTOMERS, 'registeredAt', 'countedReservationIds'],
}

// 新機能で使う列だけ未追加の状態を許容し、通常業務を継続できるようにする。
const REPLACEMENT_HEADERS = [
  'replacementToken', 'replacementTokenExpiresAt', 'replacementUsedByQuestionnaireId',
]
const ADDITIVE_HEADERS: Partial<Record<StoreKind, readonly string[]>> = {
  RESERVATIONS: ['shopContactLogs'],
  QUESTIONNAIRES: [
    'participantStatus', 'participantStatusUpdatedAt', 'participantStatusNote',
    ...REPLACEMENT_HEADERS, 'checkinHoldReason', 'checkinHeldAt',
    'guardianConsentStatus',
  ],
  CUSTOMERS: ['privacyRequestLogs'],
}

const names: Record<StoreKind, string> = {
  RESERVATIONS: '予約',
  QUESTIONNAIRES: '問診票',
  CUSTOMERS: '顧客台帳',
  ROSTER: '名簿',
  RESERVATION_EMAILS: '予約受付メール',
}
const spreadsheetId = () => process.env.GOOGLE_SPREADSHEET_ID!
const quote = (name: string) => `'${name.replace(/'/g, "''")}'`
/** 書込（成否を問わず）の後は一覧用読取キャッシュを無効化する（Issue #68）。 */
async function invalidatingReads<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } finally {
    invalidateReadCache()
  }
}
function client() {
  const auth = new google.auth.GoogleAuth({
    credentials: {
      client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
    },
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  })
  return google.sheets({ version: 'v4', auth })
}
// ─── シート名定義 ────────────────────────────────────────────
const SHEET = names

const getSheetsClient = client

function quoteSheetName(sheetName: string): string {
  return `'${sheetName.replace(/'/g, "''")}'`
}

// ─── 汎用ヘルパー ─────────────────────────────────────────────

/** 行配列 → オブジェクトに変換（ヘッダー行を使って） */
function rowToObj<T>(headers: string[], row: string[]): T {
  const obj: Record<string, unknown> = {}
  headers.forEach((h, i) => {
    const val = row[i] ?? ''
    // boolean 変換
    if (val === 'TRUE' || val === 'true' || val === '済' || val === '完了') obj[h] = true
    else if (val === 'FALSE' || val === 'false' || val === '未') obj[h] = false
    else if (val === '' && ['highBloodPressure', 'qrUsed', 'questionnaireCompleted'].includes(h)) obj[h] = false
    // number 変換
    else if (h === 'guestCount' || h === 'sleepHours' || h === 'totalDives' || h === 'visitCount') {
      obj[h] = val === '' ? 0 : Number(val)
    }
    else obj[h] = val
  })
  return obj as T
}

const RESERVATION_HEADER_ALIASES: Record<string, keyof Reservation> = {
  date: 'diveDate',
  course: 'courseName',
  phone: 'guestPhone',
  notes: 'staffNote',
  time: 'legacyTime',
}

function canonicalHeader(sheetName: string, header: string): string {
  return sheetName === SHEET.RESERVATIONS ? String(RESERVATION_HEADER_ALIASES[header] ?? header) : header
}

function reservationFromRow(headers: string[], row: string[]): Reservation {
  const raw = rowToObj<Record<string, unknown>>(headers, row)
  const current = normalizeRecord('RESERVATIONS', raw) as Reservation
  // New canonical columns can coexist with populated legacy columns. Keep the
  // legacy value when the appended canonical cell is still blank.
  for (const [legacy, canonical] of Object.entries(RESERVATION_HEADER_ALIASES)) {
    const canonicalValue = raw[canonical]
    const legacyValue = raw[legacy]
    if (
      (canonicalValue === undefined || canonicalValue === null || String(canonicalValue).trim() === '') &&
      legacyValue !== undefined && legacyValue !== null && String(legacyValue).trim() !== ''
    ) raw[canonical] = legacyValue
  }
  const time = String(raw.time || raw.legacyTime || current.legacyTime || '')
  const issue11 = normalizeReservationInput({
    ...raw,
    id: raw.id || current.id,
    diveDate: raw.diveDate || raw.date || current.diveDate,
    guestPhone: raw.guestPhone || raw.phone || current.guestPhone,
    courseName: raw.courseName || raw.course || current.courseName,
    staffNote: raw.staffNote || raw.notes || current.staffNote,
    time,
  } as ReservationInput)
  return {
    ...current,
    ...issue11,
    // Keep main's status/time-slot normalization, but do not infer a course ID
    // from free text and retain the exact legacy time for Issue #11 callers.
    status: current.status,
    timeSlot: current.timeSlot,
    guestCount: current.guestCount,
    courseId: raw.courseId ? String(raw.courseId) : undefined,
    time: time || undefined,
    legacyTime: time || undefined,
    legacyChannel: String(raw.legacyChannel || raw.channel || current.legacyChannel || '') || undefined,
  }
}

/** オブジェクト → 実シートの列順に変換。予約の旧列名はcanonical fieldへ対応させる。 */
function objToRow(sheetName: string, headers: string[], obj: Record<string, unknown>): string[] {
  return headers.map((header) => {
    const key = canonicalHeader(sheetName, header)
    const v = obj[key] !== undefined ? obj[key] : obj[header]
    if (v === undefined || v === null) return ''
    return String(v)
  })
}

interface SheetTable {
  headers: string[]
  rows: string[][]
}

/** 実ヘッダー行とデータ行を取得し、固定列位置に依存しない。 */
async function getSheetTable(sheetName: string, timeoutMs?: number): Promise<SheetTable> {
  const sheets = getSheetsClient()
  const params = {
    spreadsheetId: spreadsheetId(),
    range: quoteSheetName(sheetName),
  }
  await reserveSharedSheetsReadSlot()
  const res = timeoutMs
    ? await sheets.spreadsheets.values.get(params, { timeout: timeoutMs })
    : await sheets.spreadsheets.values.get(params)
  const values = (res.data.values ?? []) as string[][]
  return { headers: values[0] ?? [], rows: values.slice(1) }
}

/** Googleフォーム取込も同じ読取ヘルパーを使用する。 */
export async function getSheetValues(
  sheetName: string,
  id = spreadsheetId()
): Promise<string[][]> {
  // API制限(429)で拒否された呼び出しだけを指数バックオフで再送する（詳細設計書 2-5-1）。
  // 拒否された呼び出しは未処理なので再送しても二重登録にならない。
  const r = await withRetry(async () => {
    await reserveSharedSheetsReadSlot()
    return client().spreadsheets.values.get({
      spreadsheetId: id,
      range: quote(sheetName),
    })
  })
  return (r.data.values ?? []).map((row) => row.map((v) => String(v ?? '')))
}
/** オブジェクトを実ヘッダー順で末尾に追加する。 */
async function appendObject(sheetName: string, data: Record<string, unknown>, timeoutMs?: number): Promise<void> {
  const { headers } = await getSheetTable(sheetName, timeoutMs)
  if (!headers.includes('id')) throw new Error(`Header row is missing in ${sheetName}`)

  const availableFields = new Set(headers.map((header) => canonicalHeader(sheetName, header)))
  const missingFields = Object.entries(data)
    .filter(([key, value]) => value !== undefined && value !== null && value !== '' && !availableFields.has(key))
    .map(([key]) => key)
  if (missingFields.length > 0) {
    throw new Error(`Missing columns in ${sheetName}: ${missingFields.join(', ')}. Run sheet setup to append them.`)
  }

  const sheets = getSheetsClient()
  const params = {
    spreadsheetId: spreadsheetId(),
    range: `${quoteSheetName(sheetName)}!A1`,
    valueInputOption: 'RAW',
    requestBody: { values: [objToRow(sheetName, headers, data)] },
  }
  if (timeoutMs) await sheets.spreadsheets.values.append(params, { timeout: timeoutMs })
  else await sheets.spreadsheets.values.append(params)
}

function columnName(index: number): string {
  let value = index + 1
  let label = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    label = String.fromCharCode(65 + remainder) + label
    value = Math.floor((value - 1) / 26)
  }
  return label
}

/** IDで行を検索し、指定されたフィールドのセルだけを更新する。 */
async function updateRowById(
  sheetName: string,
  id: string,
  data: Record<string, unknown>,
  timeoutMs?: number,
): Promise<void> {
  const sheets = getSheetsClient()
  const { headers, rows } = await getSheetTable(sheetName, timeoutMs)
  const idColumn = headers.indexOf('id')
  if (idColumn === -1) throw new Error(`ID header is missing in ${sheetName}`)
  const rowIndex = rows.findIndex((row) => row[idColumn] === id)
  if (rowIndex === -1) throw new Error(`ID "${id}" not found in ${sheetName}`)

  const availableFields = new Set(headers.map((header) => canonicalHeader(sheetName, header)))
  const missingFields = Object.entries(data)
    .filter(([key, value]) => value !== undefined && value !== null && value !== '' && !availableFields.has(key))
    .map(([key]) => key)
  if (missingFields.length > 0) {
    throw new Error(`Missing columns in ${sheetName}: ${missingFields.join(', ')}. Run sheet setup to append them.`)
  }

  const sheetRowIndex = rowIndex + 2 // 1-indexed + ヘッダー行
  const updates = headers.flatMap((header, index) => {
    const key = canonicalHeader(sheetName, header)
    if (!Object.prototype.hasOwnProperty.call(data, key) && !Object.prototype.hasOwnProperty.call(data, header)) {
      return []
    }
    const value = data[key] !== undefined ? data[key] : data[header]
    return [{
      range: `${quoteSheetName(sheetName)}!${columnName(index)}${sheetRowIndex}`,
      values: [[value === undefined || value === null ? '' : String(value)]],
    }]
  })
  if (updates.length === 0) return

  const params = {
    spreadsheetId: spreadsheetId(),
    requestBody: { valueInputOption: 'RAW', data: updates },
  }
  if (timeoutMs) await sheets.spreadsheets.values.batchUpdate(params, { timeout: timeoutMs })
  else await sheets.spreadsheets.values.batchUpdate(params)
}

export type SheetsProjectionEntity = 'customer' | 'reservation' | 'questionnaire' | 'roster'

export function isSheetsConfigured(): boolean {
  return Boolean(
    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL &&
    process.env.GOOGLE_PRIVATE_KEY &&
    process.env.GOOGLE_SPREADSHEET_ID,
  )
}

/**
 * ID-based, retry-safe projection upsert used by the PostgreSQL outbox worker.
 * It fills absent optional fields with empty cells so a retry can also clear old values.
 */
export async function upsertSheetProjection(
  entityType: SheetsProjectionEntity,
  payload: Record<string, unknown>,
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const config = {
    customer: { sheetName: SHEET.CUSTOMERS, headers: HEADERS.CUSTOMERS },
    reservation: { sheetName: SHEET.RESERVATIONS, headers: HEADERS.RESERVATIONS },
    questionnaire: { sheetName: SHEET.QUESTIONNAIRES, headers: HEADERS.QUESTIONNAIRES },
    roster: { sheetName: SHEET.ROSTER, headers: HEADERS.ROSTER },
  }[entityType]
  const kind = {
    customer: 'CUSTOMERS',
    reservation: 'RESERVATIONS',
    questionnaire: 'QUESTIONNAIRES',
    roster: 'ROSTER',
  }[entityType] as StoreKind
  const id = typeof payload.id === 'string' ? payload.id : ''
  if (!id) throw new Error('Projection payload is missing an ID')

  const projection: Record<string, unknown> = { id }
  const projectionAliases: Record<string, string> = {
    legacyTime: 'time',
    registeredAt: 'createdAt',
    highBloodPressure: 'hypertension',
    doctorDivingPermit: 'doctorClearance',
    // staffReviewStatus / staffReviewNotes（本人確認）は健康確認の別名ではない。空欄のときに
    // 健康確認の状態・メモで埋めると、Sheets の本人確認欄に健康のメモが載るため対応させない（Issue #117）。
  }
  for (const header of config.headers) {
    const key = canonicalHeader(config.sheetName, header)
    const value = payload[key] ?? payload[header] ?? payload[projectionAliases[header]]
    projection[key] = value === undefined || value === null ? '' : value
  }

  await withStoreWriteLock(() => invalidatingReads(async () => {
    // 投影する値を格納できないシートには書き込まない。
    await snapshot(kind, [projection])
    const { headers, rows } = await getSheetTable(config.sheetName, options.timeoutMs)
    if (!headers.includes('participantStatus') && isDefaultParticipantStatus(kind, 'participantStatus', projection.participantStatus)) {
      delete projection.participantStatus
    }
    const idColumn = headers.indexOf('id')
    if (idColumn === -1) throw new Error(`ID header is missing in ${config.sheetName}`)
    const matches = rows.filter((row) => row[idColumn] === id)
    if (matches.length > 1) throw new Error(`Duplicate ID rows exist in ${config.sheetName}`)
    if (matches.length === 1) {
      await updateRowById(config.sheetName, id, projection, options.timeoutMs)
    } else {
      await appendObject(config.sheetName, projection, options.timeoutMs)
    }
  }))
}

// ─── 予約 ─────────────────────────────────────────────────────

export async function getReservations(): Promise<Reservation[]> {
  return read<Reservation>('RESERVATIONS')
}

export async function addReservation(data: ReservationInput): Promise<Reservation> {
  const normalized = normalizeReservationInput(data)
  const reservation = {
    ...normalized,
    legacyTime: normalized.legacyTime ?? normalized.time,
    legacyChannel: normalized.legacyChannel ?? normalized.channel,
    questionnaireToken: normalized.questionnaireToken ?? createReservationQuestionnaireToken(),
    questionnaireTokenExpiresAt: normalized.questionnaireTokenExpiresAt ??
      questionnaireTokenExpiryForDiveDate(normalized.diveDate),
  }
  await add('RESERVATIONS', reservation)
  return reservation
}

/**
 * 複数予約を1回の読取・1回の追記でまとめて登録する（OTA-CSV取込用）。
 * 1件ずつ追加すると行数×2回のAPI呼出しになり、読取枠（既定60回/分）を超えるため。
 * 既存IDと重複する行が1件でもあれば何も書き込まない。
 */
export async function addReservations(list: ReservationInput[]): Promise<Reservation[]> {
  const reservations = list.map((data) => {
    const normalized = normalizeReservationInput(data)
    return {
      ...normalized,
      legacyTime: normalized.legacyTime ?? normalized.time,
      legacyChannel: normalized.legacyChannel ?? normalized.channel,
      questionnaireToken: normalized.questionnaireToken ?? createReservationQuestionnaireToken(),
      questionnaireTokenExpiresAt: normalized.questionnaireTokenExpiresAt ??
        questionnaireTokenExpiryForDiveDate(normalized.diveDate),
    }
  })
  if (reservations.length === 0) return []
  await withStoreWriteLock(async () => {
    const s = await snapshot('RESERVATIONS', reservations)
    const existing = new Set(s.data.map((r) => r.id))
    const ids = reservations.map((r) => r.id)
    const duplicate = ids.find((id, index) => existing.has(id) || ids.indexOf(id) !== index)
    if (duplicate) throw new Error(`ID ${duplicate} は登録済みです`)
    await withRetry(() =>
      client().spreadsheets.values.append({
        spreadsheetId: spreadsheetId(),
        range: `${quote(names.RESERVATIONS)}!A1`,
        valueInputOption: 'RAW',
        insertDataOption: 'INSERT_ROWS',
        requestBody: {
          values: reservations.map((v) =>
            s.headers.map((h) => cell((v as unknown as RecordValue)[h]))),
        },
      })
    )
  })
  return reservations
}

export async function updateReservation(id: string, data: ReservationInput): Promise<void> {
  return withStoreWriteLock(async () => {
    const all = await getReservations()
    const existing = all.find((reservation) => reservation.id === id)
    if (!existing) throw new Error(`Reservation ${id} not found`)
    const patch = normalizeReservationPatch(data)
    if (patch.time !== undefined && patch.legacyTime === undefined) {
      patch.legacyTime = patch.time
    }
    const updated = { ...existing, ...patch }
    if (patch.diveDate !== undefined && patch.questionnaireTokenExpiresAt == null) {
      updated.questionnaireTokenExpiresAt = questionnaireTokenExpiryForDiveDate(updated.diveDate)
    }
    const persistedPatch = { ...patch }
    delete persistedPatch.time
    if (patch.diveDate !== undefined && patch.questionnaireTokenExpiresAt == null) {
      persistedPatch.questionnaireTokenExpiresAt = updated.questionnaireTokenExpiresAt
    }
    await update<Reservation>('RESERVATIONS', id, persistedPatch)
  })
}

export async function deleteReservation(
  id: string,
): Promise<'deleted' | 'not_found' | 'has_related_records'> {
  return withStoreWriteLock(() => invalidatingReads(async () => {
    const all = await getReservations()
    if (!all.some((reservation) => reservation.id === id)) return 'not_found'

    const [questionnaires, roster] = await Promise.all([getQuestionnaires(), getRoster()])
    if (
      questionnaires.some((item) => item.reservationId === id) ||
      roster.some((item) => item.reservationId === id)
    ) {
      return 'has_related_records'
    }

    const sheets = getSheetsClient()
    const meta = await withRetry(() =>
      sheets.spreadsheets.get({
        spreadsheetId: spreadsheetId(),
        fields: 'sheets(properties(sheetId,title))',
      }),
    )
    const sheetMap = new Map<string, number>()
    for (const s of meta.data.sheets ?? []) {
      const title = s.properties?.title
      const sheetId = s.properties?.sheetId
      if (typeof title === 'string' && typeof sheetId === 'number') {
        sheetMap.set(title, sheetId)
      }
    }

    const requests: { deleteDimension: { range: { sheetId: number; dimension: 'ROWS'; startIndex: number; endIndex: number } } }[] = []
    const reservationSheetId = sheetMap.get(SHEET.RESERVATIONS)
    if (reservationSheetId !== undefined) {
      const table = await getSheetTable(SHEET.RESERVATIONS)
      const idCol = table.headers.indexOf('id')
      const rowIndex = idCol >= 0 ? table.rows.findIndex((row) => row[idCol] === id) : -1
      if (rowIndex >= 0) {
        requests.push({
          deleteDimension: {
            range: {
              sheetId: reservationSheetId,
              dimension: 'ROWS',
              startIndex: rowIndex + 1,
              endIndex: rowIndex + 2,
            },
          },
        })
      }
    }

    const emailSheetId = sheetMap.get(SHEET.RESERVATION_EMAILS)
    if (emailSheetId !== undefined) {
      const table = await getSheetTable(SHEET.RESERVATION_EMAILS)
      const resCol = table.headers.indexOf('reservationId')
      if (resCol >= 0) {
        const matchingIndices: number[] = []
        table.rows.forEach((row, idx) => {
          if (row[resCol] === id) matchingIndices.push(idx)
        })
        for (const rowIndex of matchingIndices.reverse()) {
          requests.push({
            deleteDimension: {
              range: {
                sheetId: emailSheetId,
                dimension: 'ROWS',
                startIndex: rowIndex + 1,
                endIndex: rowIndex + 2,
              },
            },
          })
        }
      }
    }

    if (requests.length > 0) {
      await withRetry(() =>
        sheets.spreadsheets.batchUpdate({
          spreadsheetId: spreadsheetId(),
          requestBody: { requests },
        }),
      )
    }
    return 'deleted'
  }))
}

// ─── 問診票 ───────────────────────────────────────────────────

export async function getQuestionnaires(): Promise<QuestionnaireData[]> {
  return read<QuestionnaireData>('QUESTIONNAIRES')
}

export async function addQuestionnaire(
  data: QuestionnaireData | Omit<QuestionnaireData, 'id'>
): Promise<QuestionnaireData> {
  let saved: QuestionnaireData | undefined
  const write = async () => {
    const providedId = 'id' in data ? data.id : undefined
    const all = providedId ? [] : await getQuestionnaires()
    saved = { ...data, id: providedId ?? nextQuestionnaireId(all) }
    await add('QUESTIONNAIRES', saved)
  }
  await withStoreWriteLock(write)
  if (!saved) throw new Error('Failed to create questionnaire')
  return saved
}

export async function addReplacementQuestionnaire(
  sourceId: string,
  data: Omit<QuestionnaireData, 'id'>,
): Promise<QuestionnaireData> {
  return withStoreWriteLock(() => invalidatingReads(async () => {
    const s = await snapshot('QUESTIONNAIRES', [data])
    const all = s.data as QuestionnaireData[]
    const sourceIndex = all.findIndex((questionnaire) => questionnaire.id === sourceId)
    const source = all[sourceIndex]
    if (
      !source || source.reservationId !== data.reservationId ||
      source.participantStatus !== 'replaced' || !source.replacementToken || source.replacementUsedByQuestionnaireId
    ) {
      throw new Error('Replacement slot is no longer available')
    }
    const consumedColumn = s.headers.indexOf('replacementUsedByQuestionnaireId')
    if (consumedColumn < 0) {
      throw new Error('問診票シートに replacementUsedByQuestionnaireId 列を追加してください')
    }

    const sheets = client()
    const metadata = await withRetry(async () => {
      await reserveSharedSheetsReadSlot()
      return sheets.spreadsheets.get({ spreadsheetId: spreadsheetId(), fields: 'sheets.properties(sheetId,title)' })
    })
    const sheetId = metadata.data.sheets?.find((item) => item.properties?.title === names.QUESTIONNAIRES)?.properties?.sheetId
    if (sheetId == null) throw new Error('問診票シートが見つかりません')

    const saved = { ...data, id: nextQuestionnaireId(all) }
    const enteredValue = (value: string) => ({ userEnteredValue: { stringValue: value } })
    // APIが受理したか不明なエラーでは再送しない。通常の送信ID照合で次回操作時に既存票を再開する。
    await withRetry(() => sheets.spreadsheets.batchUpdate({
      spreadsheetId: spreadsheetId(),
      requestBody: {
        requests: [
          {
            appendCells: {
              sheetId,
              rows: [{
                values: s.headers.map((header) => enteredValue(cell((saved as RecordValue)[header]))),
              }],
              fields: 'userEnteredValue',
            },
          },
          {
            updateCells: {
              start: { sheetId, rowIndex: s.rows[sourceIndex].index - 1, columnIndex: consumedColumn },
              rows: [{ values: [enteredValue(saved.id)] }],
              fields: 'userEnteredValue',
            },
          },
        ],
      },
    }, { retry: false })).catch((error: unknown) => {
      if (error instanceof RateLimitedError) throw error
      // Google APIのエラーには書き込もうとした健康回答が含まれる可能性がある。
      throw new Error('Sheets replacement questionnaire batch failed')
    })
    return saved
  }))
}

const record = (headers: string[], row: string[]) =>
  Object.fromEntries(headers.map((h, i) => [h, row[i] ?? '']))
const cell = (v: unknown) => (v === undefined || v === null ? '' : String(v))
const isDefaultParticipantStatus = (kind: StoreKind, field: string, value: unknown) =>
  kind === 'QUESTIONNAIRES' && field === 'participantStatus' && value === 'active'
async function snapshot(kind: StoreKind, writes?: readonly object[]) {
  const values = await getSheetValues(names[kind])
  const headers = (values[0] ?? []).map((h) => h.trim())
  while (headers[headers.length - 1] === '') headers.pop()
  assertKnownHeaders(kind, headers)
  if (writes) {
    const additive = ADDITIVE_HEADERS[kind] ?? []
    const missing = HEADERS[kind].filter((header) => !headers.includes(header))
    if (missing.some((header) => !additive.includes(header))) {
      throw new Error(`${kind}は旧スキーマです。POST /api/setup で移行してください`)
    }
    const required = missing.filter((header) => writes.some((write) => {
      const data = write as RecordValue
      return (cell(data[header]) !== '' && !isDefaultParticipantStatus(kind, header, data[header])) ||
        (data.participantStatus === 'replaced' && REPLACEMENT_HEADERS.includes(header))
    }))
    if (required.length) {
      throw new Error(`${kind}の追加列が不足しています: ${required.join(', ')}`)
    }
  }
  const rows = values
    .slice(1)
    .map((r, i) => ({ raw: r, index: i + 2 }))
    .filter((r) => r.raw.some((v) => v !== ''))
  const data = rows.map((r) =>
    kind === 'RESERVATIONS'
      ? reservationFromRow(headers, r.raw)
      : normalizeRecord(kind, record(headers, r.raw))
  )
  const ids = data.map((v) => v.id)
  if (new Set(ids).size !== ids.length)
    throw new Error(`${kind}に重複IDがあります`)
  return { headers, rows, data }
}
async function read<T>(kind: StoreKind): Promise<T[]> {
  return (await snapshot(kind)).data as T[]
}
export async function getQuestionnaireById(id: string): Promise<QuestionnaireData | undefined> {
  const all = await getQuestionnaires()
  return all.find((questionnaire) => questionnaire.id === id)
}

export async function updateQuestionnaire(
  id: string,
  data: Partial<QuestionnaireData>
): Promise<QuestionnaireData> {
  return withStoreWriteLock(async () => {
    const all = await getQuestionnaires()
    const existing = all.find((questionnaire) => questionnaire.id === id)
    if (!existing) throw new Error(`Questionnaire ${id} not found`)
    await update<QuestionnaireData>('QUESTIONNAIRES', id, data)
    return { ...existing, ...data }
  })
}

// ─── 顧客台帳 ─────────────────────────────────────────────────

export async function getCustomers(): Promise<Customer[]> {
  return read<Customer>('CUSTOMERS')
}

export async function addCustomer(data: Customer): Promise<void> {
  await add('CUSTOMERS', data)
}

export async function updateCustomer(id: string, data: Partial<Customer>): Promise<void> {
  return withStoreWriteLock(async () => {
    const all = await getCustomers()
    const existing = all.find((customer) => customer.id === id)
    if (!existing) throw new Error(`Customer ${id} not found`)
    await update<Customer>('CUSTOMERS', id, data)
  })
}

// ─── 追記のみの旧セットアップ処理（互換用） ─────────────────────
/**
 * 不足ヘッダーだけを既存データの右端へ追加する。既存ヘッダーと既存行は変更しない。
 * 初回セットアップ時またはスキーマ更新後に実行（/api/setup エンドポイント経由）。
 */
export async function initializeSheetsByAppendingMissingHeaders(): Promise<void> {
  return invalidatingReads(appendMissingHeaders)
}

async function appendMissingHeaders(): Promise<void> {
  for (const [sheetName, headers] of [
    [SHEET.RESERVATIONS, HEADERS.RESERVATIONS],
    [SHEET.QUESTIONNAIRES, HEADERS.QUESTIONNAIRES],
    [SHEET.CUSTOMERS, HEADERS.CUSTOMERS],
    [SHEET.ROSTER, HEADERS.ROSTER],
  ] as const) {
    const table = await getSheetTable(sheetName)
    const existingWidth = table.rows.reduce((width, row) => Math.max(width, row.length), table.headers.length)
    const missingHeaders = headers.filter((header) => !table.headers.includes(header))
    if (missingHeaders.length === 0) continue

    const start = columnName(existingWidth)
    const end = columnName(existingWidth + missingHeaders.length - 1)
    const sheets = getSheetsClient()
    await sheets.spreadsheets.values.update({
      spreadsheetId: spreadsheetId(),
      range: `${quoteSheetName(sheetName)}!${start}1:${end}1`,
      valueInputOption: 'RAW',
      requestBody: { values: [missingHeaders as string[]] },
    })
  }
}

async function add<T extends { id: string }>(kind: StoreKind, v: T) {
  return withStoreWriteLock(() => invalidatingReads(async () => {
    const s = await snapshot(kind, [v])
    if (s.data.some((r) => r.id === v.id))
      throw new Error(`ID ${v.id} は登録済みです`)
    await withRetry(() =>
      client().spreadsheets.values.append({
        spreadsheetId: spreadsheetId(),
        range: `${quote(names[kind])}!A1`,
        valueInputOption: 'RAW',
        insertDataOption: 'INSERT_ROWS',
        requestBody: {
          values: [
            s.headers.map((h) => cell((v as unknown as RecordValue)[h])),
          ],
        },
      })
    )
  }))
}
function column(index: number) {
  let result = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    result = String.fromCharCode(65 + ((n - 1) % 26)) + result
  return result
}
async function update<T>(kind: StoreKind, id: string, delta: Partial<T>) {
  return withStoreWriteLock(() => invalidatingReads(async () => {
    const s = await snapshot(kind, [delta])
    const index = s.data.findIndex((r) => r.id === id)
    if (index < 0) throw new Error(`${kind} ${id} not found`)
    // 変更したセルだけ書く。未知の列や別スタッフの別項目を全行書込で失わない。
    const data = Object.entries(delta)
      .filter(([h]) => h !== 'id')
      .flatMap(([h, v]) => {
        const col = s.headers.indexOf(h)
        if (col < 0 && ADDITIVE_HEADERS[kind]?.includes(h) && (cell(v) === '' || isDefaultParticipantStatus(kind, h, v))) return []
        if (col < 0) throw new Error(`未定義列 ${h}`)
        return [{
          range: `${quote(names[kind])}!${column(col)}${s.rows[index].index}`,
          values: [[cell(v)]],
        }]
      })
    if (data.length)
      await withRetry(() =>
        client().spreadsheets.values.batchUpdate({
          spreadsheetId: spreadsheetId(),
          requestBody: { valueInputOption: 'RAW', data },
        })
      )
  }))
}
export const searchQuestionnaires = async (q: string) =>
  (await getQuestionnaires()).filter((v) => matchesQuestionnaire(v, q))
export const searchCustomers = async (q: string) =>
  (await getCustomers()).filter((v) => matchesCustomer(v, q))
export const getRoster = () => read<RosterEntry>('ROSTER')
export const addRoster = (v: RosterEntry) => add('ROSTER', v)
export const updateRoster = (
  id: string,
  data: Partial<Pick<RosterEntry, 'customerId' | 'visitCancelled' | 'visitCancelledAt' | 'visitCancelReason'>>,
) => update<RosterEntry>('ROSTER', id, data)
export const getReservationEmails = () => read<ReservationEmail>('RESERVATION_EMAILS')
export const addReservationEmail = (v: ReservationEmail) => add('RESERVATION_EMAILS', v)
export const updateReservationEmail = (id: string, v: Partial<ReservationEmail>) =>
  update<ReservationEmail>('RESERVATION_EMAILS', id, v)

/** バックアップの複製後、一回の原子的batchUpdateで列名と全行を移行する。 */
export async function initializeSheets() {
  return withStoreWriteLock(() => invalidatingReads(async () => {
    const sheets = client()
    await reserveSharedSheetsReadSlot()
    const metadata = await sheets.spreadsheets.get({
      spreadsheetId: spreadsheetId(),
      fields: 'sheets.properties',
    })
    // 問診の矛盾は予約など他シートの移行・バックアップを始める前に止める。
    // 追加済みの現行ヘッダーにも旧名列が残り得るため、already_current前に検査する。
    const questionnaireProperties = metadata.data.sheets?.find(
      (s) => s.properties?.title === names.QUESTIONNAIRES,
    )?.properties
    const questionnaireValues = questionnaireProperties
      ? await getSheetValues(names.QUESTIONNAIRES)
      : []
    const questionnaireHeaders = (questionnaireValues[0] ?? []).map((h) => h.trim())
    while (questionnaireHeaders[questionnaireHeaders.length - 1] === '')
      questionnaireHeaders.pop()
    if (questionnaireHeaders.length)
      assertKnownHeaders('QUESTIONNAIRES', questionnaireHeaders)
    questionnaireValues.slice(1).forEach((row, index) => {
      if (!row.some((value) => value !== '')) return
      if (row.slice(questionnaireHeaders.length).some((value) => value != null && value !== ''))
        throw new Error(`問診票 ${index + 2}行: ヘッダーのない列に値があります`)
      try {
        assertQuestionnaireAliases(record(questionnaireHeaders, row))
      } catch (error) {
        throw new Error(`問診票 ${index + 2}行: ${(error as Error).message}`)
      }
    })
    const results = []
    for (const kind of Object.keys(names) as StoreKind[]) {
      const properties = metadata.data.sheets?.find(
        (s) => s.properties?.title === names[kind]
      )?.properties
      const values = kind === 'QUESTIONNAIRES'
        ? questionnaireValues
        : properties
          ? await getSheetValues(names[kind])
          : []
      const headers = (values[0] ?? []).map((h) => h.trim())
      while (headers[headers.length - 1] === '') headers.pop()
      const populated = values.slice(1).some((r) => r.some((v) => v !== ''))
      if (populated && !headers.length)
        throw new Error(`${kind}にヘッダーなしの既存データがあります`)
      if (headers.length) assertKnownHeaders(kind, headers)
      const legacyCardColumn = kind === 'QUESTIONNAIRES' && headers.includes('cCardStatus')
      if (HEADERS[kind].every((h) => headers.includes(h)) && !legacyCardColumn) {
        results.push({ kind, status: 'already_current' })
        continue
      }
      // cCardStatusは現行の有無・種別へ移す。旧列を残すと通常読取時に
      // 空の旧区分が資格を再度上書きするため、バックアップ側に保存する。
      const extra = headers.filter((h) =>
        !HEADERS[kind].includes(h) && !(legacyCardColumn && h === 'cCardStatus'),
      )
      const target = [...HEADERS[kind], ...extra]
      const rows = values.slice(1).filter((r) => r.some((v) => v !== ''))
      const normalized = rows.map((row) =>
        (kind === 'RESERVATIONS'
          ? reservationFromRow(headers, row)
          : kind === 'QUESTIONNAIRES'
            ? normalizeQuestionnaireForMigration(record(headers, row))
            : normalizeRecord(kind, record(headers, row))) as unknown as RecordValue
      )
      if (new Set(normalized.map((r) => r.id)).size !== normalized.length)
        throw new Error(`${kind}に重複IDがあります`)
      let sheetId = properties?.sheetId
      let backup: string | undefined
      if (sheetId == null) {
        const added = await sheets.spreadsheets.batchUpdate({
          spreadsheetId: spreadsheetId(),
          requestBody: {
            requests: [{ addSheet: { properties: { title: names[kind] } } }],
          },
        })
        sheetId =
          added.data.replies?.[0].addSheet?.properties?.sheetId ?? undefined
      } else if (populated) {
        backup = `${names[kind]}_backup_${Date.now()}_${kind}`
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId: spreadsheetId(),
          requestBody: {
            requests: [
              {
                duplicateSheet: {
                  sourceSheetId: sheetId,
                  newSheetName: backup,
                },
              },
            ],
          },
        })
      }
      if (sheetId == null) throw new Error('シートIDを取得できません')
      const output = [
        target,
        ...normalized.map((v) => target.map((h) => cell(v[h]))),
      ]
      // 行位置変更による参照消失を避け、IDを保持する。空行の圧縮は移行時だけ行う。
      const requests = [
        {
          updateSheetProperties: {
            properties: {
              sheetId,
              gridProperties: {
                columnCount: Math.max(
                  target.length,
                  properties?.gridProperties?.columnCount ?? 26
                ),
                rowCount: Math.max(
                  output.length,
                  properties?.gridProperties?.rowCount ?? 1000
                ),
              },
            },
            fields: 'gridProperties.columnCount,gridProperties.rowCount',
          },
        },
        {
          updateCells: {
            range: {
              sheetId,
              startRowIndex: 0,
              endRowIndex: Math.max(output.length, values.length),
              startColumnIndex: 0,
              endColumnIndex: Math.max(target.length, headers.length),
            },
            rows: output.map((row) => ({
              values: row.map((v) => ({
                userEnteredValue: { stringValue: v },
              })),
            })),
            fields: 'userEnteredValue',
          },
        },
      ]
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: spreadsheetId(),
        requestBody: { requests },
      })
      results.push({
        kind,
        status: populated ? 'migrated' : 'initialized',
        rowCount: rows.length,
        backup,
      })
    }
    return results
  }))
}
