import { describe, expect, it } from 'vitest'
import { buildReservationProgress, isProgressComplete, isProgressOver } from '../reservationProgress'

const reservations = [
  { id: 'R-1', guestCount: 3 },
  { id: 'R-2', guestCount: 2 },
]

describe('buildReservationProgress', () => {
  it('送信済みの問診だけを予約ごとに数える（送信途中は数えない）', () => {
    const progress = buildReservationProgress(reservations, [
      { id: 'Q-1', reservationId: 'R-1' },
      { id: 'Q-2', reservationId: 'R-1', submissionState: 'complete' },
      { id: 'Q-3', reservationId: 'R-1', submissionState: 'pending' },
      { id: 'Q-4', reservationId: 'R-2' },
    ], [])
    expect(progress.get('R-1')).toEqual({ guestCount: 3, questionnaires: 2, checkedIn: 0 })
    expect(progress.get('R-2')).toEqual({ guestCount: 2, questionnaires: 1, checkedIn: 0 })
  })

  it('受付は名簿で数え、同じ問診が二重に入っていても1人にする', () => {
    const progress = buildReservationProgress(reservations, [
      { id: 'Q-1', reservationId: 'R-1', qrUsed: true },
      { id: 'Q-2', reservationId: 'R-1', qrUsed: true },
    ], [
      { id: 'L-1', reservationId: 'R-1', questionnaireId: 'Q-1' },
      { id: 'L-2', reservationId: 'R-1', questionnaireId: 'Q-1' },
    ])
    // 名簿にあるのは Q-1 だけ。QRを読んだだけ（名簿未追加）の Q-2 は受付に数えない
    expect(progress.get('R-1')?.checkedIn).toBe(1)
  })

  it('名簿を読めない（null）ときは問診の受付済み（qrUsed）で数える', () => {
    const progress = buildReservationProgress(reservations, [
      { id: 'Q-1', reservationId: 'R-1', qrUsed: true },
      { id: 'Q-2', reservationId: 'R-1', qrUsed: false },
    ], null)
    expect(progress.get('R-1')?.checkedIn).toBe(1)
  })

  it('人数が未入力や不正な値なら 0 にする', () => {
    const progress = buildReservationProgress([{ id: 'R-9', guestCount: Number.NaN }], [], [])
    expect(progress.get('R-9')?.guestCount).toBe(0)
  })
})

describe('isProgressComplete', () => {
  it.each([
    [2, 3, false],
    [3, 3, true],
    [4, 3, true],
    [0, 0, false],
    [1, 0, true],
  ])('%i / %i 人 → %s', (count, guestCount, expected) => {
    expect(isProgressComplete(count, guestCount)).toBe(expected)
  })
})

describe('isProgressOver', () => {
  it.each([
    [3, 2, true],
    [2, 2, false],
    [1, 0, false],
  ])('%i / %i 人 → %s', (count, guestCount, expected) => {
    expect(isProgressOver(count, guestCount)).toBe(expected)
  })
})
