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
  /** 本人確認前など、どの顧客か決まっていないため判断できない */
  | { status: 'unconfirmed' }

export function buildVisitHistory(
  questionnaire: Pick<QuestionnaireData, 'customerId' | 'reservationId' | 'staffReviewStatus' | 'staffReviewNotes'>,
  reservation: Pick<Reservation, 'id' | 'diveDate'> | undefined,
  customers: Customer[],
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[],
  roster: Pick<RosterEntry, 'customerId' | 'reservationId' | 'diveDate'>[],
): VisitHistory {
  if (!hasConfirmedCustomer(questionnaire)) return { status: 'unconfirmed' }
  const customer = customers.find((c) => c.id === questionnaire.customerId)
  if (!customer) return { status: 'unconfirmed' }

  const reservationId = reservation?.id ?? questionnaire.reservationId
  const counted = countedReservationIds(customer, questionnaires)
  const pastVisits = Math.max(
    0,
    (Number(customer.visitCount) || 0) - (counted.includes(reservationId) ? 1 : 0),
  )
  if (pastVisits === 0) return { status: 'first' }

  // 前回のダイブ日：今回の予約より前の受付（名簿）と、台帳の最終来店日のうち新しいほう
  const today = reservation?.diveDate ?? ''
  const before = (date: string) => Boolean(date) && (!today || date < today)
  const dates = [
    ...roster
      .filter((entry) => entry.customerId === customer.id && entry.reservationId !== reservationId)
      .map((entry) => normalizeVisitDate(entry.diveDate)),
    normalizeVisitDate(customer.lastVisit),
  ].filter(before)
  const previousDiveDate = dates.sort().pop() ?? ''
  return { status: 'returning', pastVisits, previousDiveDate }
}
