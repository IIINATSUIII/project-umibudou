/**
 * 問診票管理画面（/questionnaires）の一覧データ作成・絞り込み・並び替え（Issue #126）。
 * 画面とAPIの両方から使うため、副作用のない関数だけを置く。
 */

import type { QuestionnaireData, QuestionnaireListItem, Reservation } from '@/types'
import { getHealthAlerts } from './questionnaireHealth'
import { matchesQuestionnaire } from './questionnaireUtils'
import { calculateAgeAtDive, isGuardianConsentConfirmed } from './questionnaireValidation'
import { isActiveParticipantQuestionnaire } from './questionnaireCompletion'

/** 未完了票もスタッフが再提出を案内できるよう、状態を明示して管理画面に出す。 */
export function toQuestionnaireListItems(
  questionnaires: QuestionnaireData[],
  reservations: Reservation[],
  { includePending = false } = {},
): QuestionnaireListItem[] {
  const reservationById = new Map(reservations.map((reservation) => [reservation.id, reservation]))
  return questionnaires.filter((q) => includePending || q.submissionState !== 'pending')
    .map((questionnaire): QuestionnaireListItem => {
      const reservation = reservationById.get(questionnaire.reservationId)
      const diveDate = reservation?.diveDate ?? ''
      const ageAtDive = calculateAgeAtDive(questionnaire.birthDate, diveDate)
      const pending = questionnaire.submissionState === 'pending'
      return {
        id: questionnaire.id,
        reservationId: questionnaire.reservationId,
        submittedAt: questionnaire.submittedAt,
        lastName: questionnaire.lastName,
        firstName: questionnaire.firstName,
        lastNameKana: questionnaire.lastNameKana,
        firstNameKana: questionnaire.firstNameKana,
        phone: questionnaire.phone,
        customerId: questionnaire.customerId,
        staffReviewStatus: questionnaire.staffReviewStatus,
        staffCheckStatus: questionnaire.staffCheckStatus,
        doctorClearance: questionnaire.doctorClearance,
        guardianConsentStatus: questionnaire.guardianConsentStatus,
        qrUsed: !pending && questionnaire.qrUsed,
        ...(pending && {
          pendingSubmission: questionnaire.participantStatus === 'replaced' && questionnaire.replacementToken
            ? 'recoveryIssued'
            : isActiveParticipantQuestionnaire(questionnaire) ? 'needsRecovery' : 'inactive',
        }),
        healthAlertCount: pending ? 0 : getHealthAlerts(questionnaire).length,
        diveDate,
        courseName: reservation?.courseName ?? '',
        reservationStatus: reservation?.status ?? '',
        cancellationRequestPending: reservation?.cancellationRequestStatus === 'pending',
        isMinor: ageAtDive !== null && ageAtDive < 18,
        ageAtDive,
      }
    })
}

// ─── 本人確認・健康確認の状態 ─────────────────────────────────

/** 本人確認（顧客台帳への紐付け）の状態 */
export type IdentityStatus = 'needsReview' | 'linked' | 'unlinked'

export const IDENTITY_STATUS_LABELS: Record<IdentityStatus, string> = {
  needsReview: '本人確認：要対応',
  linked: '台帳反映済',
  unlinked: '台帳未紐付け',
}

export function identityStatus(item: Pick<QuestionnaireListItem, 'staffReviewStatus' | 'customerId'>): IdentityStatus {
  if (item.staffReviewStatus === '要対応') return 'needsReview'
  return item.customerId ? 'linked' : 'unlinked'
}

/** スタッフの健康確認の状態。未保存の問診は「未確認」として扱う。 */
export function healthCheckStatus(item: Pick<QuestionnaireListItem, 'staffCheckStatus'>): '未確認' | '要対応' | '確認済' {
  return item.staffCheckStatus || '未確認'
}

/**
 * スタッフの対応が必要な問診か。
 * 本人確認が要対応／健康確認が要対応／要注意項目があるのに健康確認が未確認、のいずれか。
 */
export function needsAttention(item: QuestionnaireListItem): boolean {
  if (item.pendingSubmission) return item.pendingSubmission === 'needsRecovery'
  const health = healthCheckStatus(item)
  const needsGuardianConsent = Boolean(item.isMinor) && !isGuardianConsentConfirmed(item.guardianConsentStatus)
  return identityStatus(item) === 'needsReview' ||
    health === '要対応' ||
    (item.healthAlertCount > 0 && health === '未確認') ||
    needsGuardianConsent
}

