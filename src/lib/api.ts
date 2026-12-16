/**
 * クライアント側データ取得関数。
 * サーバーの API ルートを fetch し、Google Sheets のデータを操作する。
 */

import type { VisitCountReviewRow } from './visitCountReview'
import type { VisitHistory } from './visitHistory'
import type { CustomerFieldErrors } from './customerValidation'
import type { NewCustomerFieldErrors, NewCustomerInput } from './customerCreation'
import type {
  RosterEntry,
  Reservation,
  ReservationInput,
  QuestionnaireData,
  QuestionnaireReservationLink,
  QuestionnaireFormData,
  QuestionnaireSummary,
  QuestionnaireListItem,
  Customer,
} from '@/types'

// ─── 予約 ─────────────────────────────────────────────────────

/** 予約新規登録の入力。id・登録日時・コース名等の転記はサーバー側で行う。 */
export type NewReservationForm = {
  guestName: string
  guestPhone: string
  guestEmail: string
  diveDate: string
  timeSlot: Reservation['timeSlot']
  courseId: string
  guestCount: number
  channel: Reservation['channel']
  status?: string
  staffId?: string
  divePoint?: string
  staffNote?: string
}

export class ApiRequestError extends Error {
  readonly status: number
  readonly fields?: Record<string, string>

  constructor(
    message: string,
    status: number,
    fields?: Record<string, string>
  ) {
    super(message)
    this.name = 'ApiRequestError'
    this.status = status
    this.fields = fields
  }
}

/** fresh: サーバーの短期キャッシュを使わず最新を読む（競合後の再読込など） */
export type FetchListOptions = { fresh?: boolean }

export async function fetchReservations({ fresh = false }: FetchListOptions = {}): Promise<Reservation[]> {
  const res = await fetch(fresh ? '/api/reservations?fresh=1' : '/api/reservations')
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiRequestError(body?.error || 'Failed to fetch reservations', res.status)
  }
  return res.json()
}

export type AssignableStaffOption = {
  id: string
  displayName: string
}

export async function fetchAssignableStaff(): Promise<AssignableStaffOption[]> {
  const res = await fetch('/api/reservations/staff')
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiRequestError(body?.error || '担当スタッフ一覧を取得できませんでした', res.status)
  }
  const body = await res.json().catch(() => ({}))
  return Array.isArray(body?.staff) ? body.staff : []
}

export type CreatedReservationResponse = {
  ok?: boolean
  id?: string
  questionnaireToken?: string
  questionnaireTokenExpiresAt?: string
  questionnaireEmail?: {
    sent: boolean
    reason?: 'not_configured' | 'send_failed'
  }
}

export async function createReservation(
  data: ReservationInput | NewReservationForm
): Promise<CreatedReservationResponse> {
  const res = await fetch('/api/reservations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new ApiRequestError(
      body?.message ?? '予約の登録に失敗しました。入力内容を確認してください',
      res.status,
      body?.fields
    )
  }
  return body
}

export async function deleteReservation(id: string): Promise<void> {
  const res = await fetch('/api/reservations', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new ApiRequestError(body?.error || '予約を削除できませんでした', res.status)
  }
}

export async function patchReservation(
  id: string,
  delta: Partial<Reservation>,
  expectedUpdatedAt: string
): Promise<string> {
  const res = await fetch('/api/reservations', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, ...delta, expectedUpdatedAt }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok)
    throw new ApiRequestError(body.error || '保存に失敗しました', res.status)
  if (typeof body.updatedAt !== 'string')
    throw new Error('更新結果を確認できませんでした')
  return body.updatedAt
}

export async function addReservationShopContactLog(
  id: string,
  expectedUpdatedAt: string | undefined,
  shopContactLog: {
    decision: 'cancel' | 'reschedule' | 'notice'
    channel: 'phone' | 'email' | 'ota' | 'sms_line' | 'in_person'
    result: 'contacted' | 'no_answer' | 'send_failed' | 'pending'
    nextAction?: string
  },
): Promise<{ updatedAt: string; shopContactLogs: string }> {
  const res = await fetch('/api/reservations', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, expectedUpdatedAt, shopContactLog }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new ApiRequestError(body.error || '連絡記録の保存に失敗しました', res.status)
  }
  if (typeof body.updatedAt !== 'string' || typeof body.shopContactLogs !== 'string') {
    throw new Error('更新結果を確認できませんでした')
  }
  return { updatedAt: body.updatedAt, shopContactLogs: body.shopContactLogs }
}

