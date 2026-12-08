import { describe, expect, it } from 'vitest'
import type { Customer } from '@/types'
import { buildVisitCountReview, rosterAlignedVisitUpdate } from '../visitCountReview'

function customer(id: string, overrides: Partial<Customer> = {}): Customer {
  return {
    id, lastName: '山田', firstName: '太郎', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ',
    phone: '090-1111-2222', email: '', lastVisit: '', visitCount: 0, countedReservationIds: '[]',
    hasCCard: false, cCardType: '', totalDives: null, healthNotes: '高血圧', guideNotes: '',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('buildVisitCountReview', () => {
  it('台帳の来店回数と名簿の受付数が同じ顧客は出さない', () => {
    const c = customer('C-1', { visitCount: 1, countedReservationIds: '["R-1"]' })
    const roster = [{ customerId: 'C-1', reservationId: 'R-1', diveDate: '2026-10-01' }]
    expect(buildVisitCountReview([c], roster)).toEqual([])
  })

  it('旧版で加算した未受診の分が残っている顧客を出す（名簿にない加算の数も）', () => {
    const c = customer('C-1', {
      visitCount: 3, countedReservationIds: '["R-1","R-cancelled"]', lastVisit: '2026/11/20',
    })
    const roster = [
      { customerId: 'C-1', reservationId: 'R-1', diveDate: '2026-10-01' },
      // 同じ予約が名簿に二重に入っていても1回
      { customerId: 'C-1', reservationId: 'R-1', diveDate: '2026-10-01' },
      { customerId: 'C-other', reservationId: 'R-9', diveDate: '2026-11-01' },
    ]
    expect(buildVisitCountReview([c], roster)).toEqual([{
      customerId: 'C-1',
      name: '山田 太郎',
      nameKana: 'ヤマダ タロウ',
      visitCount: 3,
      rosterVisitCount: 1,
      countedWithoutRoster: 1,
      lastVisit: '2026-11-20',
      rosterLastVisit: '2026-10-01',
      updatedAt: '2026-12-01T00:00:00.000Z',
    }])
  })

  it('一覧には連絡先・健康情報を含めない', () => {
    const rows = buildVisitCountReview([customer('C-1', { visitCount: 1 })], [])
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
    ], [])
    expect(rows.map((row) => row.customerId)).toEqual(['C-2', 'C-1'])
  })
})

describe('rosterAlignedVisitUpdate', () => {
  it('来店回数・加算済み予約・最終来店日を名簿にそろえる', () => {
    const roster = [
      { customerId: 'C-1', reservationId: 'R-2', diveDate: '2026-11-03' },
      { customerId: 'C-1', reservationId: 'R-1', diveDate: '2026-10-01' },
      { customerId: 'C-2', reservationId: 'R-3', diveDate: '2026-12-01' },
    ]
    expect(rosterAlignedVisitUpdate({ id: 'C-1' }, roster)).toEqual({
      visitCount: 2,
      countedReservationIds: '["R-1","R-2"]',
      countedQuestionnaireIds: '[]',
      lastVisit: '2026-11-03',
    })
  })

  it('名簿に受付がなければ 0回・最終来店日なしにする', () => {
    expect(rosterAlignedVisitUpdate({ id: 'C-1' }, [])).toEqual({
      visitCount: 0, countedReservationIds: '[]', countedQuestionnaireIds: '[]', lastVisit: '',
    })
  })
})