// ─── 絞り込み ─────────────────────────────────────────────────

export const QUESTIONNAIRE_PERIODS = ['today', 'upcoming', 'past', 'all'] as const
export type QuestionnairePeriod = (typeof QUESTIONNAIRE_PERIODS)[number]
export const QUESTIONNAIRE_PERIOD_LABELS: Record<QuestionnairePeriod, string> = {
  today: '今日',
  upcoming: '今日以降',
  past: '過去',
  all: 'すべて',
}

export const IDENTITY_FILTERS = ['all', 'needsReview', 'linked', 'unlinked'] as const
export type IdentityFilter = (typeof IDENTITY_FILTERS)[number]

export const HEALTH_CHECK_FILTERS = ['all', '未確認', '要対応', '確認済'] as const
export type HealthCheckFilter = (typeof HEALTH_CHECK_FILTERS)[number]

export const CHECKIN_FILTERS = ['all', 'checkedIn', 'notCheckedIn'] as const
export type CheckinFilter = (typeof CHECKIN_FILTERS)[number]

export interface QuestionnaireListFilter {
  period: QuestionnairePeriod
  query: string
  identity: IdentityFilter
  healthCheck: HealthCheckFilter
  checkin: CheckinFilter
  /** スタッフの対応が必要な問診だけ（needsAttention） */
  attentionOnly: boolean
  /** 要注意項目がある問診だけ */
  alertsOnly: boolean
}

export const DEFAULT_QUESTIONNAIRE_LIST_FILTER: QuestionnaireListFilter = {
  period: 'upcoming',
  query: '',
  identity: 'all',
  healthCheck: 'all',
  checkin: 'all',
  attentionOnly: false,
  alertsOnly: false,
}

/** ダイブ日（YYYY-MM-DD）が期間に入るか。ダイブ日が分からない問診は「すべて」だけに出す。 */
export function matchesPeriod(diveDate: string, period: QuestionnairePeriod, today: string): boolean {
  if (period === 'all') return true
  if (!diveDate) return false
  if (period === 'today') return diveDate === today
  if (period === 'upcoming') return diveDate >= today
  return diveDate < today
}

/** today は Asia/Tokyo の YYYY-MM-DD を渡す */
export function filterQuestionnaireList(
  items: QuestionnaireListItem[],
  filter: QuestionnaireListFilter,
  today: string,
): QuestionnaireListItem[] {
  const query = filter.query.trim()
  return items.filter((item) =>
    matchesPeriod(item.diveDate, filter.period, today) &&
    (!query || matchesQuestionnaire(item, query)) &&
    (filter.identity === 'all' || identityStatus(item) === filter.identity) &&
    (filter.healthCheck === 'all' || healthCheckStatus(item) === filter.healthCheck) &&
    (filter.checkin === 'all' || (filter.checkin === 'checkedIn') === Boolean(item.qrUsed)) &&
    (!filter.attentionOnly || needsAttention(item)) &&
    (!filter.alertsOnly || item.healthAlertCount > 0),
  )
}

/**
 * 今日・今日以降はダイブ日の近い順、過去・すべては新しい順。
 * 同じダイブ日の中では対応が必要な問診を先に、その中は提出の新しい順。
 */
export function sortQuestionnaireList(
  items: QuestionnaireListItem[],
  period: QuestionnairePeriod,
): QuestionnaireListItem[] {
  const ascending = period === 'today' || period === 'upcoming'
  return [...items].sort((a, b) => {
    if (a.diveDate !== b.diveDate) {
      // ダイブ日が分からない問診はどちらの並びでも最後に置く
      if (!a.diveDate) return 1
      if (!b.diveDate) return -1
      return ascending ? a.diveDate.localeCompare(b.diveDate) : b.diveDate.localeCompare(a.diveDate)
    }
    const attention = Number(needsAttention(b)) - Number(needsAttention(a))
    if (attention !== 0) return attention
    return b.submittedAt.localeCompare(a.submittedAt)
  })
}

/** Asia/Tokyo の今日（YYYY-MM-DD） */
export function todayInTokyo(now: Date = new Date()): string {
  return now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
}
