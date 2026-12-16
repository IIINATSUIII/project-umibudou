import { NextRequest, type NextResponse } from 'next/server'
import { requirePermission, staffJson, requireAnyPermission } from '@/lib/staffAuth'
import { hasPermission } from '@/lib/permissions'
import { createHash } from 'crypto'
import { DataStoreError, store, USE_POSTGRES } from '@/lib/dataStore'
import type { QuestionnaireData, QuestionnaireFormData, Reservation } from '@/types'
import { saveSubmission, SubmissionValidationError, validateSubmission } from '@/lib/questionnaireSubmission'
import { normalizeQuestionnaireExperience } from '@/lib/questionnaireExperience'
import { StoreBusyError, withStoreWriteLock } from '@/lib/storeLock'
import {
  generateQuestionnaireToken,
  getQrError,
  getQuestionnaireExpiry,
  isReservationActive,
} from '@/lib/questionnaireToken'
import { getQuestionnairesForList, getReservationsForList } from '@/lib/listReads'
import { isQuestionnaireReservationAllowed } from '@/lib/reservationStatus'
import { RateLimitedError } from '@/lib/withRetry'
import { MSG } from '@/lib/messages'
import { newCustomerFromQuestionnaire, staffConfirmedCustomerUpdate } from '@/lib/customerLedger'
import { isCustomerOfQuestionnaire, isReservationRepresentative, PENDING_NEW_CUSTOMER_NOTE } from '@/lib/customerMatching'
import { nextUnusedCustomerId } from '@/lib/questionnaireUtils'
import { nextUpdatedAt } from '@/lib/updateVersion'
import { recordCheckinVisitInLock } from '@/lib/visitCount'
import {
  hasQuestionnaireGuestSlot,
  isActiveParticipantQuestionnaire,
} from '@/lib/questionnaireCompletion'
import { GUARDIAN_CONSENT_STATUSES } from '@/lib/questionnaireValidation'

export const runtime = 'nodejs'

export const dynamic = 'force-dynamic'

let resolutionQueue: Promise<void> = Promise.resolve()

