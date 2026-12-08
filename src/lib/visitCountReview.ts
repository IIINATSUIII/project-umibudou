/**
 * 旧版で加算した来店回数の見直し（Issue #147 / docs/13）。
 *
 * #96 から来店回数は「当日受付（名簿追加）が済んだ予約の数」。旧版は問診の送信時に加算していたため、
 * キャンセル・未受診の分や、どの予約か記録のない加算が台帳に残っていることがある。
 * 台帳の来店回数と名簿の受付数を比べ、差がある顧客を一覧にする。自動では直さず、スタッフが顧客ごとに判断する。
 */
import type { Customer, QuestionnaireData, RosterEntry } from '@/types'
import { countedReservationIds, normalizeVisitDate } from './customerLedger'
import { isMergedCustomer } from './customerMerge'

type ReviewRosterEntry = Pick<RosterEntry, 'customerId' | 'reservationId' | 'diveDate'>

/** 一覧1行分。台帳の連絡先・健康情報などは含めない */
export interface VisitCountReviewRow {
  customerId: string
  name: string
  nameKana: string
  /** 台帳の来店回数 */
  visitCount: number
  /** 名簿で受付済みの予約の数 */
  rosterVisitCount: number
  /** 台帳で加算済みなのに名簿にない予約の数（キャンセル・未受診・旧データなど） */
  countedWithoutRoster: number
  /** 台帳の最終来店日 */
  lastVisit: string
  /** 名簿の最後のダイブ日 */
  rosterLastVisit: string
  updatedAt: string
}

/** 顧客ごとの名簿の受付（予約ID と ダイブ日） */
function rosterVisitsByCustomer(roster: ReviewRosterEntry[]): Map<string, Map<string, string>> {
  const visits = new Map<string, Map<string, string>>()
  for (const entry of roster) {
    if (!entry.customerId || !entry.reservationId) continue
    const byReservation = visits.get(entry.customerId) ?? new Map<string, string>()
    const date = normalizeVisitDate(entry.diveDate)
    const previous = byReservation.get(entry.reservationId) ?? ''
    byReservation.set(entry.reservationId, date > previous ? date : previous)
    visits.set(entry.customerId, byReservation)
  }
  return visits
}

function latest(dates: Iterable<string>): string {
  return Array.from(dates).filter(Boolean).sort().pop() ?? ''
}

/** 台帳の来店回数と名簿の受付数がずれている顧客の一覧（差が大きい順） */
export function buildVisitCountReview(
  customers: Customer[],
  roster: ReviewRosterEntry[],
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[] = [],
): VisitCountReviewRow[] {
  const visits = rosterVisitsByCustomer(roster)
  const rows: VisitCountReviewRow[] = []
  for (const customer of customers) {
    if (isMergedCustomer(customer)) continue
    const byReservation = visits.get(customer.id) ?? new Map<string, string>()
    const visitCount = Math.max(0, Math.floor(Number(customer.visitCount) || 0))
    const rosterVisitCount = byReservation.size
    if (visitCount === rosterVisitCount) continue
    const counted = countedReservationIds(customer, questionnaires)
    rows.push({
      customerId: customer.id,
      name: `${customer.lastName ?? ''} ${customer.firstName ?? ''}`.trim(),
      nameKana: `${customer.lastNameKana ?? ''} ${customer.firstNameKana ?? ''}`.trim(),
      visitCount,
      rosterVisitCount,
      countedWithoutRoster: counted.filter((id) => !byReservation.has(id)).length,
      lastVisit: normalizeVisitDate(customer.lastVisit),
      rosterLastVisit: latest(byReservation.values()),
      updatedAt: customer.updatedAt ?? '',
    })
  }
  return rows.sort((a, b) =>
    Math.abs(b.visitCount - b.rosterVisitCount) - Math.abs(a.visitCount - a.rosterVisitCount) ||
    a.customerId.localeCompare(b.customerId))
}

/**
 * 「名簿に合わせる」ときの台帳の更新差分。
 * 来店回数・加算済み予約ID・最終来店日を、名簿で受付済みの予約にそろえる。
 */
export function rosterAlignedVisitUpdate(
  customer: Pick<Customer, 'id'>,
  roster: ReviewRosterEntry[],
): Pick<Customer, 'visitCount' | 'countedReservationIds' | 'countedQuestionnaireIds' | 'lastVisit'> {
  const byReservation = rosterVisitsByCustomer(roster).get(customer.id) ?? new Map<string, string>()
  return {
    visitCount: byReservation.size,
    countedReservationIds: JSON.stringify(Array.from(byReservation.keys()).sort()),
    // 旧形式（問診ID）の記録は予約IDへ置き換えたので空にする
    countedQuestionnaireIds: '[]',
    lastVisit: latest(byReservation.values()),
  }
}
