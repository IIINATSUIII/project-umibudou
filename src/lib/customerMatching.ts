/**
 * 顧客照合で使う正規化と、予約の代表者判定（Issue #94）。
 * 仕様は docs/12_顧客照合と台帳更新ルール.md を正とする。
 * サーバー専用モジュールを import しないため、画面側でもそのまま使える。
 */
import type { QuestionnaireData, Reservation } from '@/types'

/** 照合に使う問診の項目 */
export type MatchSource = Pick<
  QuestionnaireData,
  'lastName' | 'firstName' | 'lastNameKana' | 'firstNameKana' | 'birthDate' | 'phone'
> &
  Partial<Pick<QuestionnaireData, 'email' | 'address' | 'postalCode' | 'emergencyName' | 'emergencyPhone'>>

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** メールアドレス：全角→半角、前後空白除去、小文字化 */
export function normalizeEmail(value: unknown): string {
  return text(value).normalize('NFKC').trim().toLowerCase()
}

/**
 * 電話番号：全角→半角にして数字だけを残す。国番号付き（+81 / 0081）は国内表記（0始まり）へそろえる。
 * 9桁未満は照合に使えるだけの情報がないため空文字を返す。
 */
export function normalizePhoneNumber(value: unknown): string {
  const raw = text(value).normalize('NFKC').trim()
  let digits = raw.replace(/\D/g, '')
  if (raw.startsWith('+81')) digits = `0${digits.slice(2)}`
  else if (digits.startsWith('0081')) digits = `0${digits.slice(4)}`
  return digits.length >= 9 ? digits : ''
}

/** 氏名：全角→半角、空白・中黒を除去 */
export function normalizeName(...parts: unknown[]): string {
  return parts
    .map((part) => text(part).normalize('NFKC'))
    .join('')
    .replace(/[\s・･.]/g, '')
}

/** カナ氏名：氏名の正規化に加えて、ひらがなをカタカナへそろえる */
export function normalizeKana(...parts: unknown[]): string {
  return normalizeName(...parts).replace(/[ぁ-ゖ]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) + 0x60)
  )
}

function sameNonEmpty(a: string, b: string): boolean {
  return a !== '' && a === b
}

/**
 * 問診の回答者が予約の代表者本人か（Issue #94）。
 * 予約の連絡先（メールか電話）と氏名（漢字かカナ）の両方が一致したときだけ代表者とみなす。
 */
export function isReservationRepresentative(
  reservation: Pick<Reservation, 'guestName' | 'guestPhone' | 'guestEmail'>,
  source: MatchSource,
): boolean {
  const contact =
    sameNonEmpty(normalizeEmail(reservation.guestEmail), normalizeEmail(source.email)) ||
    sameNonEmpty(normalizePhoneNumber(reservation.guestPhone), normalizePhoneNumber(source.phone))
  if (!contact) return false
  const guestName = normalizeName(reservation.guestName)
  return (
    sameNonEmpty(guestName, normalizeName(source.lastName, source.firstName)) ||
    sameNonEmpty(normalizeKana(reservation.guestName), normalizeKana(source.lastNameKana, source.firstNameKana))
  )
}
