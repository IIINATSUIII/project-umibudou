import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'
import { nextUpdatedAt } from './updateVersion'
import { countedReservationIds, normalizeVisitDate } from './customerLedger'
import { isAutoLinkedProfileReview } from './customerMatching'

/**
 * 来店回数の定義（Issue #96 / docs/13_来店受付フロー.md）
 *
 * - 来店回数 = 当日受付（名簿への追加）が済んだ予約の数。顧客×予約ごとに1回だけ数える。
 * - 加算するのは「名簿に追加された」かつ「問診票が本人確認済みの顧客に紐付いている」とき。
 *   どちらが先でも、後から揃った時点で1回だけ加算する。
 * - 問診票の送信・予約・キャンセル・未受診（受付なし）では加算しない。
 * - 最終来店日は受付した予約のダイビング日（問診の送信日ではない）。
 */

// 加算済み予約IDの読み取り（旧形式の問診IDを含む）と日付の正規化は台帳ルールと共通にする。
export { countedReservationIds } from './customerLedger'

/**
 * 問診票の顧客が決まっているか。決まっていれば受付時に来店回数を加算する。
 * - 要対応でない問診：照合ルールまたはスタッフの本人確認で顧客IDが決まっている
 * - 3点一致で自動紐付けし、連絡先などが台帳と違うだけの要対応：本人は決まっている（台帳の更新だけが保留）
 * 反映先が決まっていない要対応（候補が複数・一部一致・新規登録の途中など）では加算しない。
 */
export function hasConfirmedCustomer(
  questionnaire: Pick<QuestionnaireData, 'customerId' | 'staffReviewStatus' | 'staffReviewNotes'>,
): boolean {
  if (!questionnaire.customerId) return false
  return questionnaire.staffReviewStatus !== '要対応' || isAutoLinkedProfileReview(questionnaire)
}

/**
 * 1回分の来店を顧客へ加算する差分。すでに数えた予約なら null（再送・再受付で二重加算しない）。
 */
export function buildVisitUpdate(
  customer: Customer,
  reservation: Pick<Reservation, 'id' | 'diveDate'>,
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[],
  now: number = Date.now(),
): Partial<Customer> | null {
  const counted = countedReservationIds(customer, questionnaires)
  if (counted.includes(reservation.id)) return null
  const previous = normalizeVisitDate(customer.lastVisit)
  const lastVisit = previous > reservation.diveDate ? previous : reservation.diveDate
  return {
    visitCount: (Number(customer.visitCount) || 0) + 1,
    countedReservationIds: JSON.stringify([...counted, reservation.id]),
    lastVisit,
    updatedAt: nextUpdatedAt(customer.updatedAt, now),
  }
}

/** 来店加算が読み書きするストア（JSON・Sheets）。呼び出し側が共有書込ロックを持つこと。 */
export interface VisitCountStore {
  getQuestionnaires(): Promise<QuestionnaireData[]>
  getReservations(): Promise<Reservation[]>
  getCustomers(): Promise<Customer[]>
  getRoster(): Promise<RosterEntry[]>
  updateCustomer(id: string, data: Partial<Customer>): Promise<void>
  updateRoster(
    id: string,
    data: Partial<Pick<RosterEntry, 'customerId' | 'visitCancelled' | 'visitCancelledAt' | 'visitCancelReason'>>,
  ): Promise<void>
}

export type CheckinVisitResult = 'counted' | 'already_counted' | 'not_checked_in' | 'unconfirmed'
export type CancelRosterVisitResult =
  | { status: 'cancelled'; visitReverted: boolean; entry: RosterEntry }
  | { status: 'already_cancelled'; visitReverted: false; entry: RosterEntry }
  | { status: 'not_found' }

/**
 * 呼び出し側が同じ書込ロックの中で読み終えたデータ。渡したものは読み直さない。
 * Sheets は1回の読取が共有の読取枠（Issue #68）を使うため、受付のたびに全シートを読み直さないようにする。
 * 顧客は加算の直前に必ず読み直す（同じロック内の先行処理で更新されている場合があるため）。
 */
export interface KnownCheckinData {
  questionnaires?: QuestionnaireData[]
  reservations?: Reservation[]
  roster?: RosterEntry[]
}

/**
 * 名簿追加と本人確認の両方が揃った問診票について、来店回数を1回だけ加算する（JSON・Sheets用）。
 * 名簿追加と本人確認のどちらからも呼ぶ。PostgreSQL は同じ判定を1トランザクションで行う。
 *
 * 本人確認の前に受付した名簿は顧客IDが空欄で保存されるため、顧客が決まった時点で問診票の顧客IDを名簿にも記録する。
 * 来店回数は「名簿の該当顧客IDの件数」（DB設計編 No.21）なので、名簿と台帳の件数をそろえる。
 * 加算済みでも名簿が空欄なら埋める（前回、名簿の更新だけ失敗した場合も再操作で収束させる）。
 */
