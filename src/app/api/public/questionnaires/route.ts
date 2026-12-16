import { loadQuestionnaireAccessScope, loadSubmissionScope } from '@/lib/publicAccessScope'
import { NextRequest, NextResponse } from 'next/server'
import { randomBytes } from 'crypto'
import { DataStoreError, store, USE_POSTGRES } from '@/lib/dataStore'
import type { QuestionnaireData, QuestionnaireFormData } from '@/types'
import { nextUnusedCustomerId } from '@/lib/questionnaireUtils'
import {
  findReplacementQuestionnaireAccess,
  findReservationByQuestionnaireToken,
  getQrError,
  getQuestionnaireExpiry,
  isReplacementQuestionnaireUrlValid,
} from '@/lib/questionnaireToken'
import { isQuestionnaireReservationAllowed } from '@/lib/reservationStatus'
import {
  completedQuestionnairesForReservation,
  hasAllGuestQuestionnaires,
  hasQuestionnaireGuestSlot,
  isActiveParticipantQuestionnaire,
  isReservedReplacementSlot,
} from '@/lib/questionnaireCompletion'
import { validateSubmission } from '@/lib/questionnaireSubmission'
import { normalizeQuestionnaireExperience } from '@/lib/questionnaireExperience'
import { StoreBusyError, withStoreWriteLock } from '@/lib/storeLock'
import { MSG } from '@/lib/messages'
import { RateLimitedError } from '@/lib/withRetry'
import {
  isReservationRepresentative,
  isCustomerOfQuestionnaire,
  matchCustomer,
  takenCustomerIdNote,
  profileChangeNote,
  reviewNote,
} from '@/lib/customerMatching'
import {
  autoLinkedCustomerUpdate,
  newCustomerFromQuestionnaire,
} from '@/lib/customerLedger'
import { nextUpdatedAt } from '@/lib/updateVersion'
import {
  MAX_COMPLETED_SUBMISSIONS,
  PENDING_SUBMISSION_IDS_HEADER,
  SUBMISSION_IDS_HEADER,
} from '@/lib/questionnaireCompletedSubmission'
import { deleteQuestionnaireDraft, isSheetsDraftStore } from '@/lib/questionnaireDraftStore'
import { guestRateLimitResponse } from '@/lib/publicRateLimit'

export const runtime = 'nodejs'

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function isValidPhone(value: string): boolean {
  const compact = value.normalize('NFKC').replace(/[\s().\-‐‑‒–—ー−]/g, '')
  return /^\+?\d{4,15}$/.test(compact)
}

const LAST_DIVE_OPTIONS = ['1ヶ月以内', '半年以内', '1年以内', '1年以上', '初めて']
const SUBMISSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export const dynamic = 'force-dynamic'

/** Valid submission IDs from the request header, in the order the device sent them. */
function submissionIdsFromHeader(req: NextRequest, header = SUBMISSION_IDS_HEADER): string[] {
  return (req.headers.get(header) ?? '')
    .split(',')
    .slice(0, MAX_COMPLETED_SUBMISSIONS)
    .map((value) => value.trim())
    .filter((value) => SUBMISSION_ID_PATTERN.test(value))
}

function successPayload(questionnaire: QuestionnaireData) {
  return {
    ok: true,
    questionnaireId: questionnaire.id,
    qrToken: questionnaire.qrToken,
    qrExpiresAt: questionnaire.qrExpiresAt,
    lastName: questionnaire.lastName,
    firstName: questionnaire.firstName,
    lastNameKana: questionnaire.lastNameKana,
    firstNameKana: questionnaire.firstNameKana,
  }
}

function successResponse(questionnaire: QuestionnaireData, hasNextParticipant: boolean): NextResponse {
  return NextResponse.json({ ...successPayload(questionnaire), hasNextParticipant }, {
    headers: { 'Cache-Control': 'no-store' },
  })
}

function qrExpiryForDiveDate(diveDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(diveDate)) throw new Error('Invalid reservation date')
  const utcDate = new Date(`${diveDate}T00:00:00.000Z`)
  if (Number.isNaN(utcDate.getTime()) || utcDate.toISOString().slice(0, 10) !== diveDate) {
    throw new Error('Invalid reservation date')
  }
  const expiry = new Date(`${diveDate}T00:00:00+09:00`)
  expiry.setUTCDate(expiry.getUTCDate() + 1)
  return expiry.toISOString()
}

