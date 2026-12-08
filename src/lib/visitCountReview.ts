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
import { createHash } from 'node:crypto'
import type { Customer, QuestionnaireData, RosterEntry } from '@/types'
import { countedReservationIds, normalizeVisitDate } from './customerLedger'
import { isMergedCustomer } from './customerMerge'
import { hasConfirmedCustomer } from './visitCount'

type ReviewRosterEntry = Pick<RosterEntry, 'customerId' | 'reservationId' | 'diveDate'> &
  Partial<Pick<RosterEntry, 'name' | 'course' | 'questionnaireId' | 'visitCancelled'>>

type ReviewQuestionnaire = Pick<QuestionnaireData,
  'id' | 'reservationId' | 'customerId' | 'staffReviewStatus' | 'staffReviewNotes'>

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
  rosterIdentityConflict: boolean
  confirmedRosterVisitCount: number
  confirmedRosterLastVisit: string
  rosterVersion: string
  updatedAt: string
}

/** 「このままでよい」の記録 */
export interface VisitCountReviewMark {
  visitCount: number
  rosterVisitCount: number
  reviewedAt: string
  reviewedBy: string
}

/** 名簿の帰属に疑いがあれば、紐付け元と本来の反映先の両方で補正を止める。 */
function indexRoster(roster: ReviewRosterEntry[], questionnaires: ReviewQuestionnaire[]) {
  const questionnairesById = new Map(questionnaires.map((questionnaire) => [questionnaire.id, questionnaire]))
  const visits = new Map<string, Map<string, RosterVisit>>()
  const confirmedVisits = new Map<string, Map<string, RosterVisit>>()
  const conflicts = new Set<string>()
  const missingQuestionnaireIds = new Set<string>()
  for (const entry of roster) {
    if (entry.visitCancelled) continue
    const questionnaire = questionnairesById.get(entry.questionnaireId ?? '')
    const identityMatches = questionnaire && hasConfirmedCustomer(questionnaire) &&
      entry.customerId === questionnaire.customerId && entry.reservationId === questionnaire.reservationId
    if (!identityMatches) {
      if (entry.customerId) conflicts.add(entry.customerId)
      if (questionnaire?.customerId) conflicts.add(questionnaire.customerId)
    }
    if (!questionnaire && entry.questionnaireId) missingQuestionnaireIds.add(entry.questionnaireId)
    if (!entry.customerId || !entry.reservationId) continue

    const visit = {
      reservationId: entry.reservationId,
      diveDate: normalizeVisitDate(entry.diveDate),
      course: (entry.course ?? '').trim(),
      name: (entry.name ?? '').trim(),
    }
    addRosterVisit(visits, entry.customerId, visit)
    if (identityMatches) addRosterVisit(confirmedVisits, entry.customerId, visit)
  }
  return { visits, confirmedVisits, conflicts, missingQuestionnaireIds }
}

function addRosterVisit(visits: Map<string, Map<string, RosterVisit>>, customerId: string, visit: RosterVisit) {
  const byReservation = visits.get(customerId) ?? new Map<string, RosterVisit>()
  const previous = byReservation.get(visit.reservationId)
  if (!previous || visit.diveDate > previous.diveDate ||
    (visit.diveDate === previous.diveDate && JSON.stringify(visit) > JSON.stringify(previous))) {
    byReservation.set(visit.reservationId, visit)
  }
  visits.set(customerId, byReservation)
}

type ReviewCustomer = Pick<Customer, 'id' | 'countedQuestionnaireIds'>

function hasRosterIdentityConflict(customer: ReviewCustomer, roster: ReturnType<typeof indexRoster>) {
  return roster.conflicts.has(customer.id) ||
    (roster.missingQuestionnaireIds.size > 0 &&
      countedReservationIds({ countedQuestionnaireIds: customer.countedQuestionnaireIds })
        .some((id) => roster.missingQuestionnaireIds.has(id)))
}

function sortedRosterVisits(customerId: string, visits: Map<string, Map<string, RosterVisit>>) {
  return Array.from(visits.get(customerId)?.values() ?? [])
    .sort((a, b) => b.diveDate.localeCompare(a.diveDate) || a.reservationId.localeCompare(b.reservationId))
}

function summarizeRoster(customer: ReviewCustomer, roster: ReturnType<typeof indexRoster>) {
  const rosterVisits = sortedRosterVisits(customer.id, roster.visits)
  const rosterIdentityConflict = hasRosterIdentityConflict(customer, roster)
  const confirmedVisits = rosterIdentityConflict ? sortedRosterVisits(customer.id, roster.confirmedVisits) : rosterVisits
  const rosterVersion = createHash('sha256')
    .update(JSON.stringify([rosterIdentityConflict, rosterVisits, confirmedVisits]))
    .digest('hex')
  return {
    rosterVisitCount: rosterVisits.length,
    rosterLastVisit: latest(rosterVisits.map((visit) => visit.diveDate)),
    rosterVisits,
    rosterIdentityConflict,
    confirmedRosterVisitCount: confirmedVisits.length,
    confirmedRosterLastVisit: latest(confirmedVisits.map((visit) => visit.diveDate)),
    rosterVersion,
  }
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
  questionnaires: ReviewQuestionnaire[],
): VisitCountReviewRow[] {
  const index = indexRoster(roster, questionnaires)
  const rows: VisitCountReviewRow[] = []
  for (const customer of customers) {
    if (isMergedCustomer(customer)) continue
    const byReservation = index.visits.get(customer.id)
    const visitCount = visitCountOf(customer)
    const rosterVisitCount = byReservation?.size ?? 0
    if (visitCount === rosterVisitCount && !hasRosterIdentityConflict(customer, index)) continue
    const summary = summarizeRoster(customer, index)
    const counted = countedReservationIds(customer, questionnaires)
    const mark = parseVisitCountReviewMark(customer.visitCountReview)
    rows.push({
      customerId: customer.id,
      name: `${customer.lastName ?? ''} ${customer.firstName ?? ''}`.trim(),
      nameKana: `${customer.lastNameKana ?? ''} ${customer.firstNameKana ?? ''}`.trim(),
      visitCount,
      ...summary,
      countedWithoutRoster: counted.filter((id) => !byReservation?.has(id)).length,
      lastVisit: normalizeVisitDate(customer.lastVisit),
      reviewed: !summary.rosterIdentityConflict &&
        Boolean(mark && mark.visitCount === visitCount && mark.rosterVisitCount === rosterVisitCount),
      updatedAt: customer.updatedAt ?? '',
    })
  }
  return rows.sort((a, b) =>
    Math.abs(b.visitCount - b.rosterVisitCount) - Math.abs(a.visitCount - a.rosterVisitCount) ||
    a.customerId.localeCompare(b.customerId))
}

export function rosterSummaryOf(
  customer: ReviewCustomer,
  roster: ReviewRosterEntry[],
  questionnaires: ReviewQuestionnaire[],
) {
  return summarizeRoster(customer, indexRoster(roster, questionnaires))
}

/** 台帳の加算済み予約・来店回数・最終来店日を、照合済みの集計結果にそろえる。 */
export function rosterAlignedVisitUpdate(
  summary: ReturnType<typeof rosterSummaryOf>,
): Pick<Customer, 'visitCount' | 'countedReservationIds' | 'countedQuestionnaireIds' | 'lastVisit' | 'visitCountReview'> {
  return {
    visitCount: summary.rosterVisitCount,
    countedReservationIds: JSON.stringify(summary.rosterVisits.map((visit) => visit.reservationId).sort()),
    countedQuestionnaireIds: '[]',
    lastVisit: summary.rosterLastVisit,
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
