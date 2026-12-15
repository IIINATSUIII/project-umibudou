/**
 * 重複した顧客を1人に統合する業務ロジック（Issue #106）。
 * JSON / Google Sheets / PostgreSQL の全保存方式で共通のルールを使う。
 */
import type { Customer, QuestionnaireData, RosterEntry } from '@/types'
import { countedReservationIds, normalizeVisitDate } from './customerLedger'
import { mergePrivacyRequestLogs } from './privacyRequests'

/** 統合済み（無効化済み）の顧客かどうか */
export function isMergedCustomer(customer: Pick<Customer, 'mergedIntoCustomerId'>): boolean {
  return Boolean(customer.mergedIntoCustomerId)
}

/** 残す顧客と統合元のガイドメモを両方残す形で結合する */
export function mergeGuideNotes(
  targetNotes: string | undefined,
  sourceNotes: string | undefined,
  sourceId: string,
): string {
  const target = (targetNotes ?? '').trim()
  const source = (sourceNotes ?? '').trim()
  if (!source) return target
  if (!target) return source
  if (target.includes(source)) return target
  return `${target}\n\n--- 統合元 (${sourceId}) のガイドメモ ---\n${source}`
}

function isBlankValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    value === 'unanswered' ||
    value === 'undisclosed'
  )
}

const COMPLEMENT_FIELDS = [
  'lastNameKana',
  'firstNameKana',
  'birthDate',
  'gender',
  'phone',
  'email',
  'postalCode',
  'address',
  'emergencyName',
  'emergencyRelation',
  'emergencyPhone',
  'cCardType',
  'cCardOrg',
  'lastDiveDate',
  'lastDivePeriod',
  'healthNotes',
] as const

export type MergeRosterEntry = Pick<RosterEntry, 'reservationId' | 'diveDate' | 'visitCancelled'>

/**
 * 残す顧客（target）へ統合元（source）の履歴・メモ・空欄プロフィールを寄せた更新差分を組み立てる。
 * 来店回数・最終来店日は統合済みの加算記録と付け替え後の有効な名簿（受付）記録から再計算する。
 * 問診票の提出だけでは未受付のため来店に含めない（docs/12・docs/13）。
 */
export function buildMergedCustomerUpdate(
  target: Customer,
  source: Customer,
  targetRosterAfterMerge: MergeRosterEntry[] = [],
  allQuestionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[] = [],
): { delta: Partial<Customer>; mergedReservationIds: string[] } {
  const activeRosterEntries = targetRosterAfterMerge.filter((entry) => !entry.visitCancelled)
  const countedUnion = Array.from(
    new Set([
      ...countedReservationIds(target, allQuestionnaires),
      ...countedReservationIds(source, allQuestionnaires),
      ...activeRosterEntries.map((entry) => entry.reservationId).filter(Boolean),
    ]),
  )

  const visitCount =
    countedUnion.length > 0
      ? countedUnion.length
      : (Number(target.visitCount) || 0) + (Number(source.visitCount) || 0)

  const visitDates = [
    normalizeVisitDate(target.lastVisit),
    normalizeVisitDate(source.lastVisit),
    ...activeRosterEntries.map((entry) => normalizeVisitDate(entry.diveDate)),
  ].filter(Boolean)
  const lastVisit = visitDates.sort().pop() ?? ''

  const mergedPrivacyLogs = mergePrivacyRequestLogs(
    target.privacyRequestLogs,
    source.privacyRequestLogs,
  )
  const delta: Partial<Customer> = {
    visitCount,
    lastVisit,
    countedReservationIds: JSON.stringify(countedUnion),
    countedQuestionnaireIds: '[]',
    guideNotes: mergeGuideNotes(target.guideNotes, source.guideNotes, source.id),
    ...(mergedPrivacyLogs !== undefined ? { privacyRequestLogs: mergedPrivacyLogs } : {}),
  }

  for (const field of COMPLEMENT_FIELDS) {
    if (isBlankValue(target[field]) && !isBlankValue(source[field])) {
      Object.assign(delta, { [field]: source[field] })
    }
  }
  if (!target.hasCCard && source.hasCCard) {
    delta.hasCCard = true
  }
  if ((target.totalDives == null || target.totalDives === 0) && source.totalDives != null && source.totalDives > 0) {
    delta.totalDives = source.totalDives
  }

  return { delta, mergedReservationIds: countedUnion }
}

/** 統合元顧客を「統合済み」として無効化する更新差分（レコード自体は削除しない） */
export function buildMergedSourcePatch(
  targetCustomerId: string,
  mergedBy: string,
  mergedAt: string,
): Partial<Customer> {
  return {
    mergedIntoCustomerId: targetCustomerId,
    mergedAt,
    mergedBy,
    updatedAt: mergedAt,
  }
}
