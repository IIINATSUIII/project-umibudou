import { describe, it, expect } from 'vitest'
import type { Customer } from '@/types'
import {
  nextCustomerId,
  findExistingCustomer,
  validateCustomerKeys,
  type CustomerSource,
} from '../customerRegistration'

function fakeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 'C-0001',
    lastName: '田中', firstName: '花子', lastNameKana: 'タナカ', firstNameKana: 'ハナコ',
    phone: '090-1234-5678', email: 'tanaka@example.com',
    lastVisit: '2026-06-20', visitCount: 1,
    hasCCard: false, cCardType: '', totalDives: 0,
    healthNotes: '', guideNotes: '',
    ...overrides,
  } as Customer
}

const validSource: CustomerSource = {
  lastName: '佐藤', firstName: '次郎', lastNameKana: 'サトウ', firstNameKana: 'ジロウ',
  birthDate: '1990-01-01', gender: 'male', address: '沖縄県那覇市', phone: '090-9999-8888',
  email: 'jiro@example.com', emergencyName: '佐藤 花子', emergencyRelation: '妻', emergencyPhone: '090-0000-0002',
  hasCCard: false, cCardType: '', cCardOrg: '', lastDiveDate: '', totalDives: 0,
  heartDisease: false, respiratoryDisease: false, earDisease: false, epilepsy: false,
  diabetes: false, medication: false, medicationName: '', latexAllergy: false,
}

describe('nextCustomerId', () => {
  it('空ストアでもUUIDを採番する', () => {
    expect(nextCustomerId([])).toMatch(/^C-[0-9a-f-]{36}$/)
  })

  it('既存連番と衝突しないUUIDを採番する', () => {
    expect(nextCustomerId([fakeCustomer({ id: 'C-0001' }), fakeCustomer({ id: 'C-0003' })])).toMatch(/^C-[0-9a-f-]{36}$/)
  })

  it('旧IDを変更せずUUIDを採番する', () => {
    expect(nextCustomerId([fakeCustomer({ id: 'C1700000000000' })])).toMatch(/^C-[0-9a-f-]{36}$/)
  })
})

describe('findExistingCustomer', () => {
  const customers = [fakeCustomer({ id: 'C-0001', email: 'a@example.com', phone: '090-1111-2222' })]

  it('メールアドレス(大文字小文字を無視)で一致すれば見つかる', () => {
    expect(findExistingCustomer(customers, { email: 'A@EXAMPLE.COM', phone: '' })?.id).toBe('C-0001')
  })

  it('メール不一致でも電話番号(ハイフン差を吸収)で見つかる', () => {
    expect(findExistingCustomer(customers, { email: 'other@example.com', phone: '09011112222' })?.id).toBe('C-0001')
  })

  it('どちらも一致しなければundefined', () => {
    expect(findExistingCustomer(customers, { email: 'x@example.com', phone: '070-0000-0000' })).toBeUndefined()
  })
})

describe('validateCustomerKeys', () => {
  it('必須項目が揃っていればエラーなし', () => {
    expect(validateCustomerKeys(validSource)).toEqual({})
  })

  it('必須項目が欠けていればフィールドごとにエラーを返す', () => {
    const errors = validateCustomerKeys({ ...validSource, email: '', phone: '' })
    expect(errors.email).toBeTruthy()
    expect(errors.phone).toBeTruthy()
    expect(errors.birthDate).toBeUndefined()
  })

  it('メール形式が不正ならエラーになる', () => {
    expect(validateCustomerKeys({ ...validSource, email: 'not-an-email' }).email).toBeTruthy()
  })
})