function staffSubmissionId(reservationId: string): string {
  const hex = createHash('sha256')
    .update(`staff-questionnaire:${reservationId}`)
    .digest('hex')
    .slice(0, 32)
    .split('')
  hex[12] = '4'
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  const value = hex.join('')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

function toPostgresQuestionnaireForm(body: Record<string, unknown>):
  | { formData: QuestionnaireFormData }
  | { errors: Record<string, string> } {
  const sleepHours = typeof body.sleepHours === 'number' ? body.sleepHours : undefined
  const sleepCategory = typeof body.sleepCategory === 'string'
    ? body.sleepCategory
    : sleepHours === undefined
      ? ''
      : sleepHours >= 6
        ? '6時間以上'
        : sleepHours >= 4
          ? '4時間以上6時間未満'
          : '4時間未満'
  const lastDivePeriod = typeof body.lastDivePeriod === 'string'
    ? body.lastDivePeriod
    : typeof body.lastDiveDate === 'string'
      ? body.lastDiveDate
      : ''
  const validationInput = {
    ...body,
    sleepCategory,
    lastDivePeriod,
    cCardType: typeof body.cCardType === 'string'
      ? body.cCardType
      : body.hasCCard === false ? '未取得' : '',
    hypertension: body.hypertension === true || body.highBloodPressure === true,
    highBloodPressure: body.hypertension === true || body.highBloodPressure === true,
    medicalCertificate: body.medicalCertificate === true,
  }
  const errors = validateSubmission(validationInput)
  if (Object.keys(errors).length) return { errors }

  const allowed = new Set([
    'lastName', 'firstName', 'lastNameKana', 'firstNameKana', 'birthDate', 'gender',
    'postalCode', 'address', 'phone', 'email', 'emergencyName', 'emergencyRelation',
    'emergencyPhone', 'heartDisease', 'hypertension', 'highBloodPressure',
    'medicalCertificate', 'respiratoryDisease', 'earDisease', 'epilepsy', 'diabetes',
    'pregnant', 'panicDisorder', 'medication', 'medicationName', 'latexAllergy',
    'sleepCategory', 'alcoholLastNight', 'alcoholToday', 'condition', 'conditionDetails',
    'flightWithin48h', 'hasCCard', 'cCardType', 'cCardOrg', 'lastDivePeriod',
    'totalDives', 'agreeRisk', 'agreeMedical', 'agreePhoto',
  ])
  const answers = Object.fromEntries(
    Object.entries(validationInput).filter(([key]) => allowed.has(key)),
  )
  return {
    formData: {
      ...normalizeQuestionnaireExperience(answers),
      // Legacy Postgres columns still store the selected dive-period label in last_dive_date.
      lastDiveDate: lastDivePeriod,
      // Keep exact legacy input when present; newer clients save the category separately.
      sleepHours: sleepHours ?? null,
    } as unknown as QuestionnaireFormData,
  }
}

/** GET /api/questionnaires?q=... — 条件を指定して問診票を検索 */
export async function GET(req: NextRequest) {
  // 顧客詳細のダイブ履歴は、顧客と予約のつながり（顧客ID・予約ID）だけを読む。健康情報を含まないため、
  // 顧客台帳の閲覧権限でも読めるようにする（Issue #236）。問診の一覧・1件の取得は、問診の閲覧権限が必要。
  const linksOnly = req.nextUrl.searchParams.has('customerId') && !req.nextUrl.searchParams.has('id')
  const auth = linksOnly
    ? await requireAnyPermission(req, ['customers.read', 'questionnaires.read'])
    : await requirePermission(req, 'questionnaires.read')
  if (!auth.ok) return auth.response

  try {
    const id = req.nextUrl.searchParams.get('id')?.trim() ?? ''
    if (id) {
      const questionnaire = await store.getQuestionnaireById(id)
      return questionnaire
        ? staffJson(questionnaire)
        : staffJson({ error: '問診票が見つかりません' }, { status: 404 })
    }

    if (req.nextUrl.searchParams.has('customerId')) {
      const customerId = req.nextUrl.searchParams.get('customerId')?.trim() ?? ''
      if (!customerId || customerId.length > 200) {
        return staffJson({ error: '顧客IDが不正です' }, { status: 400 })
      }
      const links = (await store.getQuestionnaires())
        .filter((questionnaire) => questionnaire.customerId === customerId)
        .map(({ customerId: linkedCustomerId, reservationId }) => ({
          customerId: linkedCustomerId,
          reservationId,
        }))
      return staffJson(links, { headers: { 'Cache-Control': 'no-store' } })
    }

    const query = req.nextUrl.searchParams.get('q')?.trim() ?? ''
    // 一覧（ポーリング対象）は短期キャッシュ経由で読む（Issue #68）。?fresh=1 はQR照合の事前ロード用に最新を読む
    // ?today=1 は予約閲覧権限のない役職でも当日予約に紐づく問診だけを取得するための絞り込み（Issue #162）
    if (!query) {
      const fresh = req.nextUrl.searchParams.get('fresh') === '1'
      const todayOnly = req.nextUrl.searchParams.get('today') === '1'
      const list = await getQuestionnairesForList({ fresh })
      if (!todayOnly) return staffJson(list)
      const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
      const reservations = await getReservationsForList({ fresh })
      const todayReservationIds = new Set(
        reservations
          .filter((r) => r.diveDate === today && isQuestionnaireReservationAllowed(r.status))
          .map((r) => r.id),
      )
      return staffJson(list.filter((q) => todayReservationIds.has(q.reservationId)))
    }
    if (query.length > 200) {
      return staffJson({ error: '検索語が長すぎます' }, { status: 400 })
    }
    const matches = await store.searchQuestionnaires(query)
    const qrMatch = matches.find(
      (questionnaire) => questionnaire.qrToken === query
    )
    if (qrMatch && getQrError(qrMatch)) {
      return staffJson({ error: getQrError(qrMatch) }, { status: 410 })
    }
    return staffJson(matches.map((questionnaire) => ({
      id: questionnaire.id,
      reservationId: questionnaire.reservationId,
      submittedAt: questionnaire.submittedAt,
      lastName: questionnaire.lastName,
      firstName: questionnaire.firstName,
      lastNameKana: questionnaire.lastNameKana,
      firstNameKana: questionnaire.firstNameKana,
      phone: questionnaire.phone,
    })))
  } catch (err) {
    console.error('[GET /api/questionnaires]', err)
    if (err instanceof RateLimitedError)
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    return staffJson({ error: 'Failed to fetch questionnaires' }, { status: 500 })
  }
}

/** POST /api/questionnaires — 問診票提出 */
export async function POST(req: NextRequest) {
  const auth = await requirePermission(req, 'questionnaires.write')
  if (!auth.ok) return auth.response


  try {
    const input: unknown = await req.json().catch(() => null)
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return staffJson({ error: '入力形式が不正です' }, { status: 400 })
    }
    const body = input as Record<string, unknown>
    if (typeof body.reservationId === 'string') {
      return await withStoreWriteLock(async () => {
        const reservation = (await store.getReservations()).find(
          (item) => item.id === body.reservationId,
        )
        if (!reservation) {
          return staffJson({ error: '予約が見つかりません' }, { status: 404 })
        }

        if (USE_POSTGRES) {
          if (!store.submitStaffQuestionnaire) {
            throw new Error('PostgreSQL datastore does not provide transactional questionnaire submission')
          }
          const prepared = toPostgresQuestionnaireForm(body)
          if ('errors' in prepared) {
            return staffJson(
              { error: '入力内容を確認してください', errors: prepared.errors },
              { status: 400 },
            )
          }

          const submissionId = typeof body.submissionId === 'string'
            ? body.submissionId.trim()
            : staffSubmissionId(reservation.id)
          if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionId)) {
            return staffJson({ error: '送信IDが不正です' }, { status: 400 })
          }

          try {
            const result = await store.submitStaffQuestionnaire({
              reservationId: reservation.id,
              submissionId,
              formData: prepared.formData,
            })
            const questionnaire = result.questionnaire
            return staffJson({
              ok: true,
              questionnaireId: questionnaire.id,
              qrToken: questionnaire.qrToken,
              qrExpiresAt: questionnaire.qrExpiresAt,
            })
          } catch (err) {
            if (err instanceof DataStoreError) {
              if (err.code === 'reservation_not_found') {
                return staffJson({ error: '予約が見つかりません' }, { status: 404 })
              }
              if (err.code === 'submission_conflict') {
                return staffJson({ error: '送信IDは別の予約で使用済みです' }, { status: 409 })
              }
            }
            throw err
          }
        }

        const questionnaire = await saveSubmission(reservation, body)
        return staffJson({
          ok: true,
          questionnaireId: questionnaire.id,
          qrToken: questionnaire.qrToken,
          qrExpiresAt: questionnaire.qrExpiresAt,
        })
      })
    }

    const questionnaire = await store.addQuestionnaire(body as Omit<QuestionnaireData, 'id'>)
    return staffJson({ ok: true, questionnaireId: questionnaire.id })
  } catch (err) {
    if (err instanceof SubmissionValidationError) {
      return staffJson(
        { error: err.message, errors: err.fields },
        { status: 400 },
      )
    }
    console.error('[POST /api/questionnaires]', err)
    return staffJson({ error: 'Failed to save questionnaire' }, { status: 500 })
  }
}

