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

/** システムが集計する項目。問診では変えず、当日受付（名簿追加）で予約単位に一度だけ加算する（lib/visitCount、docs/13） */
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

/**
 * 台帳・問診の値が「入力あり」か。性別の unanswered（回答しない）と undisclosed（未入力。
 * 手動登録の既定値・PostgreSQL の列の既定値）は空欄として扱い、問診の回答で補完できるようにする。
 */
function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '' && value !== 'unanswered' && value !== 'undisclosed'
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

/** 「最新の申告」の判定に使う、顧客に紐付いた問診の情報 */
export type LinkedQuestionnaire = Pick<QuestionnaireData, 'id' | 'customerId' | 'submittedAt'>

/**
 * この問診が、同じ顧客に紐付いたほかの問診より新しいか。
 * 古い問診を後から本人確認したときに、新しい申告を巻き戻さないための判定。
 * 最終来店日は受付したダイビング日（Issue #96）で、申告の新しさの基準にはならないため、問診の送信日時どうしで比べる。
 */
function isLatestDeclaration(
  customer: Customer,
  questionnaire: QuestionnaireData,
  linked: LinkedQuestionnaire[],
): boolean {
  return !linked.some((other) =>
    other.id !== questionnaire.id &&
    other.customerId === customer.id &&
    other.submittedAt > questionnaire.submittedAt)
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
    // 来店回数・最終来店日は当日受付（名簿追加）で記録する（Issue #96）
    visitCount: 0,
    lastVisit: '',
    countedReservationIds: '[]',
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
  linked: LinkedQuestionnaire[] = [],
): Partial<Customer> {
  const delta: Partial<Customer> = {}
  for (const field of PROFILE_FIELDS) {
    const value = profileValue(questionnaire, field)
    if (!hasValue(customer[field]) && hasValue(value)) Object.assign(delta, { [field]: value })
  }
  if (isLatestDeclaration(customer, questionnaire, linked)) Object.assign(delta, declarationDelta(questionnaire))
  return delta
}

/**
 * スタッフが本人確認して「顧客台帳へ反映」したときの更新差分。
 * スタッフ操作なのでプロフィールも問診の値で上書きする（問診側が空欄の項目は台帳の値を残す）。
 */
export function staffConfirmedCustomerUpdate(
  customer: Customer,
  questionnaire: QuestionnaireData,
  linked: LinkedQuestionnaire[] = [],
): Partial<Customer> {
  const delta: Partial<Customer> = {}
  for (const field of PROFILE_FIELDS) {
    const value = profileValue(questionnaire, field)
    if (hasValue(value)) Object.assign(delta, { [field]: value })
  }
  if (isLatestDeclaration(customer, questionnaire, linked)) Object.assign(delta, declarationDelta(questionnaire))
  return delta
}

/**
 * 問診票の顧客付け替え時に、元の顧客から当該予約の来店加算を取り消す差分を作る（Issue #107）。
 * 同じ予約の他の問診票が元の顧客に残っている場合は来店加算を維持する。
 * プロフィールや申告内容は自動では戻せないため、呼び出し元の画面で手修正を促す。
 */
export function revertReservationVisit(
  customer: Customer,
  reservationId: string,
  remainingCustomerQuestionnaires: Pick<QuestionnaireData, 'id' | 'reservationId' | 'submittedAt'>[],
  allQuestionnaires: Pick<QuestionnaireData, 'id' | 'reservationId'>[] = [],
): { removedCount: boolean; delta: Partial<Customer> } {
  const hasOtherInReservation = remainingCustomerQuestionnaires.some(
    (q) => q.reservationId === reservationId,
  )
  if (hasOtherInReservation) {
    return { removedCount: false, delta: {} }
  }

  const counted = countedReservationIds(customer, allQuestionnaires)
  const wasCounted = counted.includes(reservationId)
  if (!wasCounted) {
    return { removedCount: false, delta: {} }
  }

  const nextCounted = counted.filter((id) => id !== reservationId)
  const nextVisitCount = Math.max(0, (Number(customer.visitCount) || 0) - 1)
  const latestRemainingDate = remainingCustomerQuestionnaires
    .map((q) => normalizeVisitDate(q.submittedAt))
    .filter(Boolean)
    .sort()
    .pop()

  const nextLastVisit = latestRemainingDate ?? (nextVisitCount === 0 ? '' : normalizeVisitDate(customer.lastVisit))

  return {
    removedCount: true,
    delta: {
      visitCount: nextVisitCount,
      countedReservationIds: JSON.stringify(nextCounted),
      countedQuestionnaireIds: '[]',
      lastVisit: nextLastVisit,
    },
  }
}
