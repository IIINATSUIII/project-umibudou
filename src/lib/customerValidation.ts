/**
 * 顧客情報のバリデーション（サーバー／クライアント共用）
 * 詳細設計書 4-4「顧客情報編集」・5-3-1 顧客台帳（Customers）の列定義に対応する。
 * サーバーサイド（API Route）を正とし、画面側は同じ関数で即時フィードバックに使う。
 */

import type { Customer } from '@/types'
import { normalizeVisitDate } from './customerLedger'

/** 画面から編集できる列。ここに無いキーは PATCH で無視する（ID・来店回数などは自動更新項目） */
export const EDITABLE_CUSTOMER_FIELDS = [
  'lastName',
  'firstName',
  'lastNameKana',
  'firstNameKana',
  'phone',
  'email',
  'hasCCard',
  'cCardType',
  'totalDives',
  'healthNotes',
  'guideNotes',
  'birthDate',
  'gender',
  'postalCode',
  'address',
  'emergencyName',
  'emergencyRelation',
  'emergencyPhone',
] as const

export type EditableCustomerField = (typeof EDITABLE_CUSTOMER_FIELDS)[number]

/** Cカード種別の許容値（詳細設計書 5-3-1 No.17） */
export const C_CARD_TYPES = ['OW', 'AOW', 'Rescue', 'DM', 'Inst'] as const

/** フィールド名 → エラーメッセージ */
export type CustomerFieldErrors = Partial<Record<EditableCustomerField, string>>

/** 性別の選択肢。undisclosed は「未入力」（問診の unanswered は本人が「回答しない」を選んだもの） */
export const GENDER_OPTIONS = [
  { value: 'undisclosed', label: '未入力' },
  { value: 'male', label: '男性' },
  { value: 'female', label: '女性' },
  { value: 'other', label: 'その他' },
  { value: 'unanswered', label: '回答しない' },
] as const

export type CustomerGender = (typeof GENDER_OPTIONS)[number]['value']

const GENDER_VALUES: readonly string[] = GENDER_OPTIONS.map((option) => option.value)

/** 画面表示用の性別ラベル。未設定・不明な値は「未入力」 */
export function genderLabel(value: unknown): string {
  return GENDER_OPTIONS.find((option) => option.value === value)?.label ?? '未入力'
}

const KANA_RE = /^[ァ-ヶー・　\s]+$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_RE = /^[0-9-]+$/
const POSTAL_RE = /^\d{3}-\d{4}$/

/**
 * 郵便番号を「000-0000」にそろえる（全角・ハイフンなしの入力も受け付ける）。
 * 7桁にならない値はそのまま返し、検証でエラーにする。
 */
export function normalizePostalCode(value: string): string {
  const digits = value.normalize('NFKC').replace(/[\s\-‐‑‒–—ー−]/g, '')
  return /^\d{7}$/.test(digits) ? `${digits.slice(0, 3)}-${digits.slice(3)}` : value.trim()
}

/** 生年月日を YYYY-MM-DD にそろえる。読めない値はそのまま返し、検証でエラーにする */
export function normalizeBirthDateInput(value: string): string {
  return normalizeVisitDate(value) || value.trim()
}

/** メールアドレスの形式判定（顧客情報編集・顧客自動登録で共用） */
export function isValidEmail(value: string): boolean {
  return EMAIL_RE.test(value)
}

function normalizeEmailForComparison(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase()
}

/**
 * 同じメールアドレスを持つ他の顧客を返す（共有メールの注意表示用・Issue #109）。
 * 家族の共有メールを許容するためエラーにはせず、注意表示に使う。
 */
export function findDuplicateEmailCustomers(
  email: string,
  currentId: string,
  others: Customer[]
): Customer[] {
  const normalized = normalizeEmailForComparison(email)
  if (!normalized || !isValidEmail(normalized)) return []
  return others.filter(
    (c) =>
      c.id !== currentId &&
      !c.mergedIntoCustomerId &&
      normalizeEmailForComparison(c.email || '') === normalized
  )
}

const LABEL: Record<EditableCustomerField, string> = {
  lastName: '姓（漢字）',
  firstName: '名（漢字）',
  lastNameKana: '姓（カナ）',
  firstNameKana: '名（カナ）',
  phone: '電話番号',
  email: 'メールアドレス',
  hasCCard: 'Cカードの有無',
  cCardType: 'Cカード種別',
  totalDives: '総ダイビング本数',
  healthNotes: '備考・アレルギー',
  guideNotes: 'ガイドメモ',
  birthDate: '生年月日',
  gender: '性別',
  postalCode: '郵便番号',
  address: '住所',
  emergencyName: '緊急連絡先氏名',
  emergencyRelation: '続柄',
  emergencyPhone: '緊急連絡先電話番号',
}

/** body から編集可能な列だけを取り出す（型・前後空白も整える） */
export function pickEditableFields(body: Record<string, unknown>): Partial<Customer> {
  const delta: Record<string, unknown> = {}
  for (const key of EDITABLE_CUSTOMER_FIELDS) {
    if (!(key in body)) continue
    const value = body[key]
    if (key === 'hasCCard') delta[key] = value === true || value === 'true'
    else if (key === 'totalDives') delta[key] = typeof value === 'number' ? value : Number(value)
    else if (key === 'postalCode' && typeof value === 'string') delta[key] = normalizePostalCode(value)
    else if (key === 'birthDate' && typeof value === 'string') delta[key] = normalizeBirthDateInput(value)
    else delta[key] = typeof value === 'string' ? value.trim() : value
  }
  return delta as Partial<Customer>
}