/** PATCH /api/questionnaires — スタッフが本人確認後に既存顧客へ問診票を反映 */
export async function PATCH(req: NextRequest) {
  const auth = await requirePermission(req, 'questionnaires.write')
  if (!auth.ok) return auth.response


  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return staffJson({ error: '入力内容を確認してください' }, { status: 400 })
  }
  const isIdentityResolution =
    typeof body.questionnaireId === 'string' &&
    (typeof body.customerId === 'string' || body.createCustomer === true)
  // 本人確認は顧客台帳の上書き・新規登録を伴うため、顧客の編集権限も必要。
  if (isIdentityResolution && !hasPermission(auth.session, 'customers.write')) {
    return staffJson(
      { error: 'この操作を行う権限がありません', requiredPermission: 'customers.write' },
      { status: 403 },
    )
  }
  if (!isIdentityResolution) {
    if (typeof body.id !== 'string') {
      return staffJson({ error: '問診IDが必要です' }, { status: 400 })
    }
    const requirePendingSubmission = body.requirePendingSubmission === true
    if (requirePendingSubmission &&
        (body.participantStatus !== 'replaced' || !USE_POSTGRES || !store.updateQuestionnaireParticipantStatus)) {
      return staffJson({ error: 'この問診票には再提出リンクを発行できません。' }, { status: 400 })
    }
    const delta: Partial<QuestionnaireData> = {}
    if (body.doctorClearance !== undefined) {
      if (!['持参あり', 'なし', ''].includes(body.doctorClearance)) {
        return staffJson({ error: '許可書確認の値が不正です' }, { status: 400 })
      }
      delta.doctorClearance = body.doctorClearance
    }
    if (body.staffCheckStatus !== undefined) {
      if (!['未確認', '要対応', '確認済'].includes(body.staffCheckStatus)) {
        return staffJson({ error: '確認状態が不正です' }, { status: 400 })
      }
      delta.staffCheckStatus = body.staffCheckStatus
    }
    if (body.staffCheckNote !== undefined) {
      if (typeof body.staffCheckNote !== 'string' || body.staffCheckNote.length > 1000) {
        return staffJson({ error: 'スタッフメモが不正です' }, { status: 400 })
      }
      delta.staffCheckNote = body.staffCheckNote
    }
    if (body.participantStatus !== undefined) {
      if (!['active', 'cancelled', 'replaced'].includes(body.participantStatus)) {
        return staffJson({ error: '参加者の状態が不正です' }, { status: 400 })
      }
      if (body.participantStatus === 'replaced' && !hasPermission(auth.session, 'reservations.write')) {
        return staffJson(
          { error: '参加者交代を登録する権限がありません', requiredPermission: 'reservations.write' },
          { status: 403 },
        )
      }
      delta.participantStatus = body.participantStatus
      delta.participantStatusUpdatedAt = new Date().toISOString()
    }
    if (body.participantStatusNote !== undefined) {
      if (typeof body.participantStatusNote !== 'string' || body.participantStatusNote.length > 200) {
        return staffJson({ error: '参加者状態のメモは200文字以内で入力してください' }, { status: 400 })
      }
      delta.participantStatusNote = body.participantStatusNote.trim()
    }
    if (body.checkinHoldReason !== undefined) {
      if (typeof body.checkinHoldReason !== 'string' || body.checkinHoldReason.length > 200) {
        return staffJson({ error: '保留理由は200文字以内で入力してください' }, { status: 400 })
      }
      const trimmed = body.checkinHoldReason.trim()
      delta.checkinHoldReason = trimmed
      delta.checkinHeldAt = trimmed ? new Date().toISOString() : ''
    }
    if (body.guardianConsentStatus !== undefined) {
      if (
        typeof body.guardianConsentStatus !== 'string' ||
        !(GUARDIAN_CONSENT_STATUSES as readonly string[]).includes(body.guardianConsentStatus)
      ) {
        return staffJson({ error: '保護者同意の確認状態が不正です' }, { status: 400 })
      }
      delta.guardianConsentStatus = body.guardianConsentStatus as QuestionnaireData['guardianConsentStatus']
    }
    try {
      if (delta.participantStatus !== undefined) {
        if (USE_POSTGRES && store.updateQuestionnaireParticipantStatus) {
          const replacementToken = delta.participantStatus === 'replaced'
            ? generateQuestionnaireToken()
            : undefined
          const pgResult = await store.updateQuestionnaireParticipantStatus({
            questionnaireId: body.id,
            participantStatus: delta.participantStatus,
            ...(requirePendingSubmission && { requirePendingSubmission: true }),
            ...(delta.participantStatusNote !== undefined
              ? { participantStatusNote: delta.participantStatusNote }
              : {}),
            ...(replacementToken ? { replacementToken } : {}),
          })
          if (pgResult.status === 'not_found') {
            return staffJson({ error: '問診票が見つかりません' }, { status: 404 })
          }
          if (pgResult.status === 'conflict') {
            return staffJson({ error: pgResult.message }, { status: 409 })
          }
          const updated = pgResult.questionnaire
          return staffJson({
            ok: true,
            questionnaire: updated,
            ...(updated.participantStatus === 'replaced' &&
            updated.replacementToken &&
            !updated.replacementUsedByQuestionnaireId
              ? {
                  replacementToken: updated.replacementToken,
                  replacementUrl: `/questionnaire/${encodeURIComponent(updated.replacementToken)}`,
                }
              : {}),
          })
        }

        return await withStoreWriteLock(async () => {
          const existing = await store.getQuestionnaireById(body.id)
          if (!existing) {
            return staffJson({ error: '問診票が見つかりません' }, { status: 404 })
          }
          if (existing.replacementUsedByQuestionnaireId) {
            return staffJson(
              { error: 'すでに交代者の問診が提出済みのため状態を変更できません' },
              { status: 409 },
            )
          }
          if (existing.qrUsed && delta.participantStatus !== 'active') {
            return staffJson(
              { error: '受付済みの問診票は交代・一部キャンセルに変更できません' },
              { status: 409 },
            )
          }
          if (delta.participantStatus === 'replaced') {
            if (!isActiveParticipantQuestionnaire(existing)) {
              return staffJson(
                { error: '有効な参加者の問診票のみ交代登録できます' },
                { status: 409 },
              )
            }
            const [reservations, roster] = await Promise.all([
              store.getReservations(),
              store.getRoster(),
            ])
            if (roster.some((entry) => entry.questionnaireId === existing.id)) {
              return staffJson(
                { error: 'すでに名簿へ追加済みの参加者は交代登録できません' },
                { status: 409 },
              )
            }
            const reservation = reservations.find((r) => r.id === existing.reservationId)
            if (!reservation || !isReservationActive(reservation)) {
              return staffJson({ error: '有効な予約が見つかりません' }, { status: 409 })
            }
            const replacementToken = generateQuestionnaireToken()
            const replacementTokenExpiresAt = getQuestionnaireExpiry(reservation.diveDate)
            delta.replacementToken = replacementToken
            delta.replacementTokenExpiresAt = replacementTokenExpiresAt
            delta.replacementUsedByQuestionnaireId = ''
          } else if (delta.participantStatus === 'cancelled') {
            delta.replacementToken = ''
            delta.replacementTokenExpiresAt = ''
            delta.replacementUsedByQuestionnaireId = ''
          } else if (delta.participantStatus === 'active' && !isActiveParticipantQuestionnaire(existing)) {
            const [reservations, allQuestionnaires] = await Promise.all([
              store.getReservations(),
              store.getQuestionnaires(),
            ])
            const reservation = reservations.find((r) => r.id === existing.reservationId)
            if (reservation) {
              const others = allQuestionnaires.filter((q) => q.id !== existing.id)
              if (!hasQuestionnaireGuestSlot(reservation, others)) {
                return staffJson(
                  { error: 'この予約の参加人数分の問診がすでに揃っているため、有効な参加者に戻せません' },
                  { status: 409 },
                )
              }
            }
            // 有効に戻す場合は未消費の交代専用トークンを無効化する
            delta.replacementToken = ''
            delta.replacementTokenExpiresAt = ''
            delta.replacementUsedByQuestionnaireId = ''
          }
          const updated = await store.updateQuestionnaire(body.id, delta)
          return staffJson({
            ok: true,
            questionnaire: updated,
            ...(updated.participantStatus === 'replaced' &&
            updated.replacementToken &&
            !updated.replacementUsedByQuestionnaireId
              ? {
                  replacementToken: updated.replacementToken,
                  replacementUrl: `/questionnaire/${encodeURIComponent(updated.replacementToken)}`,
                }
              : {}),
          })
        })
      }
      const updated = await store.updateQuestionnaire(body.id, delta)
      return staffJson({ ok: true, questionnaire: updated })
    } catch (err) {
      if (err instanceof StoreBusyError) {
        return staffJson({ error: err.message }, { status: 503 })
      }
      return staffJson({ error: '保存できませんでした' }, { status: 500 })
    }
  }

  let response: NextResponse | null = null
  const resolve = async () => {
    try {
      response = await withStoreWriteLock(() => resolveExistingCustomer(body))
    } catch (err) {
      if (err instanceof StoreBusyError) {
        response = staffJson({ error: err.message }, { status: 503 })
      } else {
        console.error('[PATCH /api/questionnaires]', err)
        response = staffJson({ error: 'Failed to resolve questionnaire' }, { status: 500 })
      }
    }
  }
  const pending = resolutionQueue.then(resolve, resolve)
  resolutionQueue = pending.then(() => undefined, () => undefined)
  await pending
  return response ?? staffJson({ error: 'Failed to resolve questionnaire' }, { status: 500 })
}

