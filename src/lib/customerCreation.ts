/**
 * スタッフによる顧客の手動新規登録（Issue #141、サーバー／クライアント共用）。
 *
 * 問診票を経由しない顧客（電話予約・紙の問診・既存台帳の移行など）を台帳に追加する。
 * 受け取る列は顧客情報編集と同じ許可リスト（EDITABLE_CUSTOMER_FIELDS）で絞り、
 * 顧客ID・来店回数・統合関連などの自動項目はサーバーが決める。
 * 問診で後から補える項目は任意とし、必須は「氏名」と「電話番号かメールアドレスのどちらか」に留める。
 */

import type { Customer } from '@/types'
import {
  EDITABLE_CUSTOMER_FIELDS,
  pickEditableFields,
  validateCustomerUpdate,
  type CustomerFieldErrors,
  type CustomerGender,
  type EditableCustomerField,
} from './customerValidation'
import { matchReasons, type MatchCandidate, type MatchSource } from './customerMatching'

/** 手動登録で受け付ける列（顧客情報編集と同じ） */
export const NEW_CUSTOMER_FIELDS = EDITABLE_CUSTOMER_FIELDS

export type NewCustomerField = EditableCustomerField

/** 登録フォームの入力値（API の受け取り形式も同じ） */
export interface NewCustomerInput {
  lastName: string
  firstName: string
  lastNameKana: string
  firstNameKana: string
  birthDate: string
  gender: CustomerGender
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

export type NewCustomerFieldErrors = CustomerFieldErrors

export const EMPTY_NEW_CUSTOMER: NewCustomerInput = {
  lastName: '',
  firstName: '',
  lastNameKana: '',
  firstNameKana: '',
  birthDate: '',
  gender: 'undisclosed',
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

/** 検証用の空の顧客（相関チェックの基準にする） */
const BLANK_CUSTOMER: Customer = {
  id: '', lastName: '', firstName: '', lastNameKana: '', firstNameKana: '', phone: '', email: '',
  lastVisit: '', visitCount: 0, hasCCard: false, cCardType: '', totalDives: null, healthNotes: '', guideNotes: '',
}

/** body から手動登録で受け付ける列だけを取り出し、型・前後空白・表記（郵便番号・生年月日）を整える */
export function pickNewCustomerFields(body: Record<string, unknown>): NewCustomerInput {
  const picked = pickEditableFields(body)
  const hasCCard = picked.hasCCard === true
  const totalDivesRaw = body.totalDives
  const totalDives =
    totalDivesRaw === null || totalDivesRaw === undefined || (typeof totalDivesRaw === 'string' && totalDivesRaw.trim() === '')
      ? null
      : (picked.totalDives ?? null)
  const str = (key: keyof NewCustomerInput) => {
    const value = picked[key as keyof Customer]
    return typeof value === 'string' ? value : ''
  }
  return {
    lastName: str('lastName'),
    firstName: str('firstName'),
    lastNameKana: str('lastNameKana'),
    firstNameKana: str('firstNameKana'),
    birthDate: str('birthDate'),
    // 未選択は「未入力」にそろえる。選択肢外の値は残して検証でエラーにする
    gender: (str('gender') || 'undisclosed') as CustomerGender,
    phone: str('phone'),
    email: str('email'),
    postalCode: str('postalCode'),
    address: str('address'),
    emergencyName: str('emergencyName'),
    emergencyRelation: str('emergencyRelation'),
    emergencyPhone: str('emergencyPhone'),
    hasCCard,
    // Cカードなしの場合は種別・本数を残さない
    cCardType: hasCCard ? str('cCardType') : '',
    totalDives: hasCCard ? totalDives : null,
    healthNotes: str('healthNotes'),
    guideNotes: str('guideNotes'),
  }
}

/**
 * 手動登録の入力を検証する。形式の判定は顧客情報編集（validateCustomerUpdate）と共通。
 * カナ・電話番号は編集では必須だが、手動登録では空欄を許す（電話かメールのどちらかは必須）。
 * @returns 列名 → エラーメッセージ。空オブジェクトなら登録可。
 */
export function validateNewCustomer(
  input: NewCustomerInput,
  now: Date = new Date()
): NewCustomerFieldErrors {
  const optionalBlank = (['lastNameKana', 'firstNameKana', 'phone'] as const).filter((field) => !input[field])
  const delta: Partial<Customer> = { ...input }
  for (const field of optionalBlank) delete delta[field]

  const errors = validateCustomerUpdate(delta, BLANK_CUSTOMER, [], now)
  if (!input.phone && !input.email) {
    errors.phone = '電話番号かメールアドレスのどちらかを入力してください。'
    errors.email = '電話番号かメールアドレスのどちらかを入力してください。'
  }
  return errors
}

/** 既存顧客との照合に渡す形にする */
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
 * 手動登録の前に確認してもらう既存顧客を探す。
 * 問診の照合（findCustomerCandidates）は「連絡先」か「氏名＋生年月日」の一致だけを候補にするが、
 * 手動登録は生年月日が任意で、電話番号が変わった常連さんを新しい番号で登録しがちなので、
 * 氏名（漢字かカナ）だけの一致も候補に含める。自動紐付けのルールは変えない。
 */
export function findRegistrationCandidates(customers: Customer[], input: NewCustomerInput): MatchCandidate[] {
  const source = newCustomerMatchSource(input)
  return customers
    .filter((customer) => !customer.mergedIntoCustomerId)
    .map((customer) => ({ customer, reasons: matchReasons(customer, source) }))
    .filter(({ reasons }) => reasons.some((reason) => reason !== 'birthDate'))
    .sort((a, b) => b.reasons.length - a.reasons.length || a.customer.id.localeCompare(b.customer.id))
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
    birthDate: input.birthDate,
    gender: input.gender,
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
