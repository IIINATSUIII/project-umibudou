import { describe, expect, it } from 'vitest'
import {
  isReservationRepresentative,
  normalizeKana,
  normalizePhoneNumber,
  type MatchSource,
} from '../customerMatching'
import { reservationFor, taroForm } from './identityFixtures'

const source = (overrides: Partial<MatchSource> = {}): MatchSource => ({ ...(taroForm as unknown as MatchSource), ...overrides })

describe('正規化', () => {
  it('電話番号は全角・ハイフン・国番号の差を吸収する', () => {
    expect(normalizePhoneNumber('０９０－１２３４－５６７８')).toBe('09012345678')
    expect(normalizePhoneNumber('+81 90-1234-5678')).toBe('09012345678')
    expect(normalizePhoneNumber('0081-90-1234-5678')).toBe('09012345678')
    expect(normalizePhoneNumber('1234')).toBe('')
  })

  it('カナ氏名はひらがな・半角カナ・空白の差を吸収する', () => {
    expect(normalizeKana('やまだ', 'たろう')).toBe(normalizeKana('ヤマダ', 'タロウ'))
    expect(normalizeKana('ﾔﾏﾀﾞ ﾀﾛｳ')).toBe('ヤマダタロウ')
  })
})

describe('isReservationRepresentative', () => {
  it('予約の連絡先と氏名の両方が一致した回答者だけを代表者とみなす', () => {
    expect(isReservationRepresentative(reservationFor(), source())).toBe(true)
    expect(isReservationRepresentative(reservationFor({ guestName: 'ヤマダ タロウ' }), source())).toBe(true)
    // 同じ予約の同伴者（連絡先は代表者と同じでも氏名が違う）
    expect(isReservationRepresentative(reservationFor(), source({ firstName: '花子', firstNameKana: 'ハナコ' }))).toBe(false)
    // 同姓同名でも連絡先が違えば代表者とはみなさない
    expect(isReservationRepresentative(reservationFor(), source({ email: 'x@example.com', phone: '070-0000-0000' }))).toBe(false)
  })
})
