/**
 * 顧客の名寄せ（同一人物の判定）ルール（Issue #95）。
 * 仕様は docs/12_顧客照合と台帳更新ルール.md を正とする。
 *
 * 保存方式（JSON / Sheets / PostgreSQL）や送信経路（公開問診 / スタッフ代理入力）に関係なく、
 * 既存顧客との照合はすべてこの関数で判定する。サーバー専用モジュールを import しないため、
 * 受付画面で本人確認の候補を並べる用途にもそのまま使える。
 */
import type { Customer, QuestionnaireData, Reservation } from '@/types'
import { normalizeVisitDate } from './customerLedger'

/**
 * 新規顧客登録の途中であることを示す確認メモの先頭（JSON / Sheets）。
 * 顧客IDを先に問診へ記録してから台帳へ追加するため、途中で失敗した問診をこの印で見分けて再開する。
 */
export const PENDING_NEW_CUSTOMER_NOTE = '新規顧客として登録中'

/** 生年月日：「1990/1/1」「1990年1月1日」なども YYYY-MM-DD にそろえる。読めない値は空文字 */
export function normalizeBirthDate(value: unknown): string {
  return normalizeVisitDate(value)
}

/** 照合に使う問診の項目 */
export type MatchSource = Pick<
  QuestionnaireData,
  'lastName' | 'firstName' | 'lastNameKana' | 'firstNameKana' | 'birthDate' | 'phone'
> &
  Partial<Pick<QuestionnaireData, 'email' | 'address' | 'postalCode' | 'emergencyName' | 'emergencyPhone'>>

/** 顧客ごとに一致した項目 */
export type MatchReason = 'email' | 'phone' | 'name' | 'kana' | 'birthDate'

export interface MatchCandidate {
  customer: Customer
  reasons: MatchReason[]
}

/**
 * スタッフ確認が必要な理由。
 * - duplicateLedger: 同一人物と判定できる顧客が台帳に複数いる（台帳側が重複している）
 * - contactChanged: 氏名と生年月日は一致するが、メールアドレスが台帳と異なる
 * - partialMatch: メール・電話番号と氏名などが一部だけ一致する
 * - sharedContact: メール・電話番号だけが一致し、氏名も生年月日も違う（家族の共有連絡先など）
 */
export type ReviewReason = 'duplicateLedger' | 'contactChanged' | 'partialMatch' | 'sharedContact'

/** 自動紐付けした顧客と問診で値が違った台帳項目 */
export type ProfileChange = 'name' | 'phone' | 'address' | 'emergencyContact'

export type CustomerMatch =
  | { kind: 'new' }
  | { kind: 'auto'; customer: Customer; reasons: MatchReason[]; profileChanges: ProfileChange[] }
  | { kind: 'review'; reason: ReviewReason; candidates: MatchCandidate[] }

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

function normalizeAddress(value: unknown): string {
  return text(value).normalize('NFKC').replace(/[\s\-‐‑‒–—ー−]/g, '')
}

function sameNonEmpty(a: string, b: string): boolean {
  return a !== '' && a === b
}

/** 1人の顧客について一致した項目を列挙する */
export function matchReasons(customer: Customer, source: MatchSource): MatchReason[] {
  const reasons: MatchReason[] = []
  if (sameNonEmpty(normalizeEmail(customer.email), normalizeEmail(source.email))) reasons.push('email')
  if (sameNonEmpty(normalizePhoneNumber(customer.phone), normalizePhoneNumber(source.phone))) reasons.push('phone')
  if (sameNonEmpty(normalizeName(customer.lastName, customer.firstName), normalizeName(source.lastName, source.firstName))) {
    reasons.push('name')
  }
  if (sameNonEmpty(
    normalizeKana(customer.lastNameKana, customer.firstNameKana),
    normalizeKana(source.lastNameKana, source.firstNameKana),
  )) {
    reasons.push('kana')
  }
  if (sameNonEmpty(normalizeBirthDate(customer.birthDate), normalizeBirthDate(source.birthDate))) reasons.push('birthDate')
  return reasons
}

/** 氏名（漢字またはカナ）と生年月日が一致する＝同じ人物の可能性が高い */
function isSamePerson(reasons: MatchReason[]): boolean {
  return reasons.includes('birthDate') && (reasons.includes('name') || reasons.includes('kana'))
}

/**
 * 問診に記録した顧客IDの行が、この問診の人のものか（Issue #115）。
 * 台帳への追加に失敗した番号が別の人の行になっていることがあるため、
 * この問診から作った行か、氏名と生年月日が一致する場合だけ true。
 */