/** OTA予約CSV取込の結果（サーバー src/lib/otaCsvImport.ts と同じ形） */
export type OtaCsvRow = {
  line: number
  status: 'ready' | 'imported' | 'duplicate' | 'invalid'
  guestName?: string
  diveDate?: string
  courseName?: string
  reservationId?: string
  messages: string[]
}
export type OtaCsvImportResult = {
  dryRun: boolean
  imported: number
  ready: number
  duplicates: number
  invalid: number
  rows: OtaCsvRow[]
}

/** OTA予約CSVを取り込む。dryRun=true は保存せず判定結果だけを返す */
export async function importOtaCsv(csv: string, dryRun: boolean): Promise<OtaCsvImportResult> {
  const res = await fetch('/api/reservations/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ csv, dryRun }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const message = [body?.error, body?.detail].filter(Boolean).join(' ')
    throw new ApiRequestError(message || 'CSVを取り込めませんでした', res.status)
  }
  return body
}

// ─── 問診票 ───────────────────────────────────────────────────

export function fetchQuestionnaires(options?: FetchListOptions & { today?: boolean }): Promise<QuestionnaireData[]>
export function fetchQuestionnaires(
  query: string
): Promise<QuestionnaireSummary[]>
export async function fetchQuestionnaires(
  queryOrOptions: string | (FetchListOptions & { today?: boolean }) = ''
): Promise<QuestionnaireData[] | QuestionnaireSummary[]> {
  const query = typeof queryOrOptions === 'string' ? queryOrOptions : ''
  const fresh = typeof queryOrOptions === 'object' && queryOrOptions.fresh
  const today = typeof queryOrOptions === 'object' && queryOrOptions.today
  const res = await fetch(
    `/api/questionnaires?q=${encodeURIComponent(query)}${fresh ? '&fresh=1' : ''}${today ? '&today=1' : ''}`,
  )
  if (res.status === 410) throw new Error('QR_EXPIRED')
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiRequestError(body?.error || 'Failed to fetch questionnaires', res.status)
  }
  return res.json()
}

/** 問診票管理画面の一覧（予約情報つき・健康情報は要注意の件数だけ）。id 指定で1件に絞る */
export async function fetchQuestionnaireListItems(
  options: FetchListOptions & { id?: string } = {}
): Promise<QuestionnaireListItem[]> {
  const params = new URLSearchParams()
  if (options.id) params.set('id', options.id)
  if (options.fresh) params.set('fresh', '1')
  const qs = params.toString()
  const res = await fetch(qs ? `/api/questionnaires/summary?${qs}` : '/api/questionnaires/summary', { cache: 'no-store' })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new ApiRequestError(body?.error || 'Failed to fetch questionnaires', res.status)
  }
  return res.json()
}

export async function fetchQuestionnaireReservationLinks(
  customerId: string,
): Promise<QuestionnaireReservationLink[]> {
  const res = await fetch(`/api/questionnaires?customerId=${encodeURIComponent(customerId)}`)
  if (!res.ok) throw new Error('Failed to fetch questionnaire reservation links')
  return res.json()
}

export async function fetchQuestionnaireById(
  id: string
): Promise<QuestionnaireData> {
  const res = await fetch(`/api/questionnaires?id=${encodeURIComponent(id)}`)
  if (!res.ok) throw new Error('Failed to fetch questionnaire')
  return res.json()
}

export async function submitQuestionnaire(
  data: QuestionnaireFormData & { reservationId: string }
): Promise<void> {
  const res = await fetch('/api/questionnaires', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (!res.ok) throw new Error('Failed to submit questionnaire')
}

export interface ReassignQuestionnaireResult {
  ok: true
  questionnaire: QuestionnaireData
  previousCustomerId: string
  newCustomerId: string
  warning: string
}

export async function reassignQuestionnaireCustomer(
  questionnaireId: string,
  target: { customerId: string } | { createCustomer: true }
): Promise<ReassignQuestionnaireResult> {
  const res = await fetch('/api/questionnaires/reassign', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ questionnaireId, ...target }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new ApiRequestError(body?.error || '顧客の付け替えに失敗しました', res.status)
  }
  return body as ReassignQuestionnaireResult
}

