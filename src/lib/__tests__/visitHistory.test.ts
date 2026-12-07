import { describe, expect, it } from 'vitest'
import type { Customer } from '@/types'
import { buildVisitHistory } from '../visitHistory'

const reservation = { id: 'R-today', diveDate: '2026-12-07' }

function customer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 'C-1', lastName: '山田', firstName: '太郎', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ',
    phone: '090-1111-2222', email: '', lastVisit: '', visitCount: 0, countedReservationIds: '[]',
    hasCCard: false, cCardType: '', totalDives: null, healthNotes: '', guideNotes: '',
    ...overrides,
  }
}

const questionnaire = { customerId: 'C-1', reservationId: 'R-today', staffReviewStatus: '', staffReviewNotes: '' }

describe('buildVisitHistory', () => {
  it('来店回数0の顧客は初回', () => {
    expect(buildVisitHistory(questionnaire, reservation, [customer()], [], [])).toEqual({ status: 'first' })
  })

  it('今回の予約を受付済み（加算済み）でも、今回を除いて初回と判定する', () => {
    const c = customer({ visitCount: 1, countedReservationIds: '["R-today"]', lastVisit: '2026-12-07' })
    expect(buildVisitHistory(questionnaire, reservation, [c], [], [])).toEqual({ status: 'first' })
  })

  it('過去の来店があれば再来店で、前回のダイブ日を名簿から出す', () => {
    const c = customer({ visitCount: 2, countedReservationIds: '["R-a","R-b"]', lastVisit: '2026-10-01' })
    const roster = [
      { customerId: 'C-1', reservationId: 'R-a', diveDate: '2026-08-15' },
      { customerId: 'C-1', reservationId: 'R-b', diveDate: '2026-10-01' },
      { customerId: 'C-other', reservationId: 'R-x', diveDate: '2026-11-30' },
    ]
    expect(buildVisitHistory(questionnaire, reservation, [c], [], roster)).toEqual({
      status: 'returning', pastVisits: 2, previousDiveDate: '2026-10-01',
    })
  })

  it('今回の受付後に開いても、前回のダイブ日は今回より前の日付を出す', () => {
    const c = customer({ visitCount: 2, countedReservationIds: '["R-a","R-today"]', lastVisit: '2026-12-07' })
    const roster = [
      { customerId: 'C-1', reservationId: 'R-a', diveDate: '2026-08-15' },
      { customerId: 'C-1', reservationId: 'R-today', diveDate: '2026-12-07' },
    ]
    expect(buildVisitHistory(questionnaire, reservation, [c], [], roster)).toEqual({
      status: 'returning', pastVisits: 1, previousDiveDate: '2026-08-15',
    })
  })

  it('名簿にない旧データは台帳の最終来店日（表記ゆれも）を前回として使う', () => {
    const c = customer({ visitCount: 3, lastVisit: '2026/5/1' })
    expect(buildVisitHistory(questionnaire, reservation, [c], [], [])).toEqual({
      status: 'returning', pastVisits: 3, previousDiveDate: '2026-05-01',
    })
  })

  it('旧形式（問診ID）で加算済みの今回分も除く', () => {
    const c = customer({ visitCount: 1, countedQuestionnaireIds: '["Q-today"]' })
    const questionnaires = [{ id: 'Q-today', reservationId: 'R-today' }]
    expect(buildVisitHistory(questionnaire, reservation, [c], questionnaires, [])).toEqual({ status: 'first' })
  })

  it('本人確認が必要な問診や、顧客が見つからない問診は判断せず、理由を分ける', () => {
    expect(buildVisitHistory(
      { ...questionnaire, staffReviewStatus: '要対応', staffReviewNotes: '候補が複数あります' },
      reservation, [customer({ visitCount: 5 })], [], [],
    )).toEqual({ status: 'unconfirmed', reason: 'needs_review' })
    expect(buildVisitHistory({ ...questionnaire, customerId: '' }, reservation, [customer()], [], []))
      .toEqual({ status: 'unconfirmed', reason: 'not_linked' })
    expect(buildVisitHistory(questionnaire, reservation, [], [], []))
      .toEqual({ status: 'unconfirmed', reason: 'not_linked' })
  })

  it('同じ日の別の予約で先に受付していれば、その日を前回のダイブ日にする', () => {
    const c = customer({ visitCount: 1, countedReservationIds: '["R-am"]', lastVisit: '2026-12-07' })
    const roster = [{ customerId: 'C-1', reservationId: 'R-am', diveDate: '2026-12-07' }]
    expect(buildVisitHistory(questionnaire, reservation, [c], [], roster)).toEqual({
      status: 'returning', pastVisits: 1, previousDiveDate: '2026-12-07',
    })
  })
})
