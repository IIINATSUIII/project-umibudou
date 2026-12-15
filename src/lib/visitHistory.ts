/**
 * 受付画面に出す「初回／再来店」（Issue #96 / docs/13 の「今後の課題」）。
 * 来店回数は当日受付（名簿追加）で予約単位に加算される（lib/visitCount）。
 * 受付し直しや名簿追加の後に開いても同じ表示になるよう、今回の予約の分は除いて数える。
 */
import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'
import { countedReservationIds, normalizeVisitDate } from './customerLedger'
import { hasConfirmedCustomer } from './visitCount'

export type VisitHistory =
  | { status: 'first' }
  | { status: 'returning'; pastVisits: number; previousDiveDate: string }
  /**
   * どの顧客か決まっていないため判断できない。
   * needs_review：本人確認（要対応）の途中。not_linked：台帳に紐付いていない・顧客が見つからない（旧データなど）
   */
  | { status: 'unconfirmed'; reason: 'needs_review' | 'not_linked' }

export function buildVisitHistory(
  questionnaire: Pick<QuestionnaireData, 'customerId' | 'reservationId' | 'staffReviewStatus' | 'staffReviewNotes'>,
  reservation: Pick<Reservation, 'id' | 'diveDate'> | undefined,
  customers: Customer[],
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[],
  roster: (Pick<RosterEntry, 'customerId' | 'reservationId' | 'diveDate'> & Partial<Pick<RosterEntry, 'visitCancelled'>>)[],
): VisitHistory {
  const unconfirmed = {
    status: 'unconfirmed',
    reason: questionnaire.staffReviewStatus === '要対応' ? 'needs_review' : 'not_linked',
  } as const
  if (!hasConfirmedCustomer(questionnaire)) return unconfirmed
  const customer = customers.find((c) => c.id === questionnaire.customerId)
  if (!customer) return unconfirmed

  const reservationId = reservation?.id ?? questionnaire.reservationId
  const counted = countedReservationIds(customer, questionnaires)
  const pastVisits = Math.max(
    0,
    (Number(customer.visitCount) || 0) - (counted.includes(reservationId) ? 1 : 0),
  )
  if (pastVisits === 0) return { status: 'first' }

  // 前回のダイブ日：ほかの予約の受付（名簿）と、台帳の最終来店日のうち新しいほう。
  // 名簿は予約IDで今回を除けるので当日（同じ日の別の予約）も含める。最終来店日は今回の分かもしれないので当日より前だけ
  const today = reservation?.diveDate ?? ''
  const onOrBefore = (date: string) => Boolean(date) && (!today || date <= today)
  const lastVisit = normalizeVisitDate(customer.lastVisit)
  const dates = [
    ...roster
      .filter((entry) => !entry.visitCancelled && entry.customerId === customer.id && entry.reservationId !== reservationId)
      .map((entry) => normalizeVisitDate(entry.diveDate))
      .filter(onOrBefore),
    ...(lastVisit && (!today || lastVisit < today) ? [lastVisit] : []),
  ]
  const previousDiveDate = dates.sort().pop() ?? ''
  return { status: 'returning', pastVisits, previousDiveDate }
}