export async function updateQuestionnaireParticipantStatus(
  id: string,
  participantStatus: 'active' | 'cancelled' | 'replaced',
  participantStatusNote?: string,
  requirePendingSubmission = false,
): Promise<QuestionnaireData> {
  const res = await fetch('/api/questionnaires', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      participantStatus,
      ...(requirePendingSubmission && { requirePendingSubmission: true }),
      ...(participantStatusNote !== undefined ? { participantStatusNote } : {}),
    }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new ApiRequestError(body?.error || '参加者状態の更新に失敗しました', res.status)
  }
  return body.questionnaire as QuestionnaireData
}

// ─── 顧客台帳 ─────────────────────────────────────────────────

export async function fetchCustomers(options: { includeMerged?: boolean } = {}): Promise<Customer[]> {
  const res = await fetch(options.includeMerged ? '/api/customers?includeMerged=1' : '/api/customers')
  if (!res.ok) throw new Error('Failed to fetch customers')
  return res.json()
}

export interface MergeCustomersResult {
  ok: true
  target: Customer
  source: Customer
  movedQuestionnaires: number
  movedReservations: number
}

export async function mergeCustomers(
  targetCustomerId: string,
  sourceCustomerId: string
): Promise<MergeCustomersResult> {
  const res = await fetch('/api/customers/merge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ targetCustomerId, sourceCustomerId }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new ApiRequestError(body?.error || '顧客の統合に失敗しました', res.status)
  }
  return body as MergeCustomersResult
}

/** 手動登録で同一人物の可能性があるとして返された既存顧客 */
export interface DuplicateCustomerCandidate {
  id: string
  lastName: string
  firstName: string
  lastNameKana: string
  firstNameKana: string
  birthDate: string
  phone: string
  email: string
  /** 一致した項目（例：「電話番号・氏名が一致」） */
  reasons: string
}

/** 顧客の手動新規登録の結果。 */
export type CreateCustomerResult =
  | { status: 'created'; message: string; customer: Customer }
  /** サーバーサイドバリデーションで弾かれた（フィールド名 → メッセージ） */
  | { status: 'invalid'; message: string; fields: NewCustomerFieldErrors }
  /** 同一人物の可能性がある顧客がいる。別人なら confirmDuplicate で再送する */
  | { status: 'duplicate'; message: string; candidates: DuplicateCustomerCandidate[] }
  | { status: 'error'; message: string }

export async function createCustomer(
  data: NewCustomerInput,
  options: { confirmDuplicate?: boolean } = {}
): Promise<CreateCustomerResult> {
  const res = await fetch('/api/customers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...data, confirmDuplicate: options.confirmDuplicate === true }),
  })
  const body = await res.json().catch(() => ({}))

  if (res.status === 201 && typeof body.customer?.id === 'string') {
    return { status: 'created', message: body.message ?? '', customer: body.customer }
  }
  if (body?.error === 'VALIDATION_ERROR') {
    return { status: 'invalid', message: body.message ?? '', fields: body.fields ?? {} }
  }
  if (res.status === 409 && body?.error === 'DUPLICATE_CANDIDATES') {
    return { status: 'duplicate', message: body.message ?? '', candidates: body.candidates ?? [] }
  }
  return { status: 'error', message: body?.message ?? '登録に失敗しました。' }
}

/** 顧客情報更新の結果。 */
export type PatchCustomerResult =
  | { status: 'ok'; message: string; customer: Customer }
  /** サーバーサイドバリデーションで弾かれた（フィールド名 → メッセージ） */
  | { status: 'invalid'; message: string; fields: CustomerFieldErrors }
  /** 他スタッフが先に更新していた（MSG-20）。customer は最新の内容 */
  | { status: 'conflict'; message: string; customer: Customer }
  | { status: 'error'; message: string }

export interface PatchCustomerOptions {
  /** 画面が読み込んだ時点の最終更新日時。渡すと更新競合を検知する */
  expectedUpdatedAt?: string
  /** true で競合を無視して上書き（原則後勝ち） */
  force?: boolean
}