export async function recordCheckinVisitInLock(
  store: VisitCountStore,
  questionnaireId: string,
  known: KnownCheckinData = {},
): Promise<CheckinVisitResult> {
  const [questionnaires, reservations, customers, roster] = await Promise.all([
    known.questionnaires ?? store.getQuestionnaires(),
    known.reservations ?? store.getReservations(),
    store.getCustomers(),
    known.roster ?? store.getRoster(),
  ])
  const questionnaire = questionnaires.find((item) => item.id === questionnaireId)
  if (!questionnaire || !hasConfirmedCustomer(questionnaire)) return 'unconfirmed'
  const entry = roster.find((item) => item.questionnaireId === questionnaireId && !item.visitCancelled)
  if (!entry) return 'not_checked_in'
  const reservation = reservations.find((item) => item.id === questionnaire.reservationId)
  const customer = customers.find((item) => item.id === questionnaire.customerId)
  if (!reservation || !customer) return 'unconfirmed'
  // 問診票の顧客IDが正（docs/12）。旧版で氏名・電話の一致だけで別の顧客に付けた名簿も、ここで正しい顧客に直す。
  if (entry.customerId !== customer.id) await store.updateRoster(entry.id, { customerId: customer.id })
  const update = buildVisitUpdate(customer, reservation, questionnaires)
  if (!update) return 'already_counted'
  await store.updateCustomer(customer.id, update)
  return 'counted'
}

/**
 * 受付後に海況等で中止になった名簿エントリーについて、顧客の来店回数・最終来店日を取り消す差分を作る（Issue #177）。
 * 未加算・既に取消済み・同一顧客×同一予約で他に有効な名簿が残っている場合は null（冪等）。
 */
export function buildVisitRevertUpdate(
  customer: Customer,
  cancelledEntry: Pick<RosterEntry, 'id' | 'customerId' | 'reservationId' | 'diveDate'>,
  remainingActiveRoster: Pick<RosterEntry, 'id' | 'customerId' | 'reservationId' | 'diveDate' | 'visitCancelled'>[],
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[],
  reservations: Pick<Reservation, 'id' | 'diveDate'>[],
  now: number = Date.now(),
): Partial<Customer> | null {
  const counted = countedReservationIds(customer, questionnaires)
  if (!counted.includes(cancelledEntry.reservationId)) return null

  const hasOtherActiveForSameReservation = remainingActiveRoster.some(
    (entry) =>
      !entry.visitCancelled &&
      entry.id !== cancelledEntry.id &&
      entry.customerId === customer.id &&
      entry.reservationId === cancelledEntry.reservationId,
  )
  if (hasOtherActiveForSameReservation) return null

  const nextVisitCount = Math.max(0, (Number(customer.visitCount) || 0) - 1)
  const nextCounted = counted.filter((id) => id !== cancelledEntry.reservationId)

  let lastVisit = normalizeVisitDate(customer.lastVisit)
  const cancelledDate = normalizeVisitDate(cancelledEntry.diveDate)
  if (nextVisitCount === 0) {
    lastVisit = ''
  } else if (!lastVisit || cancelledDate >= lastVisit) {
    const reservationDateById = new Map(reservations.map((r) => [r.id, normalizeVisitDate(r.diveDate)]))
    const candidateDates = [
      ...remainingActiveRoster
        .filter((entry) => !entry.visitCancelled && entry.id !== cancelledEntry.id && entry.customerId === customer.id)
        .map((entry) => normalizeVisitDate(entry.diveDate)),
      ...nextCounted.map((reservationId) => reservationDateById.get(reservationId) ?? ''),
    ].filter(Boolean)
    lastVisit = candidateDates.sort().pop() ?? ''
  }

  return {
    visitCount: nextVisitCount,
    countedReservationIds: JSON.stringify(nextCounted),
    countedQuestionnaireIds: '[]',
    lastVisit,
    updatedAt: nextUpdatedAt(customer.updatedAt, now),
  }
}

/**
 * 受付済み名簿を「海況中止・来店対象外」として記録し、加算済みの来店回数・最終来店日を取り消す（JSON・Sheets用・Issue #177）。
 * 呼び出し側が共有書込ロックを持つこと。
 */
export async function cancelRosterVisitInLock(
  store: VisitCountStore,
  rosterId: string,
  reason = '',
  now: number = Date.now(),
): Promise<CancelRosterVisitResult> {
  const roster = await store.getRoster()
  const entry = roster.find((item) => item.id === rosterId)
  if (!entry) return { status: 'not_found' }

  const alreadyCancelled = Boolean(entry.visitCancelled)
  let updatedEntry: RosterEntry = entry
  if (!alreadyCancelled) {
    const cancelledAt = new Date(now).toISOString()
    const trimmedReason = reason.trim().slice(0, 200)
    await store.updateRoster(entry.id, {
      visitCancelled: true,
      visitCancelledAt: cancelledAt,
      visitCancelReason: trimmedReason,
    })
    updatedEntry = {
      ...entry,
      visitCancelled: true,
      visitCancelledAt: cancelledAt,
      visitCancelReason: trimmedReason,
    }
  }

  if (!updatedEntry.customerId || !updatedEntry.reservationId) {
    return { status: alreadyCancelled ? 'already_cancelled' : 'cancelled', visitReverted: false, entry: updatedEntry }
  }

  const [customers, questionnaires, reservations] = await Promise.all([
    store.getCustomers(),
    store.getQuestionnaires(),
    store.getReservations(),
  ])
  const customer = customers.find((item) => item.id === updatedEntry.customerId)
  if (!customer) {
    return { status: alreadyCancelled ? 'already_cancelled' : 'cancelled', visitReverted: false, entry: updatedEntry }
  }

  const remainingActiveRoster = roster.filter((item) => item.id !== entry.id && !item.visitCancelled)
  const update = buildVisitRevertUpdate(
    customer,
    updatedEntry,
    remainingActiveRoster,
    questionnaires,
    reservations,
    now,
  )
  if (!update) {
    return { status: alreadyCancelled ? 'already_cancelled' : 'cancelled', visitReverted: false, entry: updatedEntry }
  }
  await store.updateCustomer(customer.id, update)
  return { status: 'cancelled', visitReverted: true, entry: updatedEntry }
}
