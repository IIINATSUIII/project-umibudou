/**
 * 予約ごとの問診・受付の進み具合（Issue #96 / docs/13 の「今後の課題」）。
 * 予約一覧で「問診 N/人数」「受付 N/人数」を出すための集計。画面に依存しない純粋関数にする。
 */
import type { QuestionnaireData, Reservation, RosterEntry } from '@/types'
import { isActiveParticipantQuestionnaire } from './questionnaireCompletion'

type ProgressQuestionnaire = Pick<QuestionnaireData, 'id' | 'reservationId' | 'qrUsed' | 'submissionState' | 'participantStatus'>
type ProgressRosterEntry = Pick<RosterEntry, 'id' | 'reservationId' | 'questionnaireId'> &
  Partial<Pick<RosterEntry, 'visitCancelled'>>

export interface ReservationProgress {
  /** 予約人数（0以下や未入力のときは 0） */
  guestCount: number
  /** 送信済みの問診票の数（送信途中は数えない） */
  questionnaires: number
  /** 当日受付（名簿追加）が済んだ人数 */
  checkedIn: number
}

/**
 * 予約IDごとの進み具合を作る。
 * 受付は名簿（roster）が正。名簿を読む権限がなく roster が null のときは、問診票の「受付済み」（qrUsed）で数える。
 */
export function buildReservationProgress(
  reservations: Pick<Reservation, 'id' | 'guestCount'>[],
  questionnaires: ProgressQuestionnaire[],
  roster: ProgressRosterEntry[] | null,
): Map<string, ReservationProgress> {
  const submitted = new Map<string, Set<string>>()
  const usedQr = new Map<string, Set<string>>()
  for (const q of questionnaires) {
    if (!q.reservationId || q.submissionState === 'pending' || !isActiveParticipantQuestionnaire(q)) continue
    addTo(submitted, q.reservationId, q.id)
    if (q.qrUsed) addTo(usedQr, q.reservationId, q.id)
  }
  const checkedIn = new Map<string, Set<string>>()
  for (const entry of roster ?? []) {
    if (!entry.reservationId || entry.visitCancelled) continue
    // 同じ問診が二重に名簿へ入っていても1人として数える
    addTo(checkedIn, entry.reservationId, entry.questionnaireId || entry.id)
  }

  const result = new Map<string, ReservationProgress>()
  for (const r of reservations) {
    result.set(r.id, {
      guestCount: Math.max(0, Math.floor(Number(r.guestCount) || 0)),
      questionnaires: submitted.get(r.id)?.size ?? 0,
      checkedIn: (roster ? checkedIn : usedQr).get(r.id)?.size ?? 0,
    })
  }
  return result
}

function addTo(map: Map<string, Set<string>>, key: string, value: string) {
  const set = map.get(key) ?? new Set<string>()
  set.add(value)
  map.set(key, set)
}

/** 人数より多いか（二重送信や人数の入力違いの可能性があり、スタッフの確認が必要） */
export function isProgressOver(count: number, guestCount: number): boolean {
  return guestCount > 0 && count > guestCount
}

/** 人数に対して揃っているか（人数未入力なら1件以上で揃ったとみなす） */
export function isProgressComplete(count: number, guestCount: number): boolean {
  return guestCount > 0 ? count >= guestCount : count > 0
}
