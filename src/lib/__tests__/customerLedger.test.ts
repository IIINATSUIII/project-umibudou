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
  it('問診の内容で新規顧客を作る。来店回数は受付時に加算するので0回（Issue #96）', () => {
    const customer = newCustomerFromQuestionnaire(questionnaire, 'C-0100')
    expect(customer).toMatchObject({
      id: 'C-0100', lastName: '山田', phone: '070-0000-1111', email: 'taro@example.com',
      visitCount: 0, lastVisit: '', healthNotes: '心臓疾患', guideNotes: '',
      hasCCard: true, cCardType: 'OW', cCardOrg: 'PADI', totalDives: 12, lastDivePeriod: '半年以内',
    })
    expect(JSON.parse(customer.countedReservationIds!)).toEqual([])
  })
})

describe('autoLinkedCustomerUpdate（自動紐付け）', () => {
  it('台帳のプロフィール・連絡先は上書きせず、最新の申告だけ更新する', () => {
    const delta = autoLinkedCustomerUpdate(taroCustomer(), questionnaire)
    expect(delta).not.toHaveProperty('phone')
    expect(delta).not.toHaveProperty('address')
    expect(delta).not.toHaveProperty('email')
    expect(delta).not.toHaveProperty('guideNotes')
    expect(delta).not.toHaveProperty('dmConsent')
    expect(delta).toMatchObject({
      healthNotes: '心臓疾患', hasCCard: true, cCardType: 'OW', totalDives: 12,
    })
  })

  it('台帳が空欄の項目だけ問診の値で補完する', () => {
    const delta = autoLinkedCustomerUpdate(taroCustomer({ address: '', emergencyRelation: '' }), questionnaire)
    expect(delta).toMatchObject({ address: '沖縄県恩納村', emergencyRelation: '家族' })
  })

  it('台帳の性別が「未入力」（undisclosed）なら問診の回答で補完し、入力済みなら上書きしない（Issue #112）', () => {
    const answered = { ...questionnaire, gender: 'female' as const }
    expect(autoLinkedCustomerUpdate(taroCustomer({ gender: 'undisclosed' }), answered)).toMatchObject({ gender: 'female' })
    expect(autoLinkedCustomerUpdate(taroCustomer({ gender: 'male' }), answered)).not.toHaveProperty('gender')
  })

  it('問診では来店回数・最終来店日・処理済み予約IDを変えない（受付時に加算。Issue #96）', () => {
    for (const delta of [
      autoLinkedCustomerUpdate(taroCustomer(), questionnaire),
      staffConfirmedCustomerUpdate(taroCustomer(), questionnaire),
    ]) {
      expect(delta).not.toHaveProperty('visitCount')
      expect(delta).not.toHaveProperty('lastVisit')
      expect(delta).not.toHaveProperty('countedReservationIds')
    }
  })

  it('同じ顧客により新しい問診が紐付いていれば、古い問診で申告を巻き戻さない', () => {
    const newer = { id: 'Q-NEW', customerId: 'C-0001', submittedAt: '2026-11-01T00:00:00.000Z' }
    const delta = autoLinkedCustomerUpdate(taroCustomer(), questionnaire, [newer])
    expect(delta).not.toHaveProperty('healthNotes')
    expect(delta).not.toHaveProperty('totalDives')
  })

  it('別の顧客や自分自身の問診は、新しさの判定に使わない', () => {
    const delta = autoLinkedCustomerUpdate(taroCustomer(), questionnaire, [
      { id: questionnaire.id, customerId: 'C-0001', submittedAt: '2026-12-01T00:00:00.000Z' },
      { id: 'Q-OTHER', customerId: 'C-9999', submittedAt: '2026-12-01T00:00:00.000Z' },
    ])
    expect(delta).toMatchObject({ healthNotes: '心臓疾患', totalDives: 12 })
  })

  it('最終来店日（受付したダイビング日）が問診より新しくても、最新の問診なら申告を反映する', () => {
    const delta = autoLinkedCustomerUpdate(taroCustomer({ lastVisit: '2026-11-01' }), questionnaire)
    expect(delta).toMatchObject({ healthNotes: '心臓疾患', totalDives: 12 })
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

})

describe('staffConfirmedCustomerUpdate（本人確認後の反映）', () => {
  it('スタッフ操作なのでプロフィール・連絡先も問診の値で更新する（スタッフ専用項目は残す）', () => {
    const delta = staffConfirmedCustomerUpdate(taroCustomer(), questionnaire)
    expect(delta).toMatchObject({ phone: '070-0000-1111', address: '沖縄県恩納村' })
    expect(delta).not.toHaveProperty('guideNotes')
    expect(delta).not.toHaveProperty('dmConsent')
  })

  it('問診側が空欄の項目は台帳の値を消さない', () => {
    const delta = staffConfirmedCustomerUpdate(taroCustomer(), { ...questionnaire, email: '', postalCode: '' })
    expect(delta).not.toHaveProperty('email')
    expect(delta).not.toHaveProperty('postalCode')
  })
})

describe('同じ日の問診の新旧（Issue #119）', () => {
  // fixture の問診は 2026-10-06T00:00:00.000Z（日本時間 9:00）に送信。同じ日（UTC・日本時間とも）の後の時刻に別の問診がある。
  const sameDayLater = { id: 'Q-LATER', customerId: 'C-0001', submittedAt: '2026-10-06T03:30:00.000Z' }
  // 同じ日の昼（日本時間 14:00）に送信された問診。sameDayLater（12:30）より後。
  const afternoon = { ...questionnaire, submittedAt: '2026-10-06T05:00:00.000Z' }

  it.each([
    ['本人確認後の反映', staffConfirmedCustomerUpdate],
    ['自動紐付け', autoLinkedCustomerUpdate],
  ] as const)('%s：同じ日の後の時刻に送信された問診があれば、先の問診で申告を巻き戻さない', (_label, update) => {
    const delta = update(taroCustomer(), questionnaire, [sameDayLater])
    for (const field of ['healthNotes', 'hasCCard', 'cCardType', 'cCardOrg', 'totalDives', 'lastDivePeriod']) {
      expect(delta).not.toHaveProperty(field)
    }
  })

  it.each([
    ['本人確認後の反映', staffConfirmedCustomerUpdate],
    ['自動紐付け', autoLinkedCustomerUpdate],
  ] as const)('%s：同じ日でも、ほかの問診より後に送信された問診なら申告を反映する', (_label, update) => {
    const delta = update(taroCustomer(), afternoon, [sameDayLater])
    expect(delta).toMatchObject({ healthNotes: '心臓疾患', totalDives: 12, cCardType: 'OW' })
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
