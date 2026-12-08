/**
 * 経路をまたぐ重複予約の候補検知（Issue #121）。
 * 重複の自動取消や自動統合は行わず、スタッフが原本と照合して判断するための候補抽出だけを行う。
 */
import type { Reservation } from '@/types'
import { normalizeEmail, normalizeName, normalizePhoneNumber } from './customerMatching'
import { isCancelledReservationStatus } from './reservationStatus'

export type DuplicateMatchReason = 'phone' | 'email' | 'name' | 'course' | 'timeSlot'

/**
 * - likely_duplicate: 同日で連絡先（電話またはメール）と氏名が一致（別経路の二重予約の可能性が高い）
 * - shared_contact: 同日で連絡先のみ一致し氏名が異なる（家族・同行者など別グループの可能性あり）
 * - same_guest_same_day: 同日で氏名とコースまたは時間帯が一致（連絡先未一致・未入力など）
 */
export type DuplicateMatchKind = 'likely_duplicate' | 'shared_contact' | 'same_guest_same_day'

export interface DuplicateReservationCandidate {
  reservationId: string
  guestName: string
  guestCount: number
  channel: Reservation['channel']
  timeSlot: Reservation['timeSlot']
  time?: string
  courseName: string
  status: string
  crossChannel: boolean
  matchKind: DuplicateMatchKind
  reasons: DuplicateMatchReason[]
}

export type DuplicateDraftInput = Pick<
  Reservation,
  'diveDate' | 'guestName' | 'guestPhone' | 'timeSlot' | 'courseName' | 'channel'
> & Partial<Pick<Reservation, 'guestEmail' | 'courseId'>>

const MATCH_KIND_PRIORITY: Record<DuplicateMatchKind, number> = {
  likely_duplicate: 0,
  same_guest_same_day: 1,
  shared_contact: 2,
}

export const DUPLICATE_REASON_LABELS: Record<DuplicateMatchReason, string> = {
  phone: '電話番号一致',
  email: 'メール一致',
  name: '氏名一致',
  course: 'コース一致',
  timeSlot: '時間帯重複',
}

export const DUPLICATE_KIND_LABELS: Record<DuplicateMatchKind, string> = {
  likely_duplicate: '重複候補（原本照合要）',
  same_guest_same_day: '同日・同氏名（要確認）',
  shared_contact: '同じ連絡先（別グループの可能性あり）',
}

function sameNonEmpty(a: string, b: string): boolean {
  return a !== '' && a === b
}

function coursesMatch(
  a: Pick<Reservation, 'courseId' | 'courseName'>,
  b: Pick<Reservation, 'courseId' | 'courseName'>,
): boolean {
  if (a.courseId && b.courseId) return a.courseId === b.courseId
  return sameNonEmpty(normalizeName(a.courseName), normalizeName(b.courseName))
}

function timeSlotsOverlap(
  a: Reservation['timeSlot'],
  b: Reservation['timeSlot'],
): boolean {
  if (a === b) return true
  return a === 'unspecified' || b === 'unspecified' || a === 'full' || b === 'full'
}

function comparePair(
  a: DuplicateDraftInput,
  b: DuplicateDraftInput,
): { matchKind: DuplicateMatchKind; reasons: DuplicateMatchReason[]; crossChannel: boolean } | null {
  if (!a.diveDate || !b.diveDate || a.diveDate !== b.diveDate) return null

  const phoneMatch = sameNonEmpty(
    normalizePhoneNumber(a.guestPhone),
    normalizePhoneNumber(b.guestPhone),
  )
  const emailMatch = sameNonEmpty(
    normalizeEmail(a.guestEmail),
    normalizeEmail(b.guestEmail),
  )
  const nameMatch = sameNonEmpty(
    normalizeName(a.guestName),
    normalizeName(b.guestName),
  )
  const courseMatch = coursesMatch(a, b)
  const timeSlotMatch = timeSlotsOverlap(a.timeSlot, b.timeSlot)

  const reasons: DuplicateMatchReason[] = []
  if (phoneMatch) reasons.push('phone')
  if (emailMatch) reasons.push('email')
  if (nameMatch) reasons.push('name')
  if (courseMatch) reasons.push('course')
  if (timeSlotMatch) reasons.push('timeSlot')

  const hasContactMatch = phoneMatch || emailMatch
  let matchKind: DuplicateMatchKind | null = null
  if (hasContactMatch && nameMatch) {
    matchKind = 'likely_duplicate'
  } else if (hasContactMatch && !nameMatch) {
    matchKind = 'shared_contact'
  } else if (!hasContactMatch && nameMatch && (courseMatch || timeSlotMatch)) {
    matchKind = 'same_guest_same_day'
  }

  if (!matchKind) return null

  return {
    matchKind,
    reasons,
    crossChannel: a.channel !== b.channel,
  }
}

