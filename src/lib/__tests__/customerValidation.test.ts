import { describe, it, expect } from 'vitest'
import type { Customer } from '@/types'
import {
  validateCustomerUpdate,
  pickEditableFields,
  isValidEmail,
  findDuplicateEmailCustomers,
} from '../customerValidation'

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

describe('isValidEmail', () => {
  it.each(['a@example.com', 'foo.bar@sub.example.co.jp'])('%sは正しい形式', (v) => {
    expect(isValidEmail(v)).toBe(true)
  })
  it.each(['not-an-email', 'a@', '@example.com', ''])('%sは不正な形式', (v) => {
    expect(isValidEmail(v)).toBe(false)
  })
})

describe('pickEditableFields', () => {
  it('編集可能な列だけを取り出し、前後の空白を除去する', () => {
    expect(pickEditableFields({ lastName: '  田中  ', id: 'C-9999', visitCount: 999 }))
      .toEqual({ lastName: '田中' })
  })

  it('hasCCardは文字列"true"もboolean trueに変換する', () => {
    expect(pickEditableFields({ hasCCard: 'true' })).toEqual({ hasCCard: true })
  })

  it('totalDivesは数値に変換する', () => {
    expect(pickEditableFields({ totalDives: '150' })).toEqual({ totalDives: 150 })
  })
})

describe('validateCustomerUpdate', () => {
  const current = fakeCustomer()

  it('差分が空ならエラーもなし（ガイドメモのみの保存等）', () => {
    expect(validateCustomerUpdate({}, current)).toEqual({})
  })

  it('姓名は必須かつ50文字以内', () => {
    expect(validateCustomerUpdate({ lastName: '' }, current).lastName).toBeTruthy()
    expect(validateCustomerUpdate({ lastName: 'あ'.repeat(51) }, current).lastName).toBeTruthy()
    expect(validateCustomerUpdate({ lastName: '山田' }, current).lastName).toBeUndefined()
  })

  it('カナは全角カタカナでなければエラー', () => {
    expect(validateCustomerUpdate({ lastNameKana: 'たなか' }, current).lastNameKana).toBeTruthy()
    expect(validateCustomerUpdate({ lastNameKana: 'タナカ' }, current).lastNameKana).toBeUndefined()
  })

  it('電話番号は10〜11桁の数字・ハイフンのみ', () => {
    expect(validateCustomerUpdate({ phone: '090-123-456' }, current).phone).toBeTruthy() // 9桁
    expect(validateCustomerUpdate({ phone: '090-1234-5678' }, current).phone).toBeUndefined()
  })

  it('メールアドレスは形式チェックのみ行い、共有メール（他顧客との重複）は保存を許容する', () => {
    const others = [fakeCustomer({ id: 'C-0002', email: 'other@example.com' })]
    expect(validateCustomerUpdate({ email: 'not-an-email' }, current, others).email).toBeTruthy()
    expect(validateCustomerUpdate({ email: 'OTHER@example.com' }, current, others).email).toBeUndefined()
    expect(validateCustomerUpdate({ email: 'new@example.com' }, current, others).email).toBeUndefined()
  })

  it('空メールは既存データ互換のため許容する', () => {
    expect(validateCustomerUpdate({ email: '' }, current).email).toBeUndefined()
  })

  it('Cカードありなら種別が必須で、許容値以外はエラー', () => {
    expect(validateCustomerUpdate({ hasCCard: true }, current).cCardType).toBeTruthy()
    expect(validateCustomerUpdate({ hasCCard: true, cCardType: 'FOO' }, current).cCardType).toBeTruthy()
    expect(validateCustomerUpdate({ hasCCard: true, cCardType: 'AOW' }, current).cCardType).toBeUndefined()
  })

  it('総ダイビング本数は0〜99999の整数', () => {
    expect(validateCustomerUpdate({ totalDives: -1 }, current).totalDives).toBeTruthy()
    expect(validateCustomerUpdate({ totalDives: 1.5 }, current).totalDives).toBeTruthy()
    expect(validateCustomerUpdate({ totalDives: 100000 }, current).totalDives).toBeTruthy()
    expect(validateCustomerUpdate({ totalDives: 150 }, current).totalDives).toBeUndefined()
  })

  it('備考・ガイドメモは1000文字以内', () => {
    expect(validateCustomerUpdate({ guideNotes: 'あ'.repeat(1001) }, current).guideNotes).toBeTruthy()
    expect(validateCustomerUpdate({ guideNotes: 'あ'.repeat(1000) }, current).guideNotes).toBeUndefined()
  })
})

describe('findDuplicateEmailCustomers', () => {
  it('大文字小文字・全角半角の揺れを吸収して同じメールの他顧客を返し、自分自身は除外する', () => {
    const customers = [
      fakeCustomer({ id: 'C-0001', email: 'family@example.com' }),
      fakeCustomer({ id: 'C-0002', email: 'FAMILY@example.com' }),
      fakeCustomer({ id: 'C-0004', email: 'other@example.com' }),
    ]
    const dupes = findDuplicateEmailCustomers('ｆａｍｉｌｙ＠ｅｘａｍｐｌｅ．ｃｏｍ', 'C-0001', customers)
    expect(dupes.map((c) => c.id)).toEqual(['C-0002'])
    expect(findDuplicateEmailCustomers('', 'C-0001', customers)).toEqual([])
    expect(findDuplicateEmailCustomers('not-an-email', 'C-0001', customers)).toEqual([])
  })
})

describe('生年月日・性別・住所・緊急連絡先（Issue #141）', () => {
  const current = fakeCustomer()
  const now = new Date('2026-12-07T03:00:00.000Z')

  it('編集できる列として取り出し、郵便番号と生年月日の表記をそろえる', () => {
    expect(pickEditableFields({ postalCode: '9000001', birthDate: '1990年1月2日', address: ' 那覇市 ' }))
      .toEqual({ postalCode: '900-0001', birthDate: '1990-01-02', address: '那覇市' })
  })

  it('空欄は「未登録」として許容する', () => {
    expect(validateCustomerUpdate({ birthDate: '', postalCode: '', emergencyPhone: '' }, current, [], now)).toEqual({})
  })

  it.each([
    [{ birthDate: '1990-02-30' }, 'birthDate'],
    [{ birthDate: '2026-12-08' }, 'birthDate'],
    [{ gender: 'unknown' as Customer['gender'] }, 'gender'],
    [{ postalCode: '900-001' }, 'postalCode'],
    [{ emergencyPhone: '0120' }, 'emergencyPhone'],
    [{ emergencyName: 'あ'.repeat(51) }, 'emergencyName'],
  ] as const)('%o は %s のエラー', (delta, field) => {
    expect(validateCustomerUpdate(delta as Partial<Customer>, current, [], now)[field]).toBeDefined()
  })

  it('正しい値は通す', () => {
    expect(validateCustomerUpdate({
      birthDate: '1990-01-02', gender: 'female', postalCode: '900-0001', address: '那覇市',
      emergencyName: '田中 一郎', emergencyRelation: '夫', emergencyPhone: '090-1111-2222',
    }, current, [], now)).toEqual({})
  })
})
