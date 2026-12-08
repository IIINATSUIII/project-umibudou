/**
 * 旧版で加算した来店回数の見直し（Issue #147 / docs/13）。
 *
 * #96 から来店回数は「当日受付（名簿追加）が済んだ予約の数」。旧版は問診の送信時に加算していたため、
 * キャンセル・未受診の分や、どの予約か記録のない加算が台帳に残っていることがある。
 * 台帳の来店回数と名簿の受付数を比べ、差がある顧客を一覧にする。自動では直さず、スタッフが顧客ごとに判断する。
 *
 * 直し方は3つ：
 * - 名簿に合わせる：来店回数・加算済み予約・最終来店日を名簿の受付にそろえる
 * - 回数を入力：アプリ導入前の来店（紙の名簿など）を含めた正しい回数・最終来店日を入力する
 * - このままでよい：そのときの回数を確認済みとして記録し、どちらかの回数が変わるまで一覧に出さない
 */
import type { Customer, QuestionnaireData, RosterEntry } from '@/types'
import { countedReservationIds, normalizeVisitDate } from './customerLedger'
import { isMergedCustomer } from './customerMerge'

type ReviewRosterEntry = Pick<RosterEntry, 'customerId' | 'reservationId' | 'diveDate'> &
  Partial<Pick<RosterEntry, 'name' | 'course'>>

/** 名簿で数える受付1件（スタッフが「本当にこの人の来店か」を確かめるために出す） */
export interface RosterVisit {
  reservationId: string
  diveDate: string
  course: string
  /** 名簿に記録した氏名。台帳の氏名と違えば、旧版で別人の名簿が付いている可能性がある */
  name: string
}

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
  /** 名簿で数える受付（ダイブ日の新しい順） */
  rosterVisits: RosterVisit[]
  /** 「このままでよい」と確認済みで、そのときから回数が変わっていない */
  reviewed: boolean
  updatedAt: string
}

/** 「このままでよい」の記録 */
export interface VisitCountReviewMark {
  visitCount: number
  rosterVisitCount: number
  reviewedAt: string
  reviewedBy: string
}

/** 顧客ごとの名簿の受付（予約IDごとに1件） */
function rosterVisitsByCustomer(roster: ReviewRosterEntry[]): Map<string, Map<string, RosterVisit>> {
  const visits = new Map<string, Map<string, RosterVisit>>()
  for (const entry of roster) {
    if (!entry.customerId || !entry.reservationId) continue
    const byReservation = visits.get(entry.customerId) ?? new Map<string, RosterVisit>()
    const date = normalizeVisitDate(entry.diveDate)
    const previous = byReservation.get(entry.reservationId)
    if (!previous || date > previous.diveDate) {
      byReservation.set(entry.reservationId, {
        reservationId: entry.reservationId,
        diveDate: date,
        course: (entry.course ?? '').trim(),
        name: (entry.name ?? '').trim(),
      })
    }
    visits.set(entry.customerId, byReservation)
  }
  return visits
}

function latest(dates: Iterable<string>): string {
  return Array.from(dates).filter(Boolean).sort().pop() ?? ''
}

function visitCountOf(customer: Pick<Customer, 'visitCount'>): number {
  return Math.max(0, Math.floor(Number(customer.visitCount) || 0))
}

export function parseVisitCountReviewMark(value?: string): VisitCountReviewMark | null {
  try {
    const mark: unknown = JSON.parse(value || '')
    if (!mark || typeof mark !== 'object') return null
    const { visitCount, rosterVisitCount, reviewedAt, reviewedBy } = mark as Record<string, unknown>
    if (typeof visitCount !== 'number' || typeof rosterVisitCount !== 'number') return null
    return {
      visitCount,
      rosterVisitCount,
      reviewedAt: typeof reviewedAt === 'string' ? reviewedAt : '',
      reviewedBy: typeof reviewedBy === 'string' ? reviewedBy : '',
    }
  } catch {
    return null
  }
}

/** 台帳の来店回数と名簿の受付数がずれている顧客の一覧（確認済みを含む。差が大きい順） */
export function buildVisitCountReview(
  customers: Customer[],
  roster: ReviewRosterEntry[],
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[] = [],
): VisitCountReviewRow[] {
  const visits = rosterVisitsByCustomer(roster)
  const rows: VisitCountReviewRow[] = []
  for (const customer of customers) {
    if (isMergedCustomer(customer)) continue
    const byReservation = visits.get(customer.id) ?? new Map<string, RosterVisit>()
    const visitCount = visitCountOf(customer)
    const rosterVisitCount = byReservation.size
    if (visitCount === rosterVisitCount) continue
    const counted = countedReservationIds(customer, questionnaires)
    const mark = parseVisitCountReviewMark(customer.visitCountReview)
    const rosterVisits = Array.from(byReservation.values())
      .sort((a, b) => b.diveDate.localeCompare(a.diveDate) || a.reservationId.localeCompare(b.reservationId))
    rows.push({
      customerId: customer.id,
      name: `${customer.lastName ?? ''} ${customer.firstName ?? ''}`.trim(),
      nameKana: `${customer.lastNameKana ?? ''} ${customer.firstNameKana ?? ''}`.trim(),
      visitCount,
      rosterVisitCount,
      countedWithoutRoster: counted.filter((id) => !byReservation.has(id)).length,
      lastVisit: normalizeVisitDate(customer.lastVisit),
      rosterLastVisit: latest(rosterVisits.map((visit) => visit.diveDate)),
      rosterVisits,
      reviewed: Boolean(mark && mark.visitCount === visitCount && mark.rosterVisitCount === rosterVisitCount),
      updatedAt: customer.updatedAt ?? '',
    })
  }
  return rows.sort((a, b) =>
    Math.abs(b.visitCount - b.rosterVisitCount) - Math.abs(a.visitCount - a.rosterVisitCount) ||
    a.customerId.localeCompare(b.customerId))
}

