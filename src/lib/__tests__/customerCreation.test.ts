import { describe, expect, it } from 'vitest'
import type { Customer } from '@/types'
import {
  EMPTY_NEW_CUSTOMER,
  buildNewCustomer,
  findRegistrationCandidates,
  pickNewCustomerFields,
  validateNewCustomer,
  type NewCustomerInput,
} from '../customerCreation'
import { matchCustomer } from '../customerMatching'
import { autoLinkedCustomerUpdate } from '../customerLedger'
import type { QuestionnaireData } from '@/types'

const NOW = new Date('2026-12-07T03:00:00.000Z')

function input(overrides: Partial<NewCustomerInput> = {}): NewCustomerInput {
  return { ...EMPTY_NEW_CUSTOMER, lastName: '佐藤', firstName: '一郎', phone: '090-1234-5678', ...overrides }
}

describe('pickNewCustomerFields', () => {
  it('許可した列だけを取り出し、IDや来店回数などの自動項目は受け取らない', () => {
    const picked = pickNewCustomerFields({
      lastName: '  佐藤 ', firstName: '一郎', phone: '090-1234-5678',
      id: 'C-hijack', visitCount: 99, lastVisit: '2026-01-01', mergedIntoCustomerId: 'C-x', countedReservationIds: '["R-1"]',
    })
    expect(picked.lastName).toBe('佐藤')
    expect(picked).not.toHaveProperty('id')
    expect(picked).not.toHaveProperty('visitCount')
    expect(picked).not.toHaveProperty('lastVisit')
    expect(picked).not.toHaveProperty('mergedIntoCustomerId')
    expect(picked).not.toHaveProperty('countedReservationIds')
  })

  it('Cカードなしの場合は種別と本数を残さない', () => {
    const picked = pickNewCustomerFields({ hasCCard: false, cCardType: 'OW', totalDives: '30' })
    expect(picked).toMatchObject({ hasCCard: false, cCardType: '', totalDives: null })
  })

  it('郵便番号を 000-0000 に、生年月日を YYYY-MM-DD にそろえる', () => {
    expect(pickNewCustomerFields({ postalCode: '９０００００１', birthDate: '1990/1/2' })).toMatchObject({
      postalCode: '900-0001',
      birthDate: '1990-01-02',
    })
  })

  it('性別が未選択なら「未入力」（undisclosed）にする', () => {
    expect(pickNewCustomerFields({}).gender).toBe('undisclosed')
    expect(pickNewCustomerFields({ gender: '' }).gender).toBe('undisclosed')
  })

  it('総本数の文字列を数値に、空欄を null にする', () => {
    expect(pickNewCustomerFields({ hasCCard: true, totalDives: '30' }).totalDives).toBe(30)
    expect(pickNewCustomerFields({ hasCCard: true, totalDives: '' }).totalDives).toBeNull()
  })
})

describe('validateNewCustomer', () => {
  it('氏名と電話番号だけで登録できる', () => {
    expect(validateNewCustomer(input(), NOW)).toEqual({})
  })

  it('メールアドレスだけでも登録できる', () => {
    expect(validateNewCustomer(input({ phone: '', email: 'ichiro@example.com' }), NOW)).toEqual({})
  })

  it('氏名は必須', () => {
    const errors = validateNewCustomer(input({ lastName: '', firstName: '' }), NOW)
    expect(errors.lastName).toBeDefined()
    expect(errors.firstName).toBeDefined()
  })

  it('電話番号とメールアドレスの両方が空ならエラー', () => {
    const errors = validateNewCustomer(input({ phone: '', email: '' }), NOW)
    expect(errors.phone).toBeDefined()
    expect(errors.email).toBeDefined()
  })

  it.each([
    [{ lastNameKana: 'さとう' }, 'lastNameKana'],
    [{ phone: '090-12' }, 'phone'],
    [{ email: 'not-an-email' }, 'email'],
    [{ birthDate: '2026-02-30' }, 'birthDate'],
    [{ birthDate: '2026-12-08' }, 'birthDate'],
    [{ birthDate: '1899-12-31' }, 'birthDate'],
    [{ gender: 'unknown' as NewCustomerInput['gender'] }, 'gender'],
    [{ postalCode: '9000' }, 'postalCode'],
    [{ address: 'あ'.repeat(201) }, 'address'],
    [{ emergencyRelation: 'あ'.repeat(21) }, 'emergencyRelation'],
    [{ emergencyPhone: 'abc' }, 'emergencyPhone'],
    [{ hasCCard: true, cCardType: '' }, 'cCardType'],
    [{ hasCCard: true, cCardType: 'OW', totalDives: 1.5 }, 'totalDives'],
    [{ hasCCard: true, cCardType: 'OW', totalDives: -1 }, 'totalDives'],
    [{ guideNotes: 'あ'.repeat(1001) }, 'guideNotes'],
  ] as const)('%o は %s のエラー', (overrides, field) => {
    expect(validateNewCustomer(input(overrides as Partial<NewCustomerInput>), NOW)[field]).toBeDefined()
  })

  it('今日（日本時間）の生年月日は受け付ける', () => {
    expect(validateNewCustomer(input({ birthDate: '2026-12-07' }), NOW).birthDate).toBeUndefined()
  })
})