async function resolveExistingCustomer(body: unknown): Promise<NextResponse> {
  try {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return staffJson({ error: '入力内容を確認してください' }, { status: 400 })
    }

    const values = body as Record<string, unknown>
    const questionnaireId = typeof values.questionnaireId === 'string' ? values.questionnaireId.trim() : ''
    const createCustomer = values.createCustomer === true
    const customerId = typeof values.customerId === 'string' ? values.customerId.trim() : ''
    if (!questionnaireId || questionnaireId.length > 64 || (!createCustomer && (!customerId || customerId.length > 64))) {
      return staffJson({ error: '問診票IDと顧客IDを指定してください' }, { status: 400 })
    }

    if (USE_POSTGRES) {
      const result = createCustomer
        ? await store.registerQuestionnaireAsNewCustomer?.(questionnaireId)
        : await store.resolveQuestionnaireForCustomer?.(questionnaireId, customerId)
      if (!result) {
        throw new Error('PostgreSQL datastore does not provide transactional questionnaire resolution')
      }
      if (result.status === 'resolved') {
        return staffJson({ ok: true, questionnaire: result.questionnaire })
      }
      if (result.status === 'not_found') {
        return staffJson({ error: '問診票が見つかりません' }, { status: 404 })
      }
      if (result.status === 'customer_not_found') {
        return staffJson({ error: '顧客が見つかりません' }, { status: 404 })
      }
      if (result.status === 'customer_conflict') {
        return staffJson({ error: alreadyLinkedMessage(result.customerId) }, { status: 409 })
      }
      return staffJson({ error: '本人確認が必要な問診票ではありません' }, { status: 409 })
    }

    const questionnaires = await store.getQuestionnaires()
    const questionnaire = questionnaires.find((item) => item.id === questionnaireId)
    if (!questionnaire) {
      return staffJson({ error: '問診票が見つかりません' }, { status: 404 })
    }
    if (createCustomer) return registerAsNewCustomer(questionnaire, questionnaires)

    if (questionnaire.customerId === customerId && questionnaire.staffReviewStatus !== '要対応') {
      // 反映済みの再操作。前回、最後の来店加算だけ失敗していた場合もここで1回だけ加算して収束させる。
      await recordCheckinVisitInLock(store, questionnaire.id, { questionnaires })
      return staffJson({ ok: true, questionnaire })
    }
    if (questionnaire.staffReviewStatus !== '要対応') {
      // ここで顧客IDがあれば、指定とは別の顧客。PostgreSQL と同じく紐付け先を示す。
      return staffJson({
        error: questionnaire.customerId
          ? alreadyLinkedMessage(questionnaire.customerId)
          : '本人確認が必要な問診票ではありません',
      }, { status: 409 })
    }
    const customers = await store.getCustomers()
    // 新規顧客の登録が途中で止まった問診（仮の顧客IDだけ記録済みで、この人の顧客がまだない）は、
    // 既存顧客への反映に切り替えられる。この人の顧客ができていれば別顧客への付け替えは拒否する。
    const abandonedNewCustomer = Boolean(
      questionnaire.customerId &&
      isPendingNewCustomer(questionnaire) &&
      !customers.some((item) => item.id === questionnaire.customerId && isCustomerOfQuestionnaire(item, questionnaire)),
    )
    if (questionnaire.customerId && questionnaire.customerId !== customerId && !abandonedNewCustomer) {
      return staffJson({ error: alreadyLinkedMessage(questionnaire.customerId) }, { status: 409 })
    }

    const customer = customers.find((item) => item.id === customerId)
    if (!customer) {
      return staffJson({ error: '顧客が見つかりません' }, { status: 404 })
    }
    if (customer.mergedIntoCustomerId) {
      return staffJson({ error: `この顧客は ${customer.mergedIntoCustomerId} に統合済みです。統合先の顧客を選択してください。` }, { status: 409 })
    }

    // 先に問診票へ顧客IDを記録する。後続の顧客更新が失敗して再試行されても、別顧客へ誤って紐付けない。
    // 来店回数はここでは加算せず、最後に受付（名簿追加）済みかを見て1回だけ加算する（docs/13）。
    if (questionnaire.customerId !== customerId) {
      await store.updateQuestionnaire(questionnaire.id, { customerId })
    }

    // スタッフが本人確認した反映なので、プロフィールも問診の値で更新する（docs/12）。
    await store.updateCustomer(customer.id, {
      ...staffConfirmedCustomerUpdate(customer, questionnaire, questionnaires),
      updatedAt: new Date().toISOString(),
    })
    await linkRepresentative(questionnaire, customerId)

    const resolved = await store.updateQuestionnaire(questionnaire.id, {
      customerId,
      staffReviewStatus: '確認済',
      staffReviewNotes: `本人確認済み。顧客ID ${customerId} へ反映しました。`,
    })
    // 来店回数は本人確認では加算しない。先に名簿へ追加（受付）済みなら、ここで1回だけ加算する（docs/13）。
    await recordCheckinVisitInLock(store, questionnaire.id)
    return staffJson({ ok: true, questionnaire: resolved })
  } catch (err) {
    console.error('[PATCH /api/questionnaires]', err)
    return staffJson({ error: 'Failed to resolve questionnaire' }, { status: 500 })
  }
}

