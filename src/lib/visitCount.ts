import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'
import { nextUpdatedAt } from './updateVersion'

/**
 * 来店回数の定義（Issue #96 / docs/12_来店受付フロー.md）
 *
 * - 来店回数 = 当日受付（名簿への追加）が済んだ予約の数。顧客×予約ごとに1回だけ数える。
 * - 加算するのは「名簿に追加された」かつ「問診票が本人確認済みの顧客に紐付いている」とき。
 *   どちらが先でも、後から揃った時点で1回だけ加算する。
 * - 問診票の送信・予約・キャンセル・未受診（受付なし）では加算しない。
 * - 最終来店日は受付した予約のダイビング日（問診の送信日ではない）。
 */

export function parseIdList(value?: string): string[] {
  try {
    const ids: unknown = JSON.parse(value ?? '[]')
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/**
 * 加算済みの予約ID一覧。旧版は問診IDを保存していたため、問診から予約IDへ変換して重複を除く。
 * 旧版で問診送信時に加算済みの予約も含まれるので、受付時に二重加算しない。
 */
export function countedReservationIds(
  customer: Pick<Customer, 'countedReservationIds' | 'countedQuestionnaireIds'>,
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[],
): string[] {
  const reservationByQuestionnaireId = new Map(
    questionnaires.map((questionnaire) => [questionnaire.id, questionnaire.reservationId] as const),
  )
  const ids = [
    ...parseIdList(customer.countedReservationIds),
    ...parseIdList(customer.countedQuestionnaireIds),
  ].map((id) => reservationByQuestionnaireId.get(id) ?? id)
  return ids.filter((id, index) => ids.indexOf(id) === index)
}

/** 問診票が本人確認済みの顧客に紐付いているか（要対応のままの票では加算しない） */
export function hasConfirmedCustomer(
  questionnaire: Pick<QuestionnaireData, 'customerId' | 'staffReviewStatus'>,
): boolean {
  return Boolean(questionnaire.customerId) && questionnaire.staffReviewStatus !== '要対応'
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
  const lastVisit = customer.lastVisit && customer.lastVisit > reservation.diveDate
    ? customer.lastVisit
    : reservation.diveDate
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
}

export type CheckinVisitResult = 'counted' | 'already_counted' | 'not_checked_in' | 'unconfirmed'

/**
 * 名簿追加と本人確認の両方が揃った問診票について、来店回数を1回だけ加算する（JSON・Sheets用）。
 * 名簿追加と本人確認のどちらからも呼ぶ。PostgreSQL は同じ判定を1トランザクションで行う。
 */
export async function recordCheckinVisitInLock(
  store: VisitCountStore,
  questionnaireId: string,
): Promise<CheckinVisitResult> {
  const [questionnaires, reservations, customers, roster] = await Promise.all([
    store.getQuestionnaires(),
    store.getReservations(),
    store.getCustomers(),
    store.getRoster(),
  ])
  const questionnaire = questionnaires.find((item) => item.id === questionnaireId)
  if (!questionnaire || !hasConfirmedCustomer(questionnaire)) return 'unconfirmed'
  if (!roster.some((entry) => entry.questionnaireId === questionnaireId)) return 'not_checked_in'
  const reservation = reservations.find((item) => item.id === questionnaire.reservationId)
  const customer = customers.find((item) => item.id === questionnaire.customerId)
  if (!reservation || !customer) return 'unconfirmed'
  const update = buildVisitUpdate(customer, reservation, questionnaires)
  if (!update) return 'already_counted'
  await store.updateCustomer(customer.id, update)
  return 'counted'
}