describe('buildNewCustomer', () => {
  it('来店回数0・最終来店なし・登録日時つきの台帳行を作る', () => {
    const customer = buildNewCustomer(
      pickNewCustomerFields({
        lastName: '佐藤', firstName: '一郎', phone: '090-1234-5678',
        birthDate: '1990/1/2', gender: 'male', hasCCard: true, cCardType: 'AOW', totalDives: 40,
      }),
      'C-new',
      NOW.toISOString(),
    )
    expect(customer).toMatchObject({
      id: 'C-new',
      lastName: '佐藤',
      birthDate: '1990-01-02',
      gender: 'male',
      hasCCard: true,
      cCardType: 'AOW',
      totalDives: 40,
      visitCount: 0,
      lastVisit: '',
      countedReservationIds: '[]',
      registeredAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    })
    expect(customer.mergedIntoCustomerId).toBeUndefined()
  })

  it('性別が未入力なら、どのストアでも同じ undisclosed で保存する', () => {
    expect(buildNewCustomer(input(), 'C-new', NOW.toISOString()).gender).toBe('undisclosed')
  })

  it('性別「未入力」で登録した顧客は、あとの問診の回答で性別が補完される', () => {
    const customer = buildNewCustomer(input(), 'C-new', NOW.toISOString())
    const questionnaire = { id: 'M-1', gender: 'female', submittedAt: NOW.toISOString() } as QuestionnaireData
    expect(autoLinkedCustomerUpdate(customer, questionnaire)).toMatchObject({ gender: 'female' })
  })

  it('メール・生年月日・氏名を登録した顧客には、あとの問診が自動で紐付く', () => {
    const customer = buildNewCustomer(
      input({ email: 'ichiro@example.com', birthDate: '1990-01-02' }),
      'C-new',
      NOW.toISOString(),
    )
    const match = matchCustomer([customer], {
      lastName: '佐藤', firstName: '一郎', lastNameKana: 'サトウ', firstNameKana: 'イチロウ',
      birthDate: '1990-01-02', phone: '090-1234-5678', email: 'ichiro@example.com',
    })
    expect(match).toMatchObject({ kind: 'auto', customer: { id: 'C-new' } })
  })
})

describe('findRegistrationCandidates', () => {
  const existing = {
    id: 'C-1', lastName: '山田', firstName: '太郎', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ',
    phone: '090-1111-2222', email: 'taro@example.com', lastVisit: '', visitCount: 2,
    hasCCard: false, cCardType: '', totalDives: null, healthNotes: '', guideNotes: '',
  } as Customer

  it('生年月日がなくても、氏名だけ一致する既存顧客を候補にする（電話番号が変わった常連さん）', () => {
    const candidates = findRegistrationCandidates([existing], input({ lastName: '山田', firstName: '太郎', phone: '080-9999-0000' }))
    expect(candidates).toEqual([expect.objectContaining({ customer: existing, reasons: ['name'] })])
  })

  it('カナだけ一致する顧客も候補にする', () => {
    const candidates = findRegistrationCandidates(
      [existing],
      input({ lastName: '山田', firstName: '太朗', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ', phone: '080-9999-0000' }),
    )
    expect(candidates.map((c) => c.customer.id)).toEqual(['C-1'])
  })

  it('生年月日だけの一致や、まったく一致しない顧客は候補にしない', () => {
    const withBirth = { ...existing, birthDate: '1990-01-02' }
    expect(findRegistrationCandidates([withBirth], input({ birthDate: '1990-01-02' }))).toEqual([])
  })

  it('統合済みの顧客は候補にしない', () => {
    expect(findRegistrationCandidates(
      [{ ...existing, mergedIntoCustomerId: 'C-9' }],
      input({ lastName: '山田', firstName: '太郎' }),
    )).toEqual([])
  })
})
