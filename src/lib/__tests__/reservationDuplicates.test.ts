import { describe, expect, it } from 'vitest'
import type { Reservation } from '@/types'
import {
  findDuplicateCandidatesForDraft,
  findDuplicateReservationCandidates,
} from '../reservationDuplicates'

function makeReservation(overrides: Partial<Reservation>): Reservation {
  return {
    id: 'R-20261210-001',
    diveDate: '2026-12-10',
    timeSlot: 'morning',
    courseId: 'CRS-001',
    courseName: '体験ダイビング',
    guestName: '山田 太郎',
    guestPhone: '090-1234-5678',
    guestEmail: 'taro@example.com',
    guestCount: 2,
    channel: 'phone',
    status: 'STS-02',
    ...overrides,
  }
}

describe('findDuplicateReservationCandidates (#121)', () => {
  it('別経路（電話とOTA）の同一申込みを likely_duplicate かつ crossChannel: true で候補表示する', () => {
    const phoneRes = makeReservation({
      id: 'R-phone',
      channel: 'phone',
      questionnaireId: 'Q-001',
    })
    const otaRes = makeReservation({
      id: 'R-ota',
      channel: 'ota',
      guestName: '山田太郎',
      guestPhone: '09012345678',
      guestEmail: '',
      questionnaireId: 'Q-002',
    })

    const map = findDuplicateReservationCandidates([phoneRes, otaRes])

    expect(map.get('R-phone')).toHaveLength(1)
    expect(map.get('R-phone')?.[0]).toMatchObject({
      reservationId: 'R-ota',
      channel: 'ota',
      crossChannel: true,
      matchKind: 'likely_duplicate',
    })
    expect(map.get('R-phone')?.[0].reasons).toEqual(
      expect.arrayContaining(['phone', 'name', 'course', 'timeSlot']),
    )
    // 元の予約オブジェクトや問診参照は一切書き換えない
    expect(phoneRes.questionnaireId).toBe('Q-001')
    expect(otaRes.questionnaireId).toBe('Q-002')
  })

  it('同じ連絡先を使う別グループ（氏名違い）を shared_contact として区別する', () => {
    const groupA = makeReservation({
      id: 'R-group-a',
      guestName: '山田 太郎',
      guestPhone: '090-1234-5678',
      channel: 'hp',
    })
    const groupB = makeReservation({
      id: 'R-group-b',
      guestName: '山田 花子',
      guestPhone: '090-1234-5678',
      channel: 'ota',
    })

    const map = findDuplicateReservationCandidates([groupA, groupB])
    expect(map.get('R-group-a')?.[0]).toMatchObject({
      reservationId: 'R-group-b',
      matchKind: 'shared_contact',
      crossChannel: true,
    })
    expect(map.get('R-group-a')?.[0].reasons).toContain('phone')
    expect(map.get('R-group-a')?.[0].reasons).not.toContain('name')
  })

  it('別日程の予約やキャンセル済み予約は重複候補に含めない', () => {
    const base = makeReservation({ id: 'R-base', diveDate: '2026-12-10' })
    const otherDate = makeReservation({ id: 'R-other-date', diveDate: '2026-12-11' })
    const cancelled = makeReservation({ id: 'R-cancelled', status: 'STS-04' })

    const map = findDuplicateReservationCandidates([base, otherDate, cancelled])
    expect(map.size).toBe(0)
  })

  it('連絡先が違っても同日・同氏名・同コース/時間帯なら same_guest_same_day として候補に出す', () => {
    const res1 = makeReservation({
      id: 'R-1',
      guestPhone: '090-1111-2222',
      guestEmail: 'a@example.com',
      channel: 'hp',
    })
    const res2 = makeReservation({
      id: 'R-2',
      guestPhone: '080-9999-8888',
      guestEmail: 'b@example.com',
      channel: 'google_form',
    })

    const map = findDuplicateReservationCandidates([res1, res2])
    expect(map.get('R-1')?.[0]).toMatchObject({
      reservationId: 'R-2',
      matchKind: 'same_guest_same_day',
      crossChannel: true,
    })
  })

  it('候補は likely_duplicate を優先し、さらに別経路を上位に並べる', () => {
    const target = makeReservation({ id: 'R-target', channel: 'hp' })
    const sameChannelShared = makeReservation({
      id: 'R-1-shared',
      guestName: '別名 ゲスト',
      channel: 'hp',
    })
    const sameChannelLikely = makeReservation({
      id: 'R-2-same-likely',
      channel: 'hp',
    })
    const crossChannelLikely = makeReservation({
      id: 'R-3-cross-likely',
      channel: 'ota',
    })

    const map = findDuplicateReservationCandidates([
      target,
      sameChannelShared,
      sameChannelLikely,
      crossChannelLikely,
    ])
    expect(map.get('R-target')?.map((c) => c.reservationId)).toEqual([
      'R-3-cross-likely',
      'R-2-same-likely',
      'R-1-shared',
    ])
  })

  it('findDuplicateCandidatesForDraft は編集中の自分自身を除外して変更先の重複候補を返す', () => {
    const editing = makeReservation({ id: 'R-edit', diveDate: '2026-12-10', channel: 'phone' })
    const existingOnNewDate = makeReservation({
      id: 'R-existing',
      diveDate: '2026-12-12',
      channel: 'ota',
    })

    const candidates = findDuplicateCandidatesForDraft(
      { ...editing, diveDate: '2026-12-12' },
      [editing, existingOnNewDate],
      editing.id,
    )
    expect(candidates).toHaveLength(1)
    expect(candidates[0].reservationId).toBe('R-existing')
    expect(candidates[0].crossChannel).toBe(true)
  })
})
