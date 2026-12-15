/**
 * 当日の健康確認待ち参加者の追跡ロジック（Issue #159）。
 * 名簿追加（受付）と健康確認を独立して扱い、受付済みでも健康確認が残っている参加者を拾い上げる。
 * 診断内容や回答本文などの健康情報は返却オブジェクトに含めない。
 */
import type { QuestionnaireData, Reservation, RosterEntry } from '@/types'
import { isActiveParticipantQuestionnaire } from './questionnaireCompletion'
import { isQuestionnaireReservationAllowed } from './reservationStatus'

export type PendingHealthCheckStatus = '未確認' | '要対応'

export interface PendingHealthCheckItem {
  questionnaireId: string
  reservationId: string
  guestName: string
  courseName: string
  staffCheckStatus: PendingHealthCheckStatus
  /** 名簿（または名簿未取得時は qrUsed）で当日受付済みか */
  checkedIn: boolean
  submittedAt: string
}

export interface ReservationPendingHealthSummary {
  total: number
  checkedInPending: number
  notCheckedInPending: number
  items: PendingHealthCheckItem[]
}

/** 提出済みかつ現役参加枠の問診のうち、スタッフの健康確認が「確認済」以外（空欄含む）かを判定する。 */
export function isHealthCheckPending(
  questionnaire: Pick<QuestionnaireData, 'submissionState' | 'participantStatus' | 'staffCheckStatus'>,
): boolean {
  if (questionnaire.submissionState === 'pending') return false
  if (!isActiveParticipantQuestionnaire(questionnaire)) return false
  return questionnaire.staffCheckStatus !== '確認済'
}

/**
 * 指定日（通常は当日・Asia/Tokyo）の予約に紐づく健康確認待ちの参加者一覧を作る。
 * roster が null（名簿閲覧権限なし・未取得）の場合は qrUsed を受付済みの代替として扱う。
 */
export function buildPendingHealthChecks(params: {
  reservations: Pick<Reservation, 'id' | 'diveDate' | 'courseName' | 'status'>[]
  questionnaires: Pick<
    QuestionnaireData,
    | 'id'
    | 'reservationId'
    | 'lastName'
    | 'firstName'
    | 'submittedAt'
    | 'submissionState'
    | 'participantStatus'
    | 'staffCheckStatus'
    | 'qrUsed'
  >[]
  roster: (Pick<RosterEntry, 'questionnaireId'> & Partial<Pick<RosterEntry, 'visitCancelled'>>)[] | null
  targetDate: string
}): PendingHealthCheckItem[] {
  const { reservations, questionnaires, roster, targetDate } = params
  const reservationById = new Map<string, Pick<Reservation, 'id' | 'diveDate' | 'courseName' | 'status'>>()
  for (const reservation of reservations) {
    if (reservation.diveDate !== targetDate) continue
    if (!isQuestionnaireReservationAllowed(reservation.status)) continue
    reservationById.set(reservation.id, reservation)
  }

  const rosterQuestionnaireIds = roster
    ? new Set(
        roster
          .filter((entry) => !entry.visitCancelled)
          .map((entry) => entry.questionnaireId)
          .filter(Boolean),
      )
    : null

  const items: PendingHealthCheckItem[] = []
  for (const q of questionnaires) {
    const reservation = reservationById.get(q.reservationId)
    if (!reservation) continue
    if (!isHealthCheckPending(q)) continue

    const checkedIn = rosterQuestionnaireIds
      ? rosterQuestionnaireIds.has(q.id)
      : Boolean(q.qrUsed)
    const status: PendingHealthCheckStatus = q.staffCheckStatus === '要対応' ? '要対応' : '未確認'

    items.push({
      questionnaireId: q.id,
      reservationId: q.reservationId,
      guestName: `${q.lastName} ${q.firstName}`.trim(),
      courseName: reservation.courseName,
      staffCheckStatus: status,
      checkedIn,
      submittedAt: q.submittedAt,
    })
  }

  // 受付済みの確認待ちを最優先で上に表示し、続いて「要対応」→「未確認」の順にする
  return items.sort(
    (a, b) =>
      Number(b.checkedIn) - Number(a.checkedIn) ||
      Number(b.staffCheckStatus === '要対応') - Number(a.staffCheckStatus === '要対応') ||
      (a.submittedAt ?? '').localeCompare(b.submittedAt ?? '') ||
      a.questionnaireId.localeCompare(b.questionnaireId),
  )
}

/** 予約IDごとの健康確認待ち集計を作る。 */
export function groupPendingHealthChecksByReservation(
  items: PendingHealthCheckItem[],
): Map<string, ReservationPendingHealthSummary> {
  const map = new Map<string, ReservationPendingHealthSummary>()
  for (const item of items) {
    const current = map.get(item.reservationId) ?? {
      total: 0,
      checkedInPending: 0,
      notCheckedInPending: 0,
      items: [],
    }
    current.total += 1
    if (item.checkedIn) current.checkedInPending += 1
    else current.notCheckedInPending += 1
    current.items.push(item)
    map.set(item.reservationId, current)
  }
  return map
}
