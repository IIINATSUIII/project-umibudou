/**
 * 顧客自動登録の補助（サーバーサイド専用のロジック）
 * 詳細設計書 4-4「顧客自動登録」／5-3-1 顧客台帳（Customers）に対応する。
 *
 * 台帳への反映内容は customerLedger.ts が正（docs/12_顧客照合と台帳更新ルール.md）。
 * ここには必須項目の検証・顧客IDの採番・既存顧客の検索を置く。
 */

import type { Customer, QuestionnaireData } from '@/types'
import { isValidEmail } from './customerValidation'
import { randomUUID } from 'crypto'

/** 顧客自動登録に使う入力（問診票の送信内容のうち必要な列だけ） */
export type CustomerSource = Pick<
  QuestionnaireData,
  | 'lastName' | 'firstName' | 'lastNameKana' | 'firstNameKana'
  | 'birthDate' | 'gender' | 'address' | 'phone' | 'email'
  | 'emergencyName' | 'emergencyRelation' | 'emergencyPhone'
  | 'hasCCard' | 'cCardType' | 'cCardOrg' | 'lastDiveDate' | 'totalDives'
  | 'heartDisease' | 'respiratoryDisease' | 'earDisease' | 'epilepsy'
  | 'diabetes' | 'hypertension' | 'lastDivePeriod' | 'medication' | 'medicationName' | 'latexAllergy'
>

/**
 * 顧客台帳の行を生成するために欠けてはいけない列（詳細設計書 4-4 末尾）。
 * SC-05 側でも必須にしているため、ここで欠落していれば行を作らずエラーにする。
 * 緊急連絡先の「続柄」は SC-05 で任意入力のため対象外。
 */
export const CUSTOMER_KEY_FIELDS = [
  'email',
  'phone',
  'birthDate',
  'emergencyName',
  'emergencyPhone',
] as const

export type CustomerKeyField = (typeof CUSTOMER_KEY_FIELDS)[number]

const KEY_LABEL: Record<CustomerKeyField, string> = {
  email: 'メールアドレス',
  phone: '電話番号',
  birthDate: '生年月日',
  emergencyName: '緊急連絡先氏名',
  emergencyPhone: '緊急連絡先電話番号',
}


function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 電話番号の照合用に数字だけを取り出す（ハイフン有無の差を吸収する） */
export function normalizePhone(value: string): string {
  return text(value).replace(/\D/g, '')
}

/**
 * 顧客台帳の行を作れるだけの必須項目が揃っているか検証する。
 * @returns 列名 → エラーメッセージ。空オブジェクトなら登録可。
 */
export function validateCustomerKeys(
  source: Partial<CustomerSource>
): Partial<Record<CustomerKeyField, string>> {
  const errors: Partial<Record<CustomerKeyField, string>> = {}

  for (const field of CUSTOMER_KEY_FIELDS) {
    if (!text(source[field])) errors[field] = `${KEY_LABEL[field]}は必須です。`
  }
  if (!errors.email && !isValidEmail(text(source.email))) {
    errors.email = 'メールアドレスの形式が正しくありません。'
  }

  return errors
}

/** 新規IDはインスタンスに依存しないUUID。旧IDは変更しない。 */
export function nextCustomerId(_customers: Customer[]): string {
  return `C-${randomUUID()}`
}

/**
 * 既存顧客を探す。
 * メールアドレス（ユニークキー）で照合し、見つからなければ電話番号（副キー）で照合する。
 */
export function findExistingCustomer(
  customers: Customer[],
  source: Pick<CustomerSource, 'email' | 'phone'>
): Customer | undefined {
  const email = text(source.email).toLowerCase()
  if (email) {
    const hit = customers.find((c) => text(c.email).toLowerCase() === email)
    if (hit) return hit
  }

  const phone = normalizePhone(source.phone)
  if (phone) return customers.find((c) => normalizePhone(c.phone) === phone)

  return undefined
}
