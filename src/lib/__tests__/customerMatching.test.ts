import { describe, expect, it } from 'vitest'
import {
  findCustomerCandidates,
  isReservationRepresentative,
  matchCustomer,
  normalizeKana,
  normalizePhoneNumber,
  reviewNote,
  type MatchSource,
} from '../customerMatching'
import { otherCustomer, reservationFor, taroCustomer, taroForm } from './identityFixtures'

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

describe('matchCustomer', () => {
  it('一致する顧客がいなければ新規登録', () => {
    expect(matchCustomer([otherCustomer()], source())).toEqual({ kind: 'new' })
    expect(matchCustomer([], source())).toEqual({ kind: 'new' })
  })

  it('メール＋生年月日＋氏名の3点一致が1人だけなら自動紐付け（表記ゆれは差分にしない）', () => {
    const match = matchCustomer([taroCustomer(), otherCustomer()], source({ email: ' TARO@example.com ' }))
    expect(match).toMatchObject({ kind: 'auto', customer: { id: 'C-0001' }, profileChanges: [] })
  })

  it('台帳の生年月日が手入力・移行データの書式でも3点一致として扱う', () => {
    for (const birthDate of ['1990/1/1', '1990年01月01日', '１９９０-０１-０１']) {
      expect(matchCustomer([taroCustomer({ birthDate })], source())).toMatchObject({ kind: 'auto', customer: { id: 'C-0001' } })
    }
  })

  it('漢字が違ってもカナが一致すれば同一人物として扱い、氏名の違いを差分として返す', () => {
    const match = matchCustomer([taroCustomer({ firstName: '多朗' })], source())
    expect(match).toMatchObject({ kind: 'auto', profileChanges: ['name'] })
  })

  it('3点一致でも電話番号・住所・緊急連絡先が変わっていれば差分として返す', () => {
    const match = matchCustomer([taroCustomer()], source({
      phone: '070-0000-1111', address: '沖縄県恩納村', emergencyPhone: '080-2222-3333',
    }))
    expect(match).toMatchObject({ kind: 'auto', profileChanges: ['phone', 'address', 'emergencyContact'] })
  })

  it('家族の共有メール（氏名も生年月日も違う）は本人確認へ回す', () => {
    const match = matchCustomer([taroCustomer()], source({
      firstName: '花子', firstNameKana: 'ハナコ', birthDate: '1992-02-02',
    }))
    expect(match).toMatchObject({ kind: 'review', reason: 'sharedContact' })
  })

  it('電話番号だけが一致する場合も本人確認へ回す', () => {
    const match = matchCustomer([taroCustomer({ email: 'other@example.com' })], source({
      lastName: '新垣', lastNameKana: 'アラカキ', birthDate: '2000-03-03', email: 'new@example.com',
    }))
    expect(match).toMatchObject({ kind: 'review', reason: 'sharedContact' })
    if (match.kind === 'review') expect(match.candidates[0].reasons).toEqual(['phone'])
  })

  it('メールと氏名は一致するが生年月日が違う場合は一部一致として本人確認', () => {
    const match = matchCustomer([taroCustomer()], source({ birthDate: '1991-01-01' }))
    expect(match).toMatchObject({ kind: 'review', reason: 'partialMatch' })
  })

  it('氏名と生年月日は一致するがメールが違う場合は連絡先変更として本人確認', () => {
    const match = matchCustomer([taroCustomer()], source({ email: 'taro.new@example.com', phone: '070-9999-0000' }))
    expect(match).toMatchObject({ kind: 'review', reason: 'contactChanged' })
  })

  it('3点一致の顧客が複数いる（台帳が重複している）場合は自動で選ばない', () => {
    const match = matchCustomer([taroCustomer(), taroCustomer({ id: 'C-0009' })], source())
    expect(match).toMatchObject({ kind: 'review', reason: 'duplicateLedger' })
    if (match.kind === 'review') {
      expect(match.candidates.map(({ customer }) => customer.id)).toEqual(['C-0001', 'C-0009'])
      expect(reviewNote(match)).toContain('C-0001（メール・電話番号・氏名・フリガナ・生年月日が一致）')
    }
  })

  it('3点一致の本人と、連絡先を共有する家族が台帳にいれば本人へ自動紐付け', () => {
    const family = taroCustomer({ id: 'C-0003', firstName: '花子', firstNameKana: 'ハナコ', birthDate: '1992-02-02' })
    expect(matchCustomer([family, taroCustomer()], source())).toMatchObject({ kind: 'auto', customer: { id: 'C-0001' } })
  })
})

describe('findCustomerCandidates', () => {
  it('一致度の高い順に並べ、無関係な顧客は含めない', () => {
    const family = taroCustomer({ id: 'C-0003', firstName: '花子', firstNameKana: 'ハナコ', birthDate: '1992-02-02' })
    const candidates = findCustomerCandidates([otherCustomer(), family, taroCustomer()], source())
    expect(candidates.map(({ customer }) => customer.id)).toEqual(['C-0001', 'C-0003'])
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

  it('予約名の末尾の敬称（様・さま・殿）を除いて比べる（Issue #112）', () => {
    for (const guestName of ['山田 太郎 様', '山田太郎様', '山田　太郎　さま', '山田 太郎 殿', 'ヤマダ タロウ 様', 'やまだ たろうさま']) {
      expect(isReservationRepresentative(reservationFor({ guestName }), source()), guestName).toBe(true)
    }
    // 敬称を除いても、氏名の違う同伴者は代表者とみなさない
    expect(isReservationRepresentative(reservationFor({ guestName: '山田 花子 様' }), source())).toBe(false)
  })

  it('敬称と同じ文字で終わる本名も、そのまま一致する', () => {
    const asama = source({ lastName: '田中', firstName: 'あさま', lastNameKana: 'タナカ', firstNameKana: 'アサマ' })
    expect(isReservationRepresentative(reservationFor({ guestName: '田中 あさま' }), asama)).toBe(true)
    expect(isReservationRepresentative(reservationFor({ guestName: '田中 あさま 様' }), asama)).toBe(true)
  })
})
