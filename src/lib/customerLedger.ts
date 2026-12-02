/**
 * 顧客台帳の更新ルール（Issue #94）。
 * 仕様は docs/12_顧客照合と台帳更新ルール.md を正とする。
 *
 * 顧客台帳の項目を「誰が正本として持つか」で分類し、問診から台帳へ反映するときの
 * 差分をここだけで組み立てる。保存方式（JSON / Sheets / PostgreSQL）と経路
 * （公開問診・スタッフ代理入力・本人確認後の反映）はすべてこの関数を使う。
 */
import type { Customer, QuestionnaireData } from '@/types'

/** 本人のプロフィール。台帳が正本。問診からは空欄補完のみ、上書きはスタッフ操作（手修正・本人確認後の反映）だけ */
export const PROFILE_FIELDS = [
  'lastName', 'firstName', 'lastNameKana', 'firstNameKana', 'birthDate', 'gender',
  'phone', 'email', 'postalCode', 'address',
  'emergencyName', 'emergencyRelation', 'emergencyPhone',
] as const

/** 本人の最新の申告。最新の問診が正本で、紐付けのたびに上書きする */
export const DECLARATION_FIELDS = [
  'healthNotes', 'hasCCard', 'cCardType', 'cCardOrg', 'totalDives', 'lastDivePeriod',
] as const

/** スタッフだけが書く項目。問診からは一切変更しない */
export const STAFF_ONLY_FIELDS = ['guideNotes', 'dmConsent'] as const

/** システムが集計する項目。予約単位で一度だけ加算する */
export const SYSTEM_FIELDS = ['visitCount', 'lastVisit', 'countedReservationIds', 'countedQuestionnaireIds'] as const

type ProfileField = (typeof PROFILE_FIELDS)[number]

/** 問診の健康状態から、顧客台帳の「備考・アレルギー」に載せる要約を作る */
export function healthSummary(
  questionnaire: Partial<Pick<QuestionnaireData,
    'heartDisease' | 'highBloodPressure' | 'hypertension' | 'respiratoryDisease' | 'earDisease' |
    'epilepsy' | 'diabetes' | 'pregnant' | 'panicDisorder' | 'medication' | 'medicationName' | 'latexAllergy'>>,
): string {
  return [
    questionnaire.heartDisease && '心臓疾患',
    (questionnaire.highBloodPressure || questionnaire.hypertension) && '高血圧',
    questionnaire.respiratoryDisease && '呼吸器疾患',
    questionnaire.earDisease && '耳の疾患',
    questionnaire.epilepsy && 'てんかん',
    questionnaire.diabetes && '糖尿病',
    questionnaire.pregnant && '妊娠中',
    questionnaire.panicDisorder && 'パニック障害',
    questionnaire.medication && `服薬：${questionnaire.medicationName?.trim() || '薬剤名未記入'}`,
    questionnaire.latexAllergy && 'ラテックスアレルギー',
  ].filter(Boolean).join('、') || '特記なし'
}