/** 顧客の名簿の受付数と最後のダイブ日 */
export function rosterSummaryOf(
  customer: Pick<Customer, 'id'>,
  roster: ReviewRosterEntry[],
): { rosterVisitCount: number; rosterLastVisit: string } {
  const visits = Array.from(rosterVisitsByCustomer(roster).get(customer.id)?.values() ?? [])
  return { rosterVisitCount: visits.length, rosterLastVisit: latest(visits.map((visit) => visit.diveDate)) }
}

/**
 * 「名簿に合わせる」ときの台帳の更新差分。
 * 来店回数・加算済み予約ID・最終来店日を、名簿で受付済みの予約にそろえる。
 */
export function rosterAlignedVisitUpdate(
  customer: Pick<Customer, 'id'>,
  roster: ReviewRosterEntry[],
): Pick<Customer, 'visitCount' | 'countedReservationIds' | 'countedQuestionnaireIds' | 'lastVisit' | 'visitCountReview'> {
  const byReservation = rosterVisitsByCustomer(roster).get(customer.id) ?? new Map<string, RosterVisit>()
  return {
    visitCount: byReservation.size,
    countedReservationIds: JSON.stringify(Array.from(byReservation.keys()).sort()),
    // 旧形式（問診ID）の記録は予約IDへ置き換えたので空にする
    countedQuestionnaireIds: '[]',
    lastVisit: latest(Array.from(byReservation.values()).map((visit) => visit.diveDate)),
    visitCountReview: '',
  }
}

export type ManualVisitInput = { visitCount: unknown; lastVisit: unknown }
export type ManualVisitErrors = Partial<Record<'visitCount' | 'lastVisit', string>>

/** 上限。数え間違い（桁の打ち間違い）を防ぐ */
export const MAX_VISIT_COUNT = 9999

/**
 * 「回数を入力」の検証。
 * 名簿で受付済みの来店は確かな記録なので、それより少ない回数や、名簿の最後のダイブ日より前の最終来店日にはできない。
 * 最終来店日は空欄か実在する日付で、今日（日本時間）より後にはできない。
 */
export function validateManualVisit(
  input: ManualVisitInput,
  roster: { rosterVisitCount: number; rosterLastVisit: string },
  now: Date = new Date(),
): { ok: true; visitCount: number; lastVisit: string } | { ok: false; errors: ManualVisitErrors } {
  const errors: ManualVisitErrors = {}
  const rawCount = typeof input.visitCount === 'string' ? input.visitCount.trim() : input.visitCount
  const visitCount = typeof rawCount === 'number' ? rawCount : rawCount === '' ? Number.NaN : Number(rawCount)
  if (!Number.isInteger(visitCount) || visitCount < 0 || visitCount > MAX_VISIT_COUNT) {
    errors.visitCount = `0〜${MAX_VISIT_COUNT}の整数で入力してください。`
  } else if (visitCount < roster.rosterVisitCount) {
    errors.visitCount = `名簿で受付済みの来店が${roster.rosterVisitCount}回あるため、それより少なくはできません。`
  }
  const rawDate = typeof input.lastVisit === 'string' ? input.lastVisit.trim() : ''
  const lastVisit = rawDate ? normalizeVisitDate(rawDate) : ''
  const today = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
  if ((input.lastVisit !== undefined && input.lastVisit !== null && typeof input.lastVisit !== 'string') ||
    (rawDate && !lastVisit)) {
    errors.lastVisit = '日付を正しく入力してください（例：2026-05-01）。'
  } else if (lastVisit > today) {
    errors.lastVisit = '今日より後の日付にはできません。'
  } else if (roster.rosterLastVisit && lastVisit < roster.rosterLastVisit) {
    errors.lastVisit = `名簿の最後のダイブ日（${roster.rosterLastVisit}）より前にはできません。`
  }
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, visitCount, lastVisit }
}

/** 「このままでよい」「回数を入力」の後に残す確認済みの記録 */
export function visitCountReviewMark(
  visitCount: number,
  rosterVisitCount: number,
  reviewedBy: string,
  reviewedAt: string,
): string {
  return JSON.stringify({ visitCount, rosterVisitCount, reviewedAt, reviewedBy } satisfies VisitCountReviewMark)
}