export async function patchCustomer(
  id: string,
  delta: Partial<Customer>,
  options: PatchCustomerOptions = {}
): Promise<PatchCustomerResult> {
  const res = await fetch('/api/customers', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, ...delta, ...options }),
  })
  const body = await res.json().catch(() => ({}))

  if (res.ok && body.customer?.id === id)
    return {
      status: 'ok',
      message: body.message ?? '',
      customer: body.customer,
    }
  if (res.status === 409 && body.customer?.id === id) {
    return {
      status: 'conflict',
      message: body.message ?? '',
      customer: body.customer,
    }
  }
  if (body?.error === 'VALIDATION_ERROR') {
    return {
      status: 'invalid',
      message: body.message ?? '',
      fields: body.fields ?? {},
    }
  }
  return { status: 'error', message: body?.message ?? '保存に失敗しました。' }
}

export async function fetchRoster(options?: { includeDiveLevel?: boolean }): Promise<RosterEntry[]> {
  const url = options?.includeDiveLevel ? '/api/roster?includeDiveLevel=1' : '/api/roster'
  const r = await fetch(url)
  if (!r.ok) throw new Error('名簿を取得できません')
  return r.json()
}

export async function cancelRosterVisit(
  id: string,
  reason = '',
): Promise<{ ok: true; status: 'cancelled' | 'already_cancelled'; visitReverted: boolean; entry: RosterEntry }> {
  const r = await fetch('/api/roster', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, action: 'cancel_visit', reason }),
  })
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new ApiRequestError(body.error || '来店取り消しに失敗しました', r.status)
  return body
}
/** 受付画面の初回／再来店（Issue #96）。権限がなければ forbidden、取得できないときは null */
export async function fetchVisitHistory(
  questionnaireId: string,
): Promise<VisitHistory | { status: 'forbidden' } | null> {
  const r = await fetch(`/api/questionnaires/visit-history?id=${encodeURIComponent(questionnaireId)}`, {
    cache: 'no-store',
  })
  if (r.status === 403) return { status: 'forbidden' }
  if (!r.ok) return null
  return r.json()
}
/** 来店回数の見直しリスト（Issue #147） */
export async function fetchVisitCountReview(): Promise<VisitCountReviewRow[]> {
  const r = await fetch('/api/customers/visit-review', { cache: 'no-store' })
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new ApiRequestError(body?.error || '見直しリストを読み込めませんでした。', r.status)
  return body.rows ?? []
}
/** 来店回数の見直しの操作（Issue #147） */
export type VisitCountReviewAction =
  | { action: 'align' }
  | { action: 'keep' }
  | { action: 'set'; visitCount: string; lastVisit: string }
export type VisitCountReviewResult =
  | { status: 'saved' }
  | { status: 'invalid'; fields: Partial<Record<'visitCount' | 'lastVisit', string>> }
/** 1人の顧客の来店回数を見直す。入力の誤りは invalid、それ以外の失敗は例外 */
export async function reviewVisitCount(
  customerId: string,
  expectedUpdatedAt: string,
  expectedRosterVersion: string,
  operation: VisitCountReviewAction,
): Promise<VisitCountReviewResult> {
  const r = await fetch('/api/customers/visit-review', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ customerId, expectedUpdatedAt, expectedRosterVersion, ...operation }),
  })
  const body = await r.json().catch(() => ({}))
  if (r.status === 400 && body?.error === 'VALIDATION_ERROR') return { status: 'invalid', fields: body.fields ?? {} }
  if (!r.ok) throw new ApiRequestError(body?.message || body?.error || '来店回数を更新できませんでした。', r.status)
  return { status: 'saved' }
}
export async function addRoster(data: {
  questionnaireId: string
  qrToken?: string
  method: RosterEntry['checkInMethod']
  source?: 'handoff'
}) {
  const r = await fetch('/api/roster', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  const b = await r.json()
  if (!r.ok) throw new Error(b.error || '受付できません')
  return b
}
export async function issueQuestionnaireUrl(id: string, reissue = false) {
  const r = await fetch('/api/reservations/questionnaire-url', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, reissue }),
  })
  const b = await r.json()
  if (!r.ok) throw new Error(b.error || '発行できません')
  return b as {
    questionnaireToken: string
    questionnaireTokenExpiresAt: string
  }
}