/**
 * 本人確認の結果「既存顧客とは別人」と判断した問診を新規顧客として登録する（JSON / Sheets）。
 * 採番した顧客IDを先に問診票へ記録し、途中で失敗して再試行しても同じIDで登録を再開する。
 */
async function registerAsNewCustomer(
  questionnaire: QuestionnaireData,
  questionnaires: QuestionnaireData[],
): Promise<NextResponse> {
  if (questionnaire.staffReviewStatus !== '要対応') {
    // 新規登録まで済んだ問診の再操作。前回、最後の来店加算だけ失敗していた場合もここで収束させる。
    if (questionnaire.customerId && questionnaire.staffReviewNotes === newCustomerRegisteredNote(questionnaire.customerId)) {
      await recordCheckinVisitInLock(store, questionnaire.id)
      return staffJson({ ok: true, questionnaire })
    }
    return staffJson({ error: '本人確認が必要な問診票ではありません' }, { status: 409 })
  }
  const customers = await store.getCustomers()
  let customerId = questionnaire.customerId
  if (customerId && !isPendingNewCustomer(questionnaire)) {
    return staffJson({ error: alreadyLinkedMessage(customerId) }, { status: 409 })
  }
  // 記録済みの仮IDが別の人の行になっていたら、番号を取り直す（Issue #115）。
  const taken = customers.find((customer) => customer.id === customerId)
  if (!customerId || (taken && !isCustomerOfQuestionnaire(taken, questionnaire))) {
    // 公開問診・PostgreSQLの新規登録と同じ連番で採番する
    customerId = nextUnusedCustomerId(customers, questionnaires)
    await store.updateQuestionnaire(questionnaire.id, {
      customerId,
      staffReviewNotes: `${PENDING_NEW_CUSTOMER_NOTE}（${customerId}）。完了していない場合はもう一度「新規顧客として登録」を押してください。`,
    })
  }
  if (!customers.some((customer) => customer.id === customerId)) {
    await store.addCustomer(newCustomerFromQuestionnaire({ ...questionnaire, customerId }, customerId))
  }
  await linkRepresentative(questionnaire, customerId)
  const resolved = await store.updateQuestionnaire(questionnaire.id, {
    customerId,
    staffReviewStatus: '確認済',
    staffReviewNotes: newCustomerRegisteredNote(customerId),
  })
  // 新規登録では来店回数を加算しない。先に名簿へ追加（受付）済みなら、ここで1回だけ加算する（docs/13）。
  await recordCheckinVisitInLock(store, questionnaire.id)
  return staffJson({ ok: true, questionnaire: resolved })
}

function newCustomerRegisteredNote(customerId: string): string {
  return `本人確認の結果、新規顧客 ${customerId} として登録しました。`
}

/** 代表者本人の問診が顧客に紐付いたら、予約の顧客IDを代表者の顧客にする（未設定のときだけ） */
async function linkRepresentative(questionnaire: QuestionnaireData, customerId: string): Promise<void> {
  const reservation: Reservation | undefined = (await store.getReservations()).find(
    (item) => item.id === questionnaire.reservationId,
  )
  if (!reservation || reservation.customerId || reservation.customerIdManual || !isReservationRepresentative(reservation, questionnaire)) return
  await store.updateReservation(reservation.id, {
    customerId,
    updatedAt: nextUpdatedAt(reservation.updatedAt),
  })
}

function isPendingNewCustomer(questionnaire: QuestionnaireData): boolean {
  return Boolean(questionnaire.staffReviewNotes?.startsWith(PENDING_NEW_CUSTOMER_NOTE))
}

function alreadyLinkedMessage(customerId: string): string {
  return `この問診票は顧客 ${customerId} に紐付け済みです。内容が違う場合は顧客詳細で修正してください。`
}
