/**
 * Primary datastore selection. PostgreSQL is opt-in until data import and cutover
 * are explicitly completed; without DATA_STORE=postgres, legacy selection stays
 * Sheets-if-configured, otherwise local JSON.
 */

import type { Customer, QuestionnaireData, QuestionnaireFormData, Reservation, ReservationEmail, ReservationInput, RosterEntry } from '@/types'
import * as sheets from './sheets'
import * as local from './localStore'
import * as postgres from './postgresStore'
import type { CancelRosterVisitResult, CheckinVisitResult } from './visitCount'
export { DataStoreError } from './dataStoreErrors'

export interface PublicQuestionnaireSubmission {
  reservationId: string
  reservationToken: string
  /** 参加者交代用の1回限り専用提出トークン（指定時は共有URL枠ではなく交代専用枠を消費・Issue #160） */
  replacementToken?: string
  submissionId: string
  formData: QuestionnaireFormData
  /** 一時保存から再開した提出の場合、同一トランザクションで該当下書きを無効化する（Issue #163）。 */
  draftResumeCode?: string
}

export interface StaffQuestionnaireSubmission {
  reservationId: string
  submissionId: string
  formData: QuestionnaireFormData
}

export type PublicQuestionnaireSubmissionResult = {
  status: 'saved' | 'replayed'
  questionnaire: QuestionnaireData
  requiresStaffReview: boolean
  hasNextParticipant: boolean
}

export type QuestionnaireResolutionResult =
  | { status: 'resolved'; questionnaire: QuestionnaireData }
  | { status: 'not_found' }
  | { status: 'not_pending' }
  | { status: 'customer_not_found' }
  /** customerId は、問診がすでに紐付いている顧客 */
  | { status: 'customer_conflict'; customerId: string }

export type QuestionnaireReassignTarget =
  | { customerId: string }
  | { createCustomer: true }

export type QuestionnaireReassignResult =
  | { status: 'reassigned'; questionnaire: QuestionnaireData; previousCustomerId: string; newCustomerId: string }
  | { status: 'not_found' }
  | { status: 'not_linked' }
  | { status: 'same_customer' }
  | { status: 'customer_not_found' }

export type CustomerMergeResult =
  | { status: 'merged'; target: Customer; source: Customer; movedQuestionnaires: number; movedReservations: number }
  | { status: 'same_customer' }
  | { status: 'not_found' }
  | { status: 'already_merged' }

export type QuestionnaireParticipantStatusResult =
  | { status: 'updated'; questionnaire: QuestionnaireData }
  | { status: 'not_found' }
  | { status: 'conflict'; message: string }

export type RosterCheckinDecision = (
  questionnaire: QuestionnaireData | undefined,
  reservation: Reservation | undefined,
  existing: RosterEntry | undefined,
) => { error: string } | { entry: RosterEntry }

export type RosterCheckinResult =
  | { error: string }
  | { ok: true; entry: RosterEntry; alreadyExists?: true; visit: CheckinVisitResult }

export type CheckinQrResult =
  | { error: string; status: 404 | 409 | 410 }
  | { questionnaireId: string; alreadyCheckedIn: boolean }

export type CheckinQrDecision = (
  questionnaire: QuestionnaireData | undefined,
  reservation: Reservation | undefined,
) => CheckinQrResult

export type RosterWriteOptions = { requireConfirmedReservation?: boolean }
export type DeleteReservationResult = 'deleted' | 'not_found' | 'has_related_records'