export function isCustomerOfQuestionnaire(
  customer: Customer,
  questionnaire: MatchSource & Pick<QuestionnaireData, 'submittedAt'>,
): boolean {
  const createdFromThis = Boolean(customer.registeredAt) && customer.registeredAt === questionnaire.submittedAt
  return createdFromThis || isSamePerson(matchReasons(customer, questionnaire))
}

/** 記録した顧客IDが別の人の行だったときの、本人確認のメモ */
export function takenCustomerIdNote(customerId: string): string {
  return `記録していた顧客ID ${customerId} は別の方の情報のため、反映していません。本人確認後に反映先を選んでください。`
}

function isContactMatch(reasons: MatchReason[]): boolean {
  return reasons.includes('email') || reasons.includes('phone')
}

/** 自動紐付けの条件：メールアドレス＋生年月日＋氏名（漢字またはカナ）の3点一致 */
function isStrongMatch(reasons: MatchReason[]): boolean {
  return reasons.includes('email') && isSamePerson(reasons)
}

const REASON_ORDER: MatchReason[] = ['email', 'birthDate', 'name', 'kana', 'phone']

function candidateScore(reasons: MatchReason[]): number {
  return (isStrongMatch(reasons) ? 100 : 0) + (isSamePerson(reasons) ? 50 : 0) +
    reasons.reduce((sum, reason) => sum + (REASON_ORDER.length - REASON_ORDER.indexOf(reason)), 0)
}

/**
 * 台帳の全顧客から、問診の送信者と同一人物の可能性がある顧客を探す。
 * 候補：メールか電話番号が一致する、または氏名（漢字かカナ）と生年月日が一致する顧客。
 * 一致度の高い順に並べる。
 */
export function findCustomerCandidates(customers: Customer[], source: MatchSource): MatchCandidate[] {
  return customers
    .filter((customer) => !customer.mergedIntoCustomerId)
    .map((customer) => ({ customer, reasons: matchReasons(customer, source) }))
    .filter(({ reasons }) => isContactMatch(reasons) || isSamePerson(reasons))
    .sort((a, b) => candidateScore(b.reasons) - candidateScore(a.reasons) || a.customer.id.localeCompare(b.customer.id))
}

/** 自動紐付けした顧客と問診で、台帳の正本を書き換えることになる項目の差分 */
export function profileChanges(customer: Customer, source: MatchSource): ProfileChange[] {
  const changes: ProfileChange[] = []
  const differs = (a: string, b: string) => a !== '' && b !== '' && a !== b
  if (
    differs(normalizeName(customer.lastName, customer.firstName), normalizeName(source.lastName, source.firstName)) ||
    differs(normalizeKana(customer.lastNameKana, customer.firstNameKana), normalizeKana(source.lastNameKana, source.firstNameKana))
  ) {
    changes.push('name')
  }
  if (differs(normalizePhoneNumber(customer.phone), normalizePhoneNumber(source.phone))) changes.push('phone')
  if (
    differs(normalizeAddress(customer.address), normalizeAddress(source.address)) ||
    differs(text(customer.postalCode).replace(/\D/g, ''), text(source.postalCode).replace(/\D/g, ''))
  ) {
    changes.push('address')
  }
  if (
    differs(normalizeName(customer.emergencyName), normalizeName(source.emergencyName)) ||
    differs(normalizePhoneNumber(customer.emergencyPhone), normalizePhoneNumber(source.emergencyPhone))
  ) {
    changes.push('emergencyContact')
  }
  return changes
}

/**
 * 問診の送信者を既存顧客と照合する。
 * - 候補なし → new（新規顧客として登録してよい）
 * - 3点一致（メール＋生年月日＋氏名）の顧客がちょうど1人 → auto（自動で紐付けてよい）
 * - それ以外の一致 → review（スタッフの本人確認が必要）
 */
export function matchCustomer(customers: Customer[], source: MatchSource): CustomerMatch {
  const candidates = findCustomerCandidates(customers, source)
  if (candidates.length === 0) return { kind: 'new' }

  const strong = candidates.filter(({ reasons }) => isStrongMatch(reasons))
  if (strong.length === 1) {
    const [{ customer, reasons }] = strong
    return { kind: 'auto', customer, reasons, profileChanges: profileChanges(customer, source) }
  }
  if (strong.length > 1) return { kind: 'review', reason: 'duplicateLedger', candidates }
  if (candidates.some(({ reasons }) => isSamePerson(reasons))) {
    return { kind: 'review', reason: 'contactChanged', candidates }
  }
  if (candidates.some(({ reasons }) => reasons.includes('name') || reasons.includes('kana') || reasons.includes('birthDate'))) {
    return { kind: 'review', reason: 'partialMatch', candidates }
  }
  return { kind: 'review', reason: 'sharedContact', candidates }
}

