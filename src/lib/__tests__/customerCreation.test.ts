import { describe, expect, it } from 'vitest'
import {
  EMPTY_NEW_CUSTOMER,
  buildNewCustomer,
  pickNewCustomerFields,
  validateNewCustomer,
  type NewCustomerInput,
} from '../customerCreation'
import { matchCustomer } from '../customerMatching'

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
      input({ birthDate: '1990/1/2', gender: 'male', hasCCard: true, cCardType: 'AOW', totalDives: 40 }),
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

  it('性別が未入力なら gender を持たない', () => {
    expect(buildNewCustomer(input(), 'C-new', NOW.toISOString())).not.toHaveProperty('gender')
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
