import { describe, expect, it } from 'vitest'
import {
  autoLinkedCustomerUpdate,
  countedReservationIds,
  healthSummary,
  newCustomerFromQuestionnaire,
  normalizeVisitDate,
  staffConfirmedCustomerUpdate,
} from '../customerLedger'
import { questionnaireFrom, taroCustomer, taroForm } from './identityFixtures'

const questionnaire = questionnaireFrom(taroForm, {
  phone: '070-0000-1111',
  address: '沖縄県恩納村',
})

describe('newCustomerFromQuestionnaire', () => {
  it('問診の内容で新規顧客を作り、この予約を来店1回として記録する', () => {
    const customer = newCustomerFromQuestionnaire(questionnaire, 'C-0100')
    expect(customer).toMatchObject({
      id: 'C-0100', lastName: '山田', phone: '070-0000-1111', email: 'taro@example.com',
      visitCount: 1, lastVisit: '2026-10-06', healthNotes: '心臓疾患', guideNotes: '',
      hasCCard: true, cCardType: 'OW', cCardOrg: 'PADI', totalDives: 12, lastDivePeriod: '半年以内',
    })
    expect(JSON.parse(customer.countedReservationIds!)).toEqual(['R-1'])
  })
})

describe('autoLinkedCustomerUpdate（自動紐付け）', () => {
  it('台帳のプロフィール・連絡先は上書きせず、最新の申告と来店回数だけ更新する', () => {
    const delta = autoLinkedCustomerUpdate(taroCustomer(), questionnaire)
    expect(delta).not.toHaveProperty('phone')
    expect(delta).not.toHaveProperty('address')
    expect(delta).not.toHaveProperty('email')
    expect(delta).not.toHaveProperty('guideNotes')
    expect(delta).not.toHaveProperty('dmConsent')
    expect(delta).toMatchObject({
      healthNotes: '心臓疾患', hasCCard: true, cCardType: 'OW', totalDives: 12,
      visitCount: 4, lastVisit: '2026-10-06',
    })
    expect(JSON.parse(delta.countedReservationIds!)).toEqual(['R-OLD', 'R-1'])
  })

  it('台帳が空欄の項目だけ問診の値で補完する', () => {
    const delta = autoLinkedCustomerUpdate(taroCustomer({ address: '', emergencyRelation: '' }), questionnaire)
    expect(delta).toMatchObject({ address: '沖縄県恩納村', emergencyRelation: '家族' })
  })

  it('同じ予約の再送では来店回数を加算しない', () => {
    const delta = autoLinkedCustomerUpdate(taroCustomer({ countedReservationIds: '["R-OLD","R-1"]' }), questionnaire)
    expect(delta.visitCount).toBe(3)
  })

  it('台帳の最終来店より古い問診では、新しい申告を巻き戻さない', () => {
    const delta = autoLinkedCustomerUpdate(taroCustomer({ lastVisit: '2026-11-01' }), questionnaire)
    expect(delta).not.toHaveProperty('healthNotes')
    expect(delta).not.toHaveProperty('totalDives')
    expect(delta.lastVisit).toBe('2026-11-01')
  })
})

describe('最終来店日の書式', () => {
  it('手入力・移行データの日付をYYYY-MM-DDにそろえ、読めない値は空にする', () => {
    expect(normalizeVisitDate('2026-05-01')).toBe('2026-05-01')
    expect(normalizeVisitDate('2026/5/1')).toBe('2026-05-01')
    expect(normalizeVisitDate('２０２６年５月１日')).toBe('2026-05-01')
    expect(normalizeVisitDate('2026-05-01T09:00:00.000Z')).toBe('2026-05-01')
    expect(normalizeVisitDate('2026/02/30')).toBe('')
    expect(normalizeVisitDate('先月')).toBe('')
    expect(normalizeVisitDate(undefined)).toBe('')
  })

  it('スラッシュ区切りの最終来店日でも、新しい問診の申告と来店日を反映する', () => {
    const delta = autoLinkedCustomerUpdate(taroCustomer({ lastVisit: '2026/05/01' }), questionnaire)
    expect(delta).toMatchObject({ healthNotes: '心臓疾患', totalDives: 12, lastVisit: '2026-10-06' })
  })

  it('スラッシュ区切りでも台帳の来店日の方が新しければ巻き戻さない', () => {
    const delta = autoLinkedCustomerUpdate(taroCustomer({ lastVisit: '2026/11/1' }), questionnaire)
    expect(delta).not.toHaveProperty('healthNotes')
    expect(delta.lastVisit).toBe('2026-11-01')
  })
})

describe('staffConfirmedCustomerUpdate（本人確認後の反映）', () => {
  it('スタッフ操作なのでプロフィール・連絡先も問診の値で更新する（スタッフ専用項目は残す）', () => {
    const delta = staffConfirmedCustomerUpdate(taroCustomer(), questionnaire)
    expect(delta).toMatchObject({ phone: '070-0000-1111', address: '沖縄県恩納村', visitCount: 4 })
    expect(delta).not.toHaveProperty('guideNotes')
    expect(delta).not.toHaveProperty('dmConsent')
  })

  it('問診側が空欄の項目は台帳の値を消さない', () => {
    const delta = staffConfirmedCustomerUpdate(taroCustomer(), { ...questionnaire, email: '', postalCode: '' })
    expect(delta).not.toHaveProperty('email')
    expect(delta).not.toHaveProperty('postalCode')
  })
})

describe('補助関数', () => {
  it('旧形式の処理済み問診IDを予約IDへ変換して重複を除く', () => {
    expect(countedReservationIds(
      { countedReservationIds: '["R-1"]', countedQuestionnaireIds: '["M-1","M-2"]' },
      [{ id: 'M-1', reservationId: 'R-1' }, { id: 'M-2', reservationId: 'R-2' }],
    )).toEqual(['R-1', 'R-2'])
  })

  it('健康状態の要約は全経路で同じ項目を使う', () => {
    expect(healthSummary({ pregnant: true, panicDisorder: true, hypertension: true })).toBe('高血圧、妊娠中、パニック障害')
    expect(healthSummary({ medication: true, medicationName: '' })).toBe('服薬：薬剤名未記入')
    expect(healthSummary({})).toBe('特記なし')
  })
})