const REASON_LABEL: Record<MatchReason, string> = {
  email: 'メール',
  phone: '電話番号',
  name: '氏名',
  kana: 'フリガナ',
  birthDate: '生年月日',
}

const CHANGE_LABEL: Record<ProfileChange, string> = {
  name: '氏名',
  phone: '電話番号',
  address: '住所',
  emergencyContact: '緊急連絡先',
}

/** 候補の一致項目を画面表示用に整形する（例：「メール・生年月日・氏名が一致」） */
export function describeReasons(reasons: MatchReason[]): string {
  return `${reasons.map((reason) => REASON_LABEL[reason]).join('・')}が一致`
}

const REVIEW_MESSAGE: Record<ReviewReason, string> = {
  duplicateLedger: '同一人物と思われる顧客が台帳に複数あります。本人確認のうえ反映先を選び、重複している顧客は統合してください。',
  contactChanged: '氏名と生年月日が一致する顧客がいますが、メールアドレスが異なります。本人確認のうえ反映先を選んでください。',
  partialMatch: '連絡先や氏名の一部が一致する顧客がいます。本人確認のうえ反映先を選ぶか、新規顧客として登録してください。',
  sharedContact: '連絡先だけが一致する顧客がいます（家族の共有連絡先の可能性）。別人であれば新規顧客として登録してください。',
}

/** スタッフ確認が必要になった理由と候補を、問診票の確認メモに残す文面にする */
export function reviewNote(match: Extract<CustomerMatch, { kind: 'review' }>): string {
  const candidates = match.candidates
    .slice(0, 5)
    .map(({ customer, reasons }) => `${customer.id}（${describeReasons(reasons)}）`)
    .join('、')
  return `${REVIEW_MESSAGE[match.reason]} 候補：${candidates}`
}

function profileChangeNotePrefix(customerId: string): string {
  return `顧客 ${customerId} に自動で紐付けました。`
}

/** 自動紐付けしたが台帳と内容が違ったときの確認メモ */
export function profileChangeNote(customerId: string, changes: ProfileChange[]): string {
  return `${profileChangeNotePrefix(customerId)}${changes.map((change) => CHANGE_LABEL[change]).join('・')}が台帳と異なります。本人確認のうえ「顧客台帳へ反映」してください。`
}

/**
 * 3点一致で自動紐付けし、連絡先などが台帳と違うだけで要対応になっている問診か（profileChangeNote の問診）。
 * 本人は照合ルールで決まっていて、スタッフが確認するのは台帳の連絡先を更新するかどうかだけ。
 * 来店回数はこの問診でも受付時に加算する（Issue #96）。
 */
export function isAutoLinkedProfileReview(
  questionnaire: { customerId?: string; staffReviewStatus?: string; staffReviewNotes?: string },
): boolean {
  return Boolean(
    questionnaire.customerId &&
    questionnaire.staffReviewStatus === '要対応' &&
    questionnaire.staffReviewNotes?.startsWith(profileChangeNotePrefix(questionnaire.customerId)),
  )
}

export function autoLinkNote(customerId: string): string {
  return `メール・生年月日・氏名が一致したため、顧客 ${customerId} に自動で紐付けました。`
}

/**
 * 予約名の比べ方の候補：そのままの形と、末尾の敬称（様・さま・殿）を除いた形（Issue #112）。
 * 敬称と同じ文字で終わる本名もあるため、そのままの形も残す。
 */
function guestNameVariants(guestName: unknown): string[] {
  const name = text(guestName).normalize('NFKC')
  const withoutHonorific = name.replace(/(様|さま|殿)$/, '')
  return withoutHonorific === name ? [name] : [name, withoutHonorific]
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
  const name = normalizeName(source.lastName, source.firstName)
  const kana = normalizeKana(source.lastNameKana, source.firstNameKana)
  return guestNameVariants(reservation.guestName).some((guestName) =>
    sameNonEmpty(normalizeName(guestName), name) || sameNonEmpty(normalizeKana(guestName), kana))
}