function sortCandidates(candidates: DuplicateReservationCandidate[]): DuplicateReservationCandidate[] {
  return [...candidates].sort(
    (a, b) =>
      MATCH_KIND_PRIORITY[a.matchKind] - MATCH_KIND_PRIORITY[b.matchKind] ||
      Number(b.crossChannel) - Number(a.crossChannel) ||
      a.reservationId.localeCompare(b.reservationId),
  )
}

function toCandidate(
  target: Reservation,
  match: { matchKind: DuplicateMatchKind; reasons: DuplicateMatchReason[]; crossChannel: boolean },
): DuplicateReservationCandidate {
  return {
    reservationId: target.id,
    guestName: target.guestName,
    guestCount: target.guestCount,
    channel: target.channel,
    timeSlot: target.timeSlot,
    time: target.time,
    courseName: target.courseName,
    status: target.status,
    crossChannel: match.crossChannel,
    matchKind: match.matchKind,
    reasons: match.reasons,
  }
}

/**
 * 有効（未キャンセル）な予約一覧から、予約IDごとの重複候補リストを作成する。
 * 元の配列・予約オブジェクト・問診参照は一切変更しない。
 */
export function findDuplicateReservationCandidates(
  reservations: Reservation[],
): Map<string, DuplicateReservationCandidate[]> {
  const active = reservations.filter(
    (reservation) => Boolean(reservation.diveDate) && !isCancelledReservationStatus(reservation.status),
  )
  const byDate = new Map<string, Reservation[]>()
  for (const reservation of active) {
    const list = byDate.get(reservation.diveDate) ?? []
    list.push(reservation)
    byDate.set(reservation.diveDate, list)
  }

  const rawMap = new Map<string, DuplicateReservationCandidate[]>()
  for (const group of byDate.values()) {
    if (group.length < 2) continue
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i]
        const b = group[j]
        const match = comparePair(a, b)
        if (!match) continue
        const listA = rawMap.get(a.id) ?? []
        listA.push(toCandidate(b, match))
        rawMap.set(a.id, listA)

        const listB = rawMap.get(b.id) ?? []
        listB.push(toCandidate(a, match))
        rawMap.set(b.id, listB)
      }
    }
  }

  const result = new Map<string, DuplicateReservationCandidate[]>()
  for (const [id, candidates] of rawMap.entries()) {
    result.set(id, sortCandidates(candidates))
  }
  return result
}

/**
 * 新規登録や日時・コース変更の保存前に、既存予約との重複候補を確認する。
 */
export function findDuplicateCandidatesForDraft(
  draft: DuplicateDraftInput,
  reservations: Reservation[],
  excludeReservationId?: string,
): DuplicateReservationCandidate[] {
  const matches: DuplicateReservationCandidate[] = []
  for (const reservation of reservations) {
    if (excludeReservationId && reservation.id === excludeReservationId) continue
    if (isCancelledReservationStatus(reservation.status)) continue
    const match = comparePair(draft, reservation)
    if (!match) continue
    matches.push(toCandidate(reservation, match))
  }
  return sortCandidates(matches)
}
