/**
 * スタッフによる顧客の手動新規登録（Issue #141、サーバー／クライアント共用）。
 *
 * 問診票を経由しない顧客（電話予約・紙の問診・既存台帳の移行など）を台帳に追加する。
 * 受け取る列は許可リストで絞り、顧客ID・来店回数・統合関連などの自動項目はサーバーが決める。
 * 問診で後から補える項目は任意とし、必須は「氏名」と「電話番号かメールアドレスのどちらか」に留める。
 */

import type { Customer } from '@/types'
import { C_CARD_TYPES, isValidEmail } from './customerValidation'
import { normalizeBirthDate, type MatchSource } from './customerMatching'

/** 手動登録で受け付ける列。ここに無いキー（id・visitCount・mergedIntoCustomerId など）は無視する */
export const NEW_CUSTOMER_FIELDS = [
  'lastName',
  'firstName',
  'lastNameKana',
  'firstNameKana',
  'birthDate',
  'gender',
  'phone',
  'email',
  'postalCode',
  'address',
  'emergencyName',
  'emergencyRelation',
  'emergencyPhone',
  'hasCCard',
  'cCardType',
  'totalDives',
  'healthNotes',
  'guideNotes',
] as const

export type NewCustomerField = (typeof NEW_CUSTOMER_FIELDS)[number]

/** 登録フォームの入力値（API の受け取り形式も同じ） */
export interface NewCustomerInput {
  lastName: string
  firstName: string
  lastNameKana: string
  firstNameKana: string
  birthDate: string
  gender: '' | 'male' | 'female' | 'other' | 'unanswered'
  phone: string
  email: string
  postalCode: string
  address: string
  emergencyName: string
  emergencyRelation: string
  emergencyPhone: string
  hasCCard: boolean
  cCardType: string
  totalDives: number | null
  healthNotes: string
  guideNotes: string
}

export type NewCustomerFieldErrors = Partial<Record<NewCustomerField, string>>

export const GENDER_OPTIONS = [
  { value: 'male', label: '男性' },
  { value: 'female', label: '女性' },
  { value: 'other', label: 'その他' },
  { value: 'unanswered', label: '回答しない' },
] as const

export const EMPTY_NEW_CUSTOMER: NewCustomerInput = {
  lastName: '',
  firstName: '',
  lastNameKana: '',
  firstNameKana: '',
  birthDate: '',
  gender: '',
  phone: '',
  email: '',
  postalCode: '',
  address: '',
  emergencyName: '',
  emergencyRelation: '',
  emergencyPhone: '',
  hasCCard: false,
  cCardType: '',
  totalDives: null,
  healthNotes: '',
  guideNotes: '',
}

const KANA_RE = /^[ァ-ヶー・　\s]+$/
const PHONE_RE = /^[0-9-]+$/
const POSTAL_RE = /^\d{3}-?\d{4}$/
const GENDERS = GENDER_OPTIONS.map((option) => option.value) as readonly string[]

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function totalDivesValue(value: unknown): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return value
  const raw = text(value)
  return raw === '' ? null : Number(raw)
}

/** body から手動登録で受け付ける列だけを取り出し、型と前後空白を整える */
export function pickNewCustomerFields(body: Record<string, unknown>): NewCustomerInput {
  const gender = text(body.gender)
  const hasCCard = body.hasCCard === true || body.hasCCard === 'true'
  return {
    lastName: text(body.lastName),
    firstName: text(body.firstName),
    lastNameKana: text(body.lastNameKana),
    firstNameKana: text(body.firstNameKana),
    birthDate: text(body.birthDate),
    // 選択肢外の値はそのまま残し、validateNewCustomer でエラーにする
    gender: gender as NewCustomerInput['gender'],
    phone: text(body.phone),
    email: text(body.email),
    postalCode: text(body.postalCode),
    address: text(body.address),
    emergencyName: text(body.emergencyName),
    emergencyRelation: text(body.emergencyRelation),
    emergencyPhone: text(body.emergencyPhone),
    hasCCard,
    // Cカードなしの場合は種別・本数を残さない
    cCardType: hasCCard ? text(body.cCardType) : '',
    totalDives: hasCCard ? totalDivesValue(body.totalDives) : null,
    healthNotes: text(body.healthNotes),
    guideNotes: text(body.guideNotes),
  }
}

function maxLength(errors: NewCustomerFieldErrors, field: NewCustomerField, value: string, max: number, label: string) {
  if (value.length > max) errors[field] = `${label}は${max}文字以内で入力してください。`
}

function validatePhone(errors: NewCustomerFieldErrors, field: 'phone' | 'emergencyPhone', value: string, label: string) {
  if (!value) return
  const digits = value.replace(/-/g, '')
  if (!PHONE_RE.test(value) || digits.length < 10 || digits.length > 11) {
    errors[field] = `${label}は数字とハイフンで10〜11桁で入力してください。`
  }
}

/** 今日の日付（YYYY-MM-DD、日本時間） */
function todayInTokyo(now: Date): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(now)
}

/**
 * 手動登録の入力を検証する。
 * @returns 列名 → エラーメッセージ。空オブジェクトなら登録可。
 */