export async function POST(req: NextRequest) {
  const limited = await guestRateLimitResponse(req)
  if (limited) return limited
  if (USE_POSTGRES) return handlePost(req)
  try {
    // Legacy Sheets/JSON stores need the shared lock for the multi-write flow.
    // PostgreSQL uses the cross-instance transaction in submitPublicQuestionnaire.
    return await withStoreWriteLock(() => handlePost(req))
  } catch (err) {
    if (err instanceof StoreBusyError) {
      return NextResponse.json({ error: err.message }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }
    if (err instanceof RateLimitedError) {
      return NextResponse.json({ error: MSG.RATE_LIMITED }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }
    console.error('[POST /api/public/questionnaires]', err)
    return NextResponse.json({ error: '保存結果を確認できません。時間をおいて再送してください' }, { status: 500 })
  }
}

/**
 * Newer questionnaire pages use the opaque reservation access token.
 * The access token is shared within a group, so it only reveals whether every guest
 * has submitted. The reception QR and name are returned only to the submitter who
 * presents the submission ID of their own completed questionnaire (Issue #111).
 * Submission IDs are sent in a header, not the URL, so they stay out of access logs.
 * A device may send several IDs (newest first); IDs of other reservations never match.
 */
export async function GET(req: NextRequest) {
  const limited = await guestRateLimitResponse(req)
  if (limited) return limited
  try {
    const token = req.nextUrl.searchParams.get('accessToken') || ''
    // トークンに対応する予約と、その予約の問診だけを読む（全予約・全問診を読まない）
    const { reservations, questionnaires } = await loadQuestionnaireAccessScope(token)
    const sharedReservation = findReservationByQuestionnaireToken(reservations, token)
    const replacement = !sharedReservation
      ? findReplacementQuestionnaireAccess(reservations, questionnaires, token)
      : undefined

    if (replacement) {
      const { source: replacementSource, reservation: replacementReservation } = replacement
      // 共有端末で別参加者の X-Submission-Ids が送られても誤照合しないよう、
      // この交代枠を消費した問診IDと一致する場合のみ ownQuestionnaire を返す。
      const usedId = replacementSource.replacementUsedByQuestionnaireId
      const completed = completedQuestionnairesForReservation(replacementReservation, questionnaires)
      const submissionIds = submissionIdsFromHeader(req)
      const ownQuestionnaire = usedId
        ? submissionIds
            .map((submissionId) =>
              completed.find(
                (questionnaire) =>
                  questionnaire.id === usedId && questionnaire.submissionId === submissionId,
              ),
            )
            .find((questionnaire) => questionnaire !== undefined)
        : undefined
      if (ownQuestionnaire && getQrError(ownQuestionnaire)) {
        return NextResponse.json(
          { error: '受付QRが使用済みまたは期限切れです', submissionId: ownQuestionnaire.submissionId },
          { status: 410, headers: { 'Cache-Control': 'no-store' } },
        )
      }
      if (ownQuestionnaire) {
        return NextResponse.json(
          {
            ...successPayload(ownQuestionnaire),
            submissionId: ownQuestionnaire.submissionId,
            submitted: true,
            isReplacement: true,
          },
          { headers: { 'Cache-Control': 'no-store' } },
        )
      }
      if (usedId) {
        const pendingIds = submissionIdsFromHeader(req, PENDING_SUBMISSION_IDS_HEADER)
        const usedQuestionnaire = questionnaires.find((q) =>
          q.id === usedId && q.reservationId === replacementReservation.id &&
          isActiveParticipantQuestionnaire(q),
        )
        if (
          USE_POSTGRES && usedQuestionnaire?.submissionState === 'pending' && usedQuestionnaire.submissionId &&
          (pendingIds.includes(usedQuestionnaire.submissionId) || submissionIds.includes(usedQuestionnaire.submissionId))
        ) {
          return NextResponse.json(
            { error: '問診票の提出が完了していません。受付スタッフにお問い合わせください。' },
            { status: 409, headers: { 'Cache-Control': 'no-store' } },
          )
        }
        if (usedQuestionnaire?.submissionId && pendingIds.includes(usedQuestionnaire.submissionId)) {
          if (completed.some((q) => q.id === usedQuestionnaire.id) && getQrError(usedQuestionnaire)) {
            return NextResponse.json(
              { error: '受付QRが使用済みまたは期限切れです' },
              { status: 410, headers: { 'Cache-Control': 'no-store' } },
            )
          }
          // 保存後に通信が切れた場合でも、個人情報は返さずに同じ送信IDの再送だけを案内する。
          return NextResponse.json(
            { submitted: false, isReplacement: true, resumeSubmissionId: usedQuestionnaire.submissionId },
            { headers: { 'Cache-Control': 'no-store' } },
          )
        }
        if (usedQuestionnaire?.submissionState === 'pending' &&
          usedQuestionnaire.submissionId && submissionIds.includes(usedQuestionnaire.submissionId)) {
          return NextResponse.json(
            { submitted: false, isReplacement: true },
            { headers: { 'Cache-Control': 'no-store' } },
          )
        }
        return NextResponse.json(
          { error: 'この交代用問診URLはすでに使用済みです' },
          { status: 410, headers: { 'Cache-Control': 'no-store' } },
        )
      }
      if (!isReplacementQuestionnaireUrlValid(replacementSource, replacementReservation)) {
        return NextResponse.json(
          { error: '交代用問診URLの有効期限が切れています' },
          { status: 404, headers: { 'Cache-Control': 'no-store' } },
        )
      }
      return NextResponse.json(
        { submitted: false, isReplacement: true },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    }

    const reservation = sharedReservation
    if (!reservation) {
      return NextResponse.json(
        { error: '予約URLが無効、または期限切れです' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    const completed = completedQuestionnairesForReservation(reservation, questionnaires)
    const reservedReplacementCount = questionnaires.filter(
      (q) => q.reservationId === reservation.id && isReservedReplacementSlot(q),
    ).length
    const guestCount = Number.isFinite(reservation.guestCount)
      ? Math.max(1, Math.floor(reservation.guestCount))
      : 1
    const submitted =
      hasAllGuestQuestionnaires(reservation, questionnaires) ||
      completed.length + reservedReplacementCount >= guestCount
    const ownQuestionnaire = submissionIdsFromHeader(req)
      .map((submissionId) => completed.find((questionnaire) => questionnaire.submissionId === submissionId))
      .find((questionnaire) => questionnaire !== undefined)
    if (ownQuestionnaire && getQrError(ownQuestionnaire)) {
      return NextResponse.json(
        // 端末が使えなくなった送信IDだけを消せるよう、送られてきた送信IDを返す。
        { error: '受付QRが使用済みまたは期限切れです', submissionId: ownQuestionnaire.submissionId },
        { status: 410, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    return NextResponse.json(
      ownQuestionnaire
        ? {
            ...successPayload(ownQuestionnaire),
            submissionId: ownQuestionnaire.submissionId,
            submitted,
            hasNextParticipant: hasQuestionnaireGuestSlot(reservation, questionnaires),
          }
        : { submitted },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (err) {
    if (err instanceof RateLimitedError) {
      return NextResponse.json(
        { error: MSG.RATE_LIMITED },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      )
    }

    return NextResponse.json(
      { error: '送信状態を確認できませんでした' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}

async function handlePost(req: NextRequest): Promise<NextResponse> {
  try {
    const body: unknown = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: '入力内容を確認してください' }, { status: 400 })
    }
    const values = body as Record<string, unknown>
    const accessToken = stringValue(values.accessToken)
    if (!accessToken) {
      return NextResponse.json({ error: '予約が見つかりません' }, { status: 404 })
    }
    const reservationToken = accessToken
    const submissionId = stringValue(values.submissionId)
    const draftResumeCode = stringValue(values.draftResumeCode)

    // 実在する予約に対する提出のみ受け付ける（共有問診トークンまたは1回限りの交代専用トークン）
    // PostgreSQL では、トークンに対応する予約とその予約の問診、同じ送信IDの問診だけを読む（全件を読まない）。
    // JSON / Sheets は、この後の顧客照合で全問診を使うため、従来どおり全件を読む。
    const { reservations, questionnaires } = USE_POSTGRES
      ? await loadSubmissionScope(accessToken, submissionId)
      : await Promise.all([store.getReservations(), store.getQuestionnaires()])
        .then(([allReservations, allQuestionnaires]) => ({ reservations: allReservations, questionnaires: allQuestionnaires }))
    const sharedReservation = reservations.find((r) => r.questionnaireToken === accessToken)
    const replacementSource = !sharedReservation
      ? questionnaires.find(
          (q) => q.participantStatus === 'replaced' && q.replacementToken === accessToken,
        )
      : undefined
    const reservation = sharedReservation ?? (
      replacementSource
        ? reservations.find((r) => r.id === replacementSource.reservationId)
        : undefined
    )
    const resolvedReservationId = reservation?.id ?? ''
    const isReplacementSubmission = Boolean(replacementSource)
    if (
      !reservation ||
      !isQuestionnaireReservationAllowed(reservation.status) ||
      (!isReplacementSubmission && (!reservation.questionnaireToken || reservationToken !== reservation.questionnaireToken))
    ) {
      return NextResponse.json({ error: '予約が見つかりません' }, { status: 404 })
    }

    if (!SUBMISSION_ID_PATTERN.test(submissionId)) {
      return NextResponse.json({ error: '送信IDが不正です。ページを再読み込みしてください' }, { status: 400 })
    }
    const priorQuestionnaire = questionnaires.find(
      (questionnaire) => questionnaire.submissionId === submissionId
    )
    if (priorQuestionnaire && priorQuestionnaire.reservationId !== resolvedReservationId) {
      return NextResponse.json({ error: '送信IDは別の予約で使用済みです' }, { status: 409 })
    }
    if (isReplacementSubmission && priorQuestionnaire) {
      if (replacementSource?.replacementUsedByQuestionnaireId !== priorQuestionnaire.id) {
        return NextResponse.json(
          { error: 'この送信IDは別の問診票で使用済みです' },
          { status: 409, headers: { 'Cache-Control': 'no-store' } },
        )
      }
    }
    if (priorQuestionnaire && !isActiveParticipantQuestionnaire(priorQuestionnaire)) {
      return NextResponse.json(
        { error: 'この問診票は参加者交代または一部キャンセルにより無効です' },
        { status: 410, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    if (priorQuestionnaire?.submissionState === 'complete' && getQrError(priorQuestionnaire)) {
      return NextResponse.json(
        { error: '受付QRが使用済みまたは期限切れです' },
        { status: 410, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    if (
      isReplacementSubmission &&
      replacementSource?.replacementUsedByQuestionnaireId &&
      replacementSource.replacementUsedByQuestionnaireId !== priorQuestionnaire?.id
    ) {
      return NextResponse.json(
        { error: 'この交代用問診URLはすでに使用済みです' },
        { status: 410, headers: { 'Cache-Control': 'no-store' } },
      )
    }

    // 同じ送信IDですでに保存済みの問診票は、部分失敗からの再開として期限後も処理する。
    // 新規票は保存された期限が有効な場合だけ受け付ける。
    if (!priorQuestionnaire) {
      const expiryValue = isReplacementSubmission
        ? replacementSource?.replacementTokenExpiresAt
        : reservation.questionnaireTokenExpiresAt
      const expiry = expiryValue ? new Date(expiryValue) : null
      const reservationExpiryMs = Date.parse(getQuestionnaireExpiry(reservation.diveDate))
      if (
        !expiry ||
        !Number.isFinite(expiry.getTime()) ||
        expiry.toISOString() !== expiryValue ||
        expiry.getTime() <= Date.now() ||
        (isReplacementSubmission && (!Number.isFinite(reservationExpiryMs) || reservationExpiryMs <= Date.now()))
      ) {
        return NextResponse.json({ error: '問診票URLの有効期限が切れています' }, { status: 410 })
      }
    }

    const modernForm = values.sleepCategory !== undefined || values.lastDivePeriod !== undefined
    const experience = modernForm
      ? normalizeQuestionnaireExperience(values)
      : undefined
    const gender = values.gender
    const condition = values.condition
    const sleepHours = Number(values.sleepHours)
    const totalDives = Number(values.totalDives)
    if (modernForm) {
      const errors = validateSubmission(values)
      if (Object.keys(errors).length) {
        return NextResponse.json(
          { error: '入力内容を確認してください', errors },
          { status: 400 },
        )
      }
    } else if (
      !['male', 'female', 'other'].includes(String(gender)) ||
      !['good', 'normal', 'bad'].includes(String(condition)) ||
      !Number.isInteger(sleepHours) || sleepHours < 1 || sleepHours > 12 ||
      !Number.isInteger(totalDives) || totalDives < 0
    ) {
      return NextResponse.json({ error: '入力内容を確認してください' }, { status: 400 })
    }

    const formData: QuestionnaireFormData = {
      lastName: stringValue(values.lastName),
      firstName: stringValue(values.firstName),
      lastNameKana: stringValue(values.lastNameKana),
      firstNameKana: stringValue(values.firstNameKana),
      birthDate: stringValue(values.birthDate),
      gender: gender as QuestionnaireFormData['gender'],
      postalCode: stringValue(values.postalCode),
      address: stringValue(values.address),
      phone: stringValue(values.phone),
      email: stringValue(values.email),
      emergencyName: stringValue(values.emergencyName),
      emergencyRelation: stringValue(values.emergencyRelation),
      emergencyPhone: stringValue(values.emergencyPhone),
      heartDisease: values.heartDisease === true,
      highBloodPressure: values.highBloodPressure === true || values.hypertension === true,
      hypertension: values.hypertension === true || values.highBloodPressure === true,
      medicalCertificate: values.medicalCertificate === true,
      respiratoryDisease: values.respiratoryDisease === true,
      earDisease: values.earDisease === true,
      epilepsy: values.epilepsy === true,
      diabetes: values.diabetes === true,
      pregnant: values.pregnant === true,
      panicDisorder: values.panicDisorder === true,
      medication: values.medication === true,
      medicationName: stringValue(values.medicationName),
      latexAllergy: values.latexAllergy === true,
      sleepHours: modernForm ? null : sleepHours,
      sleepCategory: stringValue(values.sleepCategory),
      alcoholLastNight: values.alcoholLastNight === true,
      alcoholToday: values.alcoholToday === true,
      condition: condition as QuestionnaireFormData['condition'],
      conditionDetails: stringValue(experience?.conditionDetails ?? values.conditionDetails),
      flightWithin48h: values.flightWithin48h === true,
      hasCCard: values.hasCCard === true,
      cCardType: stringValue(values.cCardType),
      cCardOrg: stringValue(experience?.cCardOrg ?? values.cCardOrg),
      lastDiveDate: modernForm ? '' : stringValue(values.lastDiveDate),
      lastDivePeriod: stringValue(values.lastDivePeriod) || stringValue(values.lastDiveDate),
      totalDives: modernForm
        ? (typeof values.totalDives === 'number' ? values.totalDives : null)
        : totalDives,
      agreeRisk: values.agreeRisk === true,
      agreeMedical: values.agreeMedical === true,
      agreePhoto: values.agreePhoto === true,
    }
    if (!modernForm && (
      !formData.lastName || !formData.firstName || !formData.birthDate ||
      !formData.lastNameKana || !formData.firstNameKana || !formData.email ||
      !formData.address || !formData.phone || !formData.emergencyName ||
      !formData.emergencyRelation || !formData.emergencyPhone ||
      !formData.agreeRisk || !formData.agreeMedical ||
      !LAST_DIVE_OPTIONS.includes(formData.lastDiveDate) ||
      (formData.condition === 'bad' && !formData.conditionDetails) ||
      (formData.medication && !formData.medicationName) ||
      (formData.hasCCard && !formData.cCardType) ||
      (formData.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) ||
      !isValidPhone(formData.phone) ||
      !isValidPhone(formData.emergencyPhone) ||
      (formData.conditionDetails?.length ?? 0) > 500
    )) {
      return NextResponse.json({ error: '必須項目を入力し、必要な同意を選択してください' }, { status: 400 })
    }

    const birthDate = new Date(`${formData.birthDate}T00:00:00.000Z`)
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(formData.birthDate) ||
      Number.isNaN(birthDate.getTime()) ||
      birthDate.toISOString().slice(0, 10) !== formData.birthDate ||
      formData.birthDate > new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
    ) {
      return NextResponse.json({ error: '生年月日を確認してください' }, { status: 400 })
    }

    // Existing submission IDs are replayed, while every new submission must reserve
    // one of the guest slots. Replacement submissions consume their dedicated slot.
    if (!USE_POSTGRES && !priorQuestionnaire && !isReplacementSubmission && !hasQuestionnaireGuestSlot(reservation, questionnaires)) {
      return NextResponse.json(
        { error: '予約人数分の問診票はすでに提出されています。予約内容をご確認ください。' },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      )
    }

    if (USE_POSTGRES) {
      if (!store.submitPublicQuestionnaire) {
        throw new Error('PostgreSQL datastore does not provide transactional questionnaire submission')
      }
      try {
        const result = await store.submitPublicQuestionnaire({
          reservationId: resolvedReservationId,
          reservationToken: isReplacementSubmission ? (reservation.questionnaireToken ?? '') : reservationToken,
          ...(isReplacementSubmission ? { replacementToken: accessToken } : {}),
          submissionId,
          formData,
          ...(draftResumeCode ? { draftResumeCode } : {}),
        })
        return successResponse(result.questionnaire, result.hasNextParticipant)
      } catch (error) {
        if (error instanceof DataStoreError) {
          if (error.code === 'reservation_not_found') {
            return NextResponse.json({ error: '予約が見つかりません' }, { status: 404 })
          }
          if (error.code === 'questionnaire_expired') {
            return NextResponse.json({ error: '問診票URLの有効期限が切れています' }, { status: 410 })
          }
          if (error.code === 'questionnaire_replay_incomplete') {
            return NextResponse.json(
              { error: '問診票の提出が完了していません。受付スタッフにお問い合わせください。' },
              { status: 409, headers: { 'Cache-Control': 'no-store' } },
            )
          }
          if (error.code === 'questionnaire_replay_unavailable') {
            return NextResponse.json(
              { error: 'この問診票の受付QRは利用できません' },
              { status: 410, headers: { 'Cache-Control': 'no-store' } },
            )
          }
          if (error.code === 'replacement_token_used') {
            return NextResponse.json(
              { error: 'この交代用問診URLはすでに使用済みです' },
              { status: 410, headers: { 'Cache-Control': 'no-store' } },
            )
          }
          if (error.code === 'submission_conflict') {
            return NextResponse.json({ error: '送信IDは別の予約で使用済みです' }, { status: 409 })
          }
          if (error.code === 'reservation_guest_limit') {
            return NextResponse.json(
              { error: '予約人数分の問診票はすでに提出されています。予約内容をご確認ください。' },
              { status: 409, headers: { 'Cache-Control': 'no-store' } },
            )
          }
        }
        throw error
      }
    }

    const customers = await store.getCustomers()
    // 送信IDで同じ参加者の再試行だけを識別し、同じ予約の別参加者は別票として保存する。
    // 顧客との照合結果は初回保存時に問診票へ記録し、再試行では記録済みの結果に従う。
    let qData: QuestionnaireData
    if (priorQuestionnaire) {
      // 顧客IDを記録せずに保存済みの問診（本人確認待ち・旧データ）は、再送で新規顧客を作らない。
      // 作っても問診へ顧客IDを書き戻せず、再送のたびに紐付かない顧客が増えるため、本人確認へ回す。
      qData = !priorQuestionnaire.customerId && priorQuestionnaire.staffReviewStatus !== '要対応'
        ? await store.updateQuestionnaire(priorQuestionnaire.id, {
            staffReviewStatus: '要対応',
            staffReviewNotes: '顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。',
          })
        : priorQuestionnaire
    } else {
      const match = matchCustomer(customers, formData)
      const customerId = match.kind === 'auto'
        ? match.customer.id
        : match.kind === 'new'
          ? nextUnusedCustomerId(customers, questionnaires)
          : undefined
      const needsReview = match.kind === 'review' || (match.kind === 'auto' && match.profileChanges.length > 0)
      const submittedAt = new Date().toISOString()
      const data: Omit<QuestionnaireData, 'id'> = {
        ...formData,
        reservationId: resolvedReservationId,
        customerId,
        submissionId,
        submittedAt,
        consentAt: submittedAt,
        qrToken: randomBytes(16).toString('base64url'),
        qrExpiresAt: qrExpiryForDiveDate(reservation.diveDate),
        qrUsed: false,
        submissionState: 'pending',
        doctorDivingPermit: '',
        // 健康確認と本人確認の状態は別の項目。健康確認は受付で記入するため未確認で保存する。
        staffCheckStatus: '未確認',
        staffCheckNote: '',
        staffReviewStatus: needsReview ? '要対応' : '未確認',
        staffReviewNotes: match.kind === 'review'
          ? reviewNote(match)
          : match.kind === 'auto' && needsReview
            ? profileChangeNote(match.customer.id, match.profileChanges)
            : '',
      }
      if (replacementSource) {
        if (!store.addReplacementQuestionnaire) {
          throw new Error('Datastore does not provide atomic replacement questionnaire creation')
        }
        qData = await store.addReplacementQuestionnaire(replacementSource.id, data)
      } else {
        qData = await store.addQuestionnaire(data)
      }
    }

    // 本人確認待ち（顧客ID空欄）の問診は、スタッフが反映先を決めるまで台帳を変更しない。
    if (qData.customerId) {
      const linked = customers.find((customer) => customer.id === qData.customerId)
      if (!linked) {
        await store.addCustomer(newCustomerFromQuestionnaire(qData, qData.customerId))
      } else if (
        priorQuestionnaire?.submissionState !== 'complete' &&
        qData.staffReviewStatus !== '確認済' &&
        !isCustomerOfQuestionnaire(linked, qData)
      ) {
        // 途中で失敗した間に、記録した番号が別の人の行になっていた。その台帳は変えない（Issue #115）。
        qData = await store.updateQuestionnaire(qData.id, {
          customerId: '',
          staffReviewStatus: '要対応',
          staffReviewNotes: takenCustomerIdNote(linked.id),
        })
      } else if (priorQuestionnaire?.submissionState !== 'complete') {
        // 初回の送信と、前回の処理が途中で止まった再送だけ台帳へ反映する。来店回数は受付時に加算する（docs/13）。
        // 完了済みの再送では台帳を変えない（スタッフが直した値を古い問診で戻さないため）。
        await store.updateCustomer(linked.id, {
          ...autoLinkedCustomerUpdate(linked, qData, questionnaires),
          updatedAt: nextUpdatedAt(linked.updatedAt),
        })
      }
    }

    // 予約に全参加者の問診票IDを保持し、従来画面向けの単一IDも最新票へ更新する。
    const questionnaireIds = new Set<string>(
      [reservation.questionnaireId, ...(reservation.questionnaireIds ?? '').split('|'),
        ...questionnaires.filter((questionnaire) => questionnaire.reservationId === resolvedReservationId).map((questionnaire) => questionnaire.id),
        qData.id]
        .filter((value): value is string => Boolean(value))
    )
    await store.updateReservation(resolvedReservationId, {
      ...(!reservation.customerId && !reservation.customerIdManual && qData.customerId && isReservationRepresentative(reservation, qData)
        ? { customerId: qData.customerId }
        : {}),
      questionnaireId: qData.id,
      questionnaireIds: Array.from(questionnaireIds).join('|'),
      questionnaireCompleted: true,
    })

    const completed = await store.updateQuestionnaire(qData.id, {
      submissionState: 'complete',
    })
    if (draftResumeCode && !isSheetsDraftStore()) {
      await deleteQuestionnaireDraft(resolvedReservationId, draftResumeCode).catch(() => {
        console.error('[POST /api/public/questionnaires] failed to delete draft after submission')
      })
    }

    return successResponse(
      completed,
      !isReplacementSubmission &&
        findReservationByQuestionnaireToken([reservation], accessToken) !== undefined &&
        hasQuestionnaireGuestSlot(reservation, priorQuestionnaire ? questionnaires : [...questionnaires, completed]),
    )
  } catch (err) {
    if (err instanceof StoreBusyError) {
      return NextResponse.json({ error: err.message }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }
    if (err instanceof RateLimitedError) {
      return NextResponse.json({ error: MSG.RATE_LIMITED }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
    }
    console.error('[POST /api/public/questionnaires]', err)
    return NextResponse.json(
      { error: '保存結果を確認できません。時間をおいて再送してください' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}