function parseIds(value?: string): string[] {
  try {
    const ids: unknown = JSON.parse(value || '[]')
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/**
 * 来店回数を加算済みの予約ID一覧。
 * 旧版は問診IDを保存していたため、問診一覧から予約IDへ変換してから重複を除く。
 */
export function countedReservationIds(
  customer: Pick<Customer, 'countedReservationIds' | 'countedQuestionnaireIds'>,
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[] = [],
): string[] {
  const reservationByQuestionnaireId = new Map(questionnaires.map((q) => [q.id, q.reservationId] as const))
  const ids = [
    ...parseIds(customer.countedReservationIds),
    ...parseIds(customer.countedQuestionnaireIds),
  ].map((id) => reservationByQuestionnaireId.get(id) ?? id)
  return Array.from(new Set(ids))
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function lastDivePeriod(questionnaire: Pick<QuestionnaireData, 'lastDivePeriod' | 'lastDiveDate'>): string {
  return text(questionnaire.lastDivePeriod) || text(questionnaire.lastDiveDate)
}

function profileValue(questionnaire: QuestionnaireData, field: ProfileField): Customer[ProfileField] {
  if (field === 'gender') return questionnaire.gender
  return text(questionnaire[field])
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '' && value !== 'unanswered'
}

/** 問診の申告内容（健康・Cカード・経験） */
function declarationDelta(questionnaire: QuestionnaireData): Partial<Customer> {
  return {
    healthNotes: healthSummary(questionnaire),
    hasCCard: Boolean(questionnaire.hasCCard),
    cCardType: text(questionnaire.cCardType),
    cCardOrg: text(questionnaire.cCardOrg),
    totalDives: questionnaire.totalDives ?? null,
    lastDivePeriod: lastDivePeriod(questionnaire),
  }
}

/**
 * 最終来店日を YYYY-MM-DD にそろえる。Sheets の手入力や移行データの
 * 「2026/5/1」「2026年5月1日」「2026-05-01T09:00:00Z」も受け付け、読めない値は空文字にする。
 * 文字列のまま比べると「2026/05/01」が「2026-10-06」より新しいと判定されるため。
 */
export function normalizeVisitDate(value: unknown): string {
  const match = text(value)
    .normalize('NFKC')
    .match(/^(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?(?:$|[T\s])/)
  if (!match) return ''
  const [, year, month, day] = match
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  const parsed = new Date(`${date}T00:00:00.000Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : ''
}

/** 来店回数・最終来店日。同じ予約の問診で二度加算しない */
function visitDelta(
  customer: Customer,
  questionnaire: QuestionnaireData,
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[],
): Partial<Customer> {
  const counted = countedReservationIds(customer, questionnaires)
  const alreadyCounted = counted.includes(questionnaire.reservationId)
  const visitDate = questionnaire.submittedAt.slice(0, 10)
  const lastVisit = normalizeVisitDate(customer.lastVisit)
  return {
    visitCount: (Number(customer.visitCount) || 0) + (alreadyCounted ? 0 : 1),
    countedReservationIds: JSON.stringify(alreadyCounted ? counted : [...counted, questionnaire.reservationId]),
    lastVisit: lastVisit > visitDate ? lastVisit : visitDate,
  }
}

/**
 * この問診が台帳に反映済みの申告より新しいか。
 * 古い問診を後から本人確認したときに、新しい申告を巻き戻さないための判定。
 */
function isLatestDeclaration(customer: Customer, questionnaire: QuestionnaireData): boolean {
  return questionnaire.submittedAt.slice(0, 10) >= normalizeVisitDate(customer.lastVisit)
}

/** 問診から新規顧客の行を作る */
export function newCustomerFromQuestionnaire(questionnaire: QuestionnaireData, id: string): Customer {
  const profile = Object.fromEntries(
    PROFILE_FIELDS.map((field) => [field, profileValue(questionnaire, field)]),
  ) as Pick<Customer, ProfileField>
  return {
    id,
    ...profile,
    gender: questionnaire.gender,
    ...declarationDelta(questionnaire),
    visitCount: 1,
    lastVisit: questionnaire.submittedAt.slice(0, 10),
    countedReservationIds: JSON.stringify([questionnaire.reservationId]),
    guideNotes: '',
    dmConsent: '',
    registeredAt: questionnaire.submittedAt,
    updatedAt: questionnaire.submittedAt,
  } as Customer
}

/**
 * 自動紐付け（照合ルールで3点一致）したときの更新差分。
 * プロフィールは台帳が空欄の項目だけ補完し、スタッフが直した値や台帳と違う連絡先は上書きしない。
 */
export function autoLinkedCustomerUpdate(
  customer: Customer,
  questionnaire: QuestionnaireData,
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[] = [],
): Partial<Customer> {
  const delta: Partial<Customer> = {}
  for (const field of PROFILE_FIELDS) {
    const value = profileValue(questionnaire, field)
    if (!hasValue(customer[field]) && hasValue(value)) Object.assign(delta, { [field]: value })
  }
  if (isLatestDeclaration(customer, questionnaire)) Object.assign(delta, declarationDelta(questionnaire))
  return { ...delta, ...visitDelta(customer, questionnaire, questionnaires) }
}

/**
 * スタッフが本人確認して「顧客台帳へ反映」したときの更新差分。
 * スタッフ操作なのでプロフィールも問診の値で上書きする（問診側が空欄の項目は台帳の値を残す）。
 */
export function staffConfirmedCustomerUpdate(
  customer: Customer,
  questionnaire: QuestionnaireData,
  questionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[] = [],
): Partial<Customer> {
  const delta: Partial<Customer> = {}
  for (const field of PROFILE_FIELDS) {
    const value = profileValue(questionnaire, field)
    if (hasValue(value)) Object.assign(delta, { [field]: value })
  }
  if (isLatestDeclaration(customer, questionnaire)) Object.assign(delta, declarationDelta(questionnaire))
  return { ...delta, ...visitDelta(customer, questionnaire, questionnaires) }
}