export function validateNewCustomer(
  input: NewCustomerInput,
  now: Date = new Date()
): NewCustomerFieldErrors {
  const errors: NewCustomerFieldErrors = {}

  if (!input.lastName) errors.lastName = '姓（漢字）は必須です。'
  else maxLength(errors, 'lastName', input.lastName, 50, '姓（漢字）')
  if (!input.firstName) errors.firstName = '名（漢字）は必須です。'
  else maxLength(errors, 'firstName', input.firstName, 50, '名（漢字）')

  for (const [field, label] of [['lastNameKana', '姓（カナ）'], ['firstNameKana', '名（カナ）']] as const) {
    const value = input[field]
    if (!value) continue
    if (!KANA_RE.test(value)) errors[field] = `${label}は全角カタカナで入力してください。`
    else maxLength(errors, field, value, 50, label)
  }

  if (!input.phone && !input.email) {
    errors.phone = '電話番号かメールアドレスのどちらかを入力してください。'
    errors.email = '電話番号かメールアドレスのどちらかを入力してください。'
  }
  validatePhone(errors, 'phone', input.phone, '電話番号')
  if (input.email && !isValidEmail(input.email)) {
    errors.email = 'メールアドレスの形式が正しくありません。'
  }

  if (input.birthDate) {
    const normalized = normalizeBirthDate(input.birthDate)
    if (!normalized) errors.birthDate = '生年月日は正しい日付で入力してください。'
    else if (normalized > todayInTokyo(now) || normalized < '1900-01-01') {
      errors.birthDate = '生年月日は1900年以降、今日までの日付で入力してください。'
    }
  }

  if (input.gender && !GENDERS.includes(input.gender)) {
    errors.gender = '性別は選択肢から選んでください。'
  }

  if (input.postalCode && !POSTAL_RE.test(input.postalCode)) {
    errors.postalCode = '郵便番号は「000-0000」の形式で入力してください。'
  }
  maxLength(errors, 'address', input.address, 200, '住所')
  maxLength(errors, 'emergencyName', input.emergencyName, 50, '緊急連絡先氏名')
  maxLength(errors, 'emergencyRelation', input.emergencyRelation, 20, '続柄')
  validatePhone(errors, 'emergencyPhone', input.emergencyPhone, '緊急連絡先電話番号')

  if (input.hasCCard) {
    if (!input.cCardType) errors.cCardType = 'Cカード種別を選択してください。'
    else if (!C_CARD_TYPES.includes(input.cCardType as (typeof C_CARD_TYPES)[number])) {
      errors.cCardType = `Cカード種別は ${C_CARD_TYPES.join('／')} から選択してください。`
    }
  }
  if (input.totalDives !== null) {
    if (!Number.isFinite(input.totalDives) || !Number.isInteger(input.totalDives)) {
      errors.totalDives = '総ダイビング本数は整数で入力してください。'
    } else if (input.totalDives < 0 || input.totalDives > 99999) {
      errors.totalDives = '総ダイビング本数は0〜99999の範囲で入力してください。'
    }
  }

  maxLength(errors, 'healthNotes', input.healthNotes, 1000, '備考・アレルギー')
  maxLength(errors, 'guideNotes', input.guideNotes, 1000, 'ガイドメモ')

  return errors
}

/** 既存顧客との照合（findCustomerCandidates）に渡す形にする */
export function newCustomerMatchSource(input: NewCustomerInput): MatchSource {
  return {
    lastName: input.lastName,
    firstName: input.firstName,
    lastNameKana: input.lastNameKana,
    firstNameKana: input.firstNameKana,
    birthDate: input.birthDate,
    phone: input.phone,
    email: input.email,
    address: input.address,
    postalCode: input.postalCode,
    emergencyName: input.emergencyName,
    emergencyPhone: input.emergencyPhone,
  }
}

/**
 * 検証済みの入力から台帳の行を作る。
 * 来店回数・最終来店日は当日受付（名簿追加）で記録するため 0／空で始める（Issue #96）。
 */
export function buildNewCustomer(input: NewCustomerInput, id: string, now: string): Customer {
  return {
    id,
    lastName: input.lastName,
    firstName: input.firstName,
    lastNameKana: input.lastNameKana,
    firstNameKana: input.firstNameKana,
    birthDate: input.birthDate ? normalizeBirthDate(input.birthDate) : '',
    ...(input.gender ? { gender: input.gender } : {}),
    phone: input.phone,
    email: input.email,
    postalCode: input.postalCode,
    address: input.address,
    emergencyName: input.emergencyName,
    emergencyRelation: input.emergencyRelation,
    emergencyPhone: input.emergencyPhone,
    hasCCard: input.hasCCard,
    cCardType: input.hasCCard ? input.cCardType : '',
    cCardOrg: '',
    totalDives: input.hasCCard ? input.totalDives : null,
    healthNotes: input.healthNotes,
    guideNotes: input.guideNotes,
    dmConsent: '',
    visitCount: 0,
    lastVisit: '',
    countedReservationIds: '[]',
    registeredAt: now,
    updatedAt: now,
  }
}