function required(errors: CustomerFieldErrors, field: EditableCustomerField, value: string) {
  if (!value) {
    errors[field] = `${LABEL[field]}は必須です。`
    return false
  }
  return true
}

function maxLength(
  errors: CustomerFieldErrors,
  field: EditableCustomerField,
  value: string,
  max: number
) {
  if (value.length > max) errors[field] = `${LABEL[field]}は${max}文字以内で入力してください。`
}

/**
 * 顧客情報の更新内容を検証する。
 * delta に含まれる列だけを対象にするため、ガイドメモのみの保存でも他項目の欠落で弾かれない。
 *
 * @param delta   更新内容（pickEditableFields 済み）
 * @param current 更新前の顧客（Cカード有無などの相関チェックに使う）
 * @param others  自分以外の全顧客（メールアドレスの重複判定に使う）
 */
export function validateCustomerUpdate(
  delta: Partial<Customer>,
  current: Customer,
  others: Customer[] = [],
  now: Date = new Date()
): CustomerFieldErrors {
  const errors: CustomerFieldErrors = {}
  const merged = { ...current, ...delta }

  for (const field of ['lastName', 'firstName'] as const) {
    if (delta[field] === undefined) continue
    if (required(errors, field, delta[field] as string)) maxLength(errors, field, delta[field] as string, 50)
  }

  for (const field of ['lastNameKana', 'firstNameKana'] as const) {
    const value = delta[field]
    if (value === undefined) continue
    if (!required(errors, field, value)) continue
    if (!KANA_RE.test(value)) errors[field] = `${LABEL[field]}は全角カタカナで入力してください。`
    else maxLength(errors, field, value, 50)
  }

  if (delta.phone !== undefined) {
    const digits = delta.phone.replace(/-/g, '')
    if (required(errors, 'phone', delta.phone)) {
      if (!PHONE_RE.test(delta.phone) || digits.length < 10 || digits.length > 11) {
        errors.phone = '電話番号は数字とハイフンで10〜11桁で入力してください。'
      }
    }
  }

  // メールアドレスは共有メール（家族等）を許容するため重複エラーにはしない（docs/12・Issue #109）。
  // 空欄は既存データ互換のため許容し、形式チェックのみ行う。
  void others
  if (delta.email !== undefined && delta.email !== '') {
    if (!isValidEmail(delta.email)) {
      errors.email = 'メールアドレスの形式が正しくありません。'
    }
  }

  if (delta.cCardType !== undefined || delta.hasCCard !== undefined) {
    if (merged.hasCCard) {
      if (!merged.cCardType) errors.cCardType = 'Cカード種別を選択してください。'
      else if (!C_CARD_TYPES.includes(merged.cCardType as (typeof C_CARD_TYPES)[number])) {
        errors.cCardType = `Cカード種別は ${C_CARD_TYPES.join('／')} から選択してください。`
      }
    }
  }

  if (delta.totalDives !== undefined && delta.totalDives !== null) {
    if (!Number.isFinite(delta.totalDives) || !Number.isInteger(delta.totalDives)) {
      errors.totalDives = '総ダイビング本数は整数で入力してください。'
    } else if (delta.totalDives < 0 || delta.totalDives > 99999) {
      errors.totalDives = '総ダイビング本数は0〜99999の範囲で入力してください。'
    }
  }

  if (delta.healthNotes !== undefined) maxLength(errors, 'healthNotes', delta.healthNotes, 1000)
  if (delta.guideNotes !== undefined) maxLength(errors, 'guideNotes', delta.guideNotes, 1000)

  // 以下は任意項目。空欄は「未登録」として許容し、入力がある場合だけ形式を確かめる
  if (delta.birthDate) {
    const normalized = normalizeVisitDate(delta.birthDate)
    if (!normalized) errors.birthDate = '生年月日は正しい日付で入力してください。'
    else if (normalized > todayInTokyo(now) || normalized < '1900-01-01') {
      errors.birthDate = '生年月日は1900年以降、今日までの日付で入力してください。'
    }
  }
  if (delta.gender !== undefined && !GENDER_VALUES.includes(delta.gender)) {
    errors.gender = '性別は選択肢から選んでください。'
  }
  if (delta.postalCode && !POSTAL_RE.test(delta.postalCode)) {
    errors.postalCode = '郵便番号は7桁（000-0000）で入力してください。'
  }
  if (delta.address !== undefined) maxLength(errors, 'address', delta.address, 200)
  if (delta.emergencyName !== undefined) maxLength(errors, 'emergencyName', delta.emergencyName, 50)
  if (delta.emergencyRelation !== undefined) maxLength(errors, 'emergencyRelation', delta.emergencyRelation, 20)
  if (delta.emergencyPhone) {
    const digits = delta.emergencyPhone.replace(/-/g, '')
    if (!PHONE_RE.test(delta.emergencyPhone) || digits.length < 10 || digits.length > 11) {
      errors.emergencyPhone = '緊急連絡先電話番号は数字とハイフンで10〜11桁で入力してください。'
    }
  }

  return errors
}

/** 今日の日付（YYYY-MM-DD、日本時間） */
function todayInTokyo(now: Date): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(now)
}
