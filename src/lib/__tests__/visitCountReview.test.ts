import { describe, expect, it } from 'vitest'
import type { Customer } from '@/types'
import {
  buildVisitCountReview,
  rosterAlignedVisitUpdate,
  rosterSummaryOf,
  validateManualVisit,
  visitCountReviewMark,
} from '../visitCountReview'

function customer(id: string, overrides: Partial<Customer> = {}): Customer {
  return {
    id, lastName: '山田', firstName: '太郎', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ',
    phone: '090-1111-2222', email: '', lastVisit: '', visitCount: 0, countedReservationIds: '[]',
    hasCCard: false, cCardType: '', totalDives: null, healthNotes: '高血圧', guideNotes: '',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

function acceptedQuestionnaire(reservationId: string, customerId = 'C-1') {
  return { id: 'Q-' + reservationId, reservationId, customerId }
}

describe('buildVisitCountReview', () => {
  it('台帳の来店回数と名簿の受付数が同じ顧客は出さない', () => {
    const c = customer('C-1', { visitCount: 1, countedReservationIds: '["R-1"]' })
    const roster = [{ customerId: 'C-1', reservationId: 'R-1', questionnaireId: 'Q-R-1', diveDate: '2026-10-01' }]
    expect(buildVisitCountReview([c], roster, [acceptedQuestionnaire('R-1')])).toEqual([])
  })

  it('旧版で加算した未受診の分が残っている顧客を出す（名簿にない加算の数も）', () => {
    const c = customer('C-1', {
      visitCount: 3, countedReservationIds: '["R-1","R-cancelled"]', lastVisit: '2026/11/20',
    })
    const roster = [
      { customerId: 'C-1', reservationId: 'R-1', questionnaireId: 'Q-R-1', diveDate: '2026-10-01', name: '山田 太郎', course: '体験ダイビング' },
      // 同じ予約が名簿に二重に入っていても1回
      { customerId: 'C-1', reservationId: 'R-1', questionnaireId: 'Q-R-1', diveDate: '2026-10-01', name: '山田 太郎', course: '体験ダイビング' },
      { customerId: 'C-other', reservationId: 'R-9', diveDate: '2026-11-01' },
    ]
    expect(buildVisitCountReview([c], roster, [acceptedQuestionnaire('R-1')])).toEqual([{
      customerId: 'C-1',
      name: '山田 太郎',
      nameKana: 'ヤマダ タロウ',
      visitCount: 3,
      rosterVisitCount: 1,
      countedWithoutRoster: 1,
      lastVisit: '2026-11-20',
      rosterLastVisit: '2026-10-01',
      rosterVisits: [{ reservationId: 'R-1', diveDate: '2026-10-01', course: '体験ダイビング', name: '山田 太郎' }],
      rosterIdentityConflict: false,
      confirmedRosterVisitCount: 1,
      confirmedRosterLastVisit: '2026-10-01',
      rosterVersion: expect.stringMatching(/^[a-f0-9]{64}$/),
      reviewed: false,
      updatedAt: '2026-12-01T00:00:00.000Z',
    }])
  })

  it('一覧には連絡先・健康情報を含めない', () => {
    const rows = buildVisitCountReview([customer('C-1', { visitCount: 1 })], [], [])
    expect(JSON.stringify(rows)).not.toContain('090-1111-2222')
    expect(JSON.stringify(rows)).not.toContain('高血圧')
  })

  it('旧形式（問診ID）の加算は予約IDに直して数える', () => {
    const c = customer('C-1', { visitCount: 2, countedQuestionnaireIds: '["Q-1"]' })
    const rows = buildVisitCountReview([c], [], [{ id: 'Q-1', reservationId: 'R-1' }])
    expect(rows[0]).toMatchObject({ visitCount: 2, rosterVisitCount: 0, countedWithoutRoster: 1 })
  })

  it('統合済みの顧客は出さず、差が大きい順に並べる', () => {
    const rows = buildVisitCountReview([
      customer('C-1', { visitCount: 1 }),
      customer('C-2', { visitCount: 4 }),
      customer('C-3', { visitCount: 5, mergedIntoCustomerId: 'C-2' }),
    ], [], [])
    expect(rows.map((row) => row.customerId)).toEqual(['C-2', 'C-1'])
  })
})

describe('rosterAlignedVisitUpdate', () => {
  it('来店回数・加算済み予約・最終来店日を名簿にそろえる', () => {
    const roster = [
      { customerId: 'C-1', reservationId: 'R-2', questionnaireId: 'Q-R-2', diveDate: '2026-11-03' },
      { customerId: 'C-1', reservationId: 'R-1', questionnaireId: 'Q-R-1', diveDate: '2026-10-01' },
      { customerId: 'C-2', reservationId: 'R-3', diveDate: '2026-12-01' },
    ]
    expect(rosterAlignedVisitUpdate(rosterSummaryOf({ id: 'C-1' }, roster, [acceptedQuestionnaire('R-1'), acceptedQuestionnaire('R-2')]))).toEqual({
      visitCount: 2,
      countedReservationIds: '["R-1","R-2"]',
      countedQuestionnaireIds: '[]',
      lastVisit: '2026-11-03',
      visitCountReview: '',
    })
  })

  it('名簿に受付がなければ 0回・最終来店日なしにする', () => {
    expect(rosterAlignedVisitUpdate(rosterSummaryOf({ id: 'C-1' }, [], []))).toEqual({
      visitCount: 0, countedReservationIds: '[]', countedQuestionnaireIds: '[]', lastVisit: '', visitCountReview: '',
    })
  })
})

describe('「このままでよい」の確認済み', () => {
  const roster = [{ customerId: 'C-1', reservationId: 'R-1', questionnaireId: 'Q-R-1', diveDate: '2026-10-01' }]

  it('確認したときと回数が同じなら確認済み', () => {
    const c = customer('C-1', { visitCount: 220, visitCountReview: visitCountReviewMark(220, 1, 'staff', 'T') })
    expect(buildVisitCountReview([c], roster, [acceptedQuestionnaire('R-1')])[0].reviewed).toBe(true)
  })

  it('台帳の回数か名簿の受付数が変わったら、もう一度見直しに出す', () => {
    const mark = visitCountReviewMark(220, 1, 'staff', 'T')
    expect(buildVisitCountReview([customer('C-1', { visitCount: 221, visitCountReview: mark })], roster, [acceptedQuestionnaire('R-1')])[0].reviewed).toBe(false)
    const moreRoster = [...roster, { customerId: 'C-1', reservationId: 'R-2', questionnaireId: 'Q-R-2', diveDate: '2026-12-01' }]
    expect(buildVisitCountReview([customer('C-1', { visitCount: 220, visitCountReview: mark })], moreRoster, [acceptedQuestionnaire('R-1'), acceptedQuestionnaire('R-2')])[0].reviewed).toBe(false)
  })

  it('壊れた記録は確認済みとみなさない', () => {
    expect(buildVisitCountReview([customer('C-1', { visitCount: 5, visitCountReview: '{' })], roster, [acceptedQuestionnaire('R-1')])[0].reviewed).toBe(false)
  })
})

describe('validateManualVisit（回数を入力）', () => {
  const NOW = new Date('2026-12-08T03:00:00.000Z')
  const roster = { rosterVisitCount: 2, rosterLastVisit: '2026-10-01' }

  it('名簿の回数以上の整数と、名簿の最後のダイブ日以降の日付なら受け付ける', () => {
    expect(validateManualVisit({ visitCount: '219', lastVisit: '2026/11/20' }, roster, NOW))
      .toEqual({ ok: true, visitCount: 219, lastVisit: '2026-11-20' })
    expect(validateManualVisit({ visitCount: 2, lastVisit: '2026-12-08' }, roster, NOW)).toMatchObject({ ok: true })
  })

  it('名簿に受付がなければ最終来店日は空欄でもよい', () => {
    expect(validateManualVisit({ visitCount: '5', lastVisit: '' }, { rosterVisitCount: 0, rosterLastVisit: '' }, NOW))
      .toEqual({ ok: true, visitCount: 5, lastVisit: '' })
  })

  it.each([
    [{ visitCount: '1', lastVisit: '2026-10-01' }, 'visitCount'],
    [{ visitCount: '1.5', lastVisit: '2026-10-01' }, 'visitCount'],
    [{ visitCount: '', lastVisit: '2026-10-01' }, 'visitCount'],
    [{ visitCount: '10000', lastVisit: '2026-10-01' }, 'visitCount'],
    [{ visitCount: '-1', lastVisit: '2026-10-01' }, 'visitCount'],
    [{ visitCount: '3', lastVisit: '2026-02-30' }, 'lastVisit'],
    [{ visitCount: '3', lastVisit: '2026-12-09' }, 'lastVisit'],
    [{ visitCount: '3', lastVisit: '2026-09-30' }, 'lastVisit'],
    [{ visitCount: '3', lastVisit: '' }, 'lastVisit'],
    [{ visitCount: '3', lastVisit: 20261001 }, 'lastVisit'],
  ] as const)('%o は %s のエラー', (input, field) => {
    const result = validateManualVisit(input, roster, NOW)
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors[field]).toBeDefined()
  })
})

it('同じ氏名でも名簿と問診票の顧客IDが異なれば、回数が一致する顧客も含めて両方を保留する', () => {
  const customers = [customer('C-1', { visitCount: 1 }), customer('C-2')]
  const roster = [{ customerId: 'C-1', reservationId: 'R-1', questionnaireId: 'Q-R-1', diveDate: '2026-10-01' }]
  const rows = buildVisitCountReview(customers, roster, [acceptedQuestionnaire('R-1', 'C-2')])
  expect(rows.map(({ customerId, rosterIdentityConflict }) => [customerId, rosterIdentityConflict]))
    .toEqual([['C-1', true], ['C-2', true]])
})

it('問診票の欠落・本人未確認・予約ID不一致を名簿の照合エラーとして扱う', () => {
  const roster = [{ customerId: 'C-1', reservationId: 'R-1', questionnaireId: 'Q-R-1', diveDate: '2026-10-01' }]
  const accepted = acceptedQuestionnaire('R-1')
  for (const questionnaires of [
    [],
    [{ ...accepted, staffReviewStatus: '要対応' as const }],
    [{ ...accepted, reservationId: 'R-2' }],
  ]) {
    expect(rosterSummaryOf({ id: 'C-1' }, roster, questionnaires).rosterIdentityConflict).toBe(true)
  }
})

it('問診票がない受付の旧加算記録を持つ顧客も自動補正を保留する', () => {
  const customers = [customer('C-1'), customer('C-2', { visitCount: 1, countedQuestionnaireIds: '["Q-1"]' })]
  const roster = [{ customerId: 'C-1', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: '2026-10-01' }]
  const rows = buildVisitCountReview(customers, roster, [])
  expect(rows.map(({ customerId, rosterIdentityConflict }) => [customerId, rosterIdentityConflict]))
    .toEqual([['C-1', true], ['C-2', true]])
  expect(rosterSummaryOf(customers[1], roster, []).rosterIdentityConflict).toBe(true)
})