export interface DataStore {
  getReservations(): Promise<Reservation[]>
  /** 公開予約の Idempotency-Key でできた予約を探す（PostgreSQL。未実装のストアは getReservations から探す） */
  findReservationByPublicRequestKey?(requestKey: string): Promise<Reservation | undefined>
  /** 指定の時刻以降に公開予約フォームから同じメールアドレス（小文字）でできた予約の数（PostgreSQL） */
  countRecentPublicReservationsByEmail?(normalizedEmail: string, sinceIso: string): Promise<number>
  addReservation(data: ReservationInput): Promise<Reservation>
  getReservationEmails(): Promise<ReservationEmail[]>
  addReservationEmail(email: ReservationEmail): Promise<void | ReservationEmail>
  updateReservationEmail(id: string, patch: Partial<ReservationEmail>): Promise<void | ReservationEmail>
  createPublicReservationWithReceipt?(reservation: Reservation, email: ReservationEmail): Promise<{
    status: 'created' | 'replayed' | 'conflict'
    reservation: Reservation
  }>
  claimReservationEmail?(nowMs: number, maxAttempts: number, leaseMs: number): Promise<ReservationEmail | undefined>
  updateReservationEmailIfClaimed?(id: string, attemptCount: number, lockedUntil: string, patch: Partial<ReservationEmail>): Promise<boolean>
  retryReservationEmailByReservationId?(reservationId: string): Promise<'requeued' | 'already_sent' | 'not_found' | 'in_progress'>
  /** 一括登録（任意）。未実装のストアでは addReservation を順に呼ぶ。 */
  addReservations?(data: ReservationInput[]): Promise<Reservation[]>
  updateReservation(id: string, data: ReservationInput): Promise<void>
  updateReservation(id: string, data: ReservationInput, expectedUpdatedAt?: string): Promise<void>
  deleteReservation(id: string): Promise<DeleteReservationResult>
  getQuestionnaires(): Promise<QuestionnaireData[]>
  /** 予約1件を読む（PostgreSQL。未実装のストアは getReservations から探す） */
  getReservationById?(id: string): Promise<Reservation | undefined>
  /** 問診URLのトークン（共有・交代用）に対応する予約と、その予約の問診だけを読む（PostgreSQL） */
  getQuestionnaireAccessScope?(token: string): Promise<{ reservations: Reservation[]; questionnaires: QuestionnaireData[] }>
  /** 予約の問診だけを読む（PostgreSQL） */
  getQuestionnairesByReservationId?(reservationId: string): Promise<QuestionnaireData[]>
  /** 送信IDの問診を読む（PostgreSQL） */
  getQuestionnaireBySubmissionId?(submissionId: string): Promise<QuestionnaireData | undefined>
  addQuestionnaire(data: Omit<QuestionnaireData, 'id'>): Promise<QuestionnaireData>
  /** Sheets・JSON の交代票と元の交代枠を同じ書き込みで保存する。 */
  addReplacementQuestionnaire?(sourceId: string, data: Omit<QuestionnaireData, 'id'>): Promise<QuestionnaireData>
  searchQuestionnaires(query: string): Promise<QuestionnaireData[]>
  getQuestionnaireById(id: string): Promise<QuestionnaireData | undefined>
  updateQuestionnaire(id: string, data: Partial<QuestionnaireData>): Promise<QuestionnaireData>
  getCustomers(): Promise<Customer[]>
  searchCustomers(query: string): Promise<Customer[]>
  addCustomer(data: Customer): Promise<void>
  /**
   * 既存顧客との照合と追加を1つのトランザクションで行う（PostgreSQL用・Issue #141）。
   * findDuplicates が候補を返したら追加しない。未実装のストアは API 側が共有の書き込みロック内で処理する。
   */
  addCustomerUnlessDuplicate?<T>(
    data: Customer,
    findDuplicates: (customers: Customer[]) => T[]
  ): Promise<{ status: 'created' } | { status: 'duplicate'; candidates: T[] }>
  updateCustomer(id: string, data: Partial<Customer>, expectedUpdatedAt?: string): Promise<void>
  /** PostgreSQL: 名簿・問診との照合と顧客の更新を同じトランザクションで行う。 */
  updateVisitReview?<T>(
    id: string,
    decide: (current: Customer | undefined, roster: RosterEntry[], questionnaires: QuestionnaireData[]) => {
      result: T
      update?: Partial<Customer>
    },
  ): Promise<T>
  getRoster(): Promise<RosterEntry[]>
  addRoster(data: RosterEntry, options?: RosterWriteOptions): Promise<void | RosterEntry>
  /** 予約・問診の最新状態を確認し、名簿とQRの使用状態を同時に更新する（PostgreSQL）。 */
  checkInRoster?(questionnaireId: string, decide: RosterCheckinDecision, options?: RosterWriteOptions): Promise<RosterCheckinResult>
  /** 予約と問診の最新状態をロック内で確認し、QRだけを使用済みにする（PostgreSQL）。 */
  consumeCheckinQr?(token: string, decide: CheckinQrDecision): Promise<CheckinQrResult>
  /** 本人確認の前に受付した名簿へ顧客IDを記録、または海況中止状態を更新する（Issue #96 / #177） */
  updateRoster(
    id: string,
    data: Partial<Pick<RosterEntry, 'customerId' | 'visitCancelled' | 'visitCancelledAt' | 'visitCancelReason'>>,
  ): Promise<void>
  /** 受付後の海況中止等で名簿を来店対象外にし、来店回数・最終来店日を取り消す（PostgreSQL用・Issue #177） */
  cancelRosterVisit?(rosterId: string, reason?: string): Promise<CancelRosterVisitResult>
  /** PostgreSQL provides cross-instance transactional implementations; legacy stores use their existing flow. */
  submitPublicQuestionnaire?(input: PublicQuestionnaireSubmission): Promise<PublicQuestionnaireSubmissionResult>
  /** Staff submissions use the same atomic identity review and linking flow without guest-link expiry checks. */
  submitStaffQuestionnaire?(input: StaffQuestionnaireSubmission): Promise<PublicQuestionnaireSubmissionResult>
  resolveQuestionnaireForCustomer?(questionnaireId: string, customerId: string): Promise<QuestionnaireResolutionResult>
  /** 名簿追加済み・本人確認済みの問診票について来店回数を1回だけ加算する（Issue #96）。未実装のストアは lib/visitCount を共有ロック内で使う。 */
  recordCheckinVisit?(questionnaireId: string): Promise<CheckinVisitResult>
  /** 本人確認の結果、別人と判断した問診を新規顧客として登録する（PostgreSQLのみ。旧ストアはAPI側で処理） */
  registerQuestionnaireAsNewCustomer?(questionnaireId: string): Promise<QuestionnaireResolutionResult>
  /** 確認済み問診票の顧客を別顧客（または新規顧客）へ付け替える（PostgreSQL用・Issue #107） */
  reassignQuestionnaireCustomer?(questionnaireId: string, target: QuestionnaireReassignTarget): Promise<QuestionnaireReassignResult>
  /** 重複した顧客を1人に統合する（PostgreSQL用・Issue #106） */
  mergeCustomers?(targetCustomerId: string, sourceCustomerId: string, mergedBy: string): Promise<CustomerMergeResult>
  /** 複数人予約の参加者交代・一部キャンセル・有効復帰を予約行ロック内で原子的に更新する（PostgreSQL用・Issue #160） */
  updateQuestionnaireParticipantStatus?(input: {
    questionnaireId: string
    participantStatus: 'active' | 'cancelled' | 'replaced'
    requirePendingSubmission?: boolean
    participantStatusNote?: string
    replacementToken?: string
    replacementTokenExpiresAt?: string
  }): Promise<QuestionnaireParticipantStatusResult>
}

export const USE_SHEETS = !!(
  process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL &&
  process.env.GOOGLE_PRIVATE_KEY &&
  process.env.GOOGLE_SPREADSHEET_ID
)

const configuredStore = process.env.DATA_STORE
if (configuredStore && !['postgres', 'sheets', 'json'].includes(configuredStore)) {
  throw new Error(`Unsupported DATA_STORE value: ${configuredStore}`)
}

if (configuredStore === 'postgres' && !process.env.DATABASE_URL) {
  throw new Error('DATA_STORE=postgres requires DATABASE_URL; refusing to fall back to a different store')
}

export const USE_POSTGRES = configuredStore === 'postgres'
export const store: DataStore = USE_POSTGRES
  ? postgres
  : configuredStore === 'json'
    ? local
    : configuredStore === 'sheets' || USE_SHEETS
      ? sheets
      : local

/** 共有サービスアカウントの読取枠（既定60回/分）を持つSheetsが主ストアか（Issue #68） */
export const USES_SHEETS_STORE = store === sheets
