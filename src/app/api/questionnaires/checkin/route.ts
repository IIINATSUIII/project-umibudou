import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import type { QuestionnaireData } from '@/types'
import { store, type CheckinQrDecision, type CheckinQrResult } from '@/lib/dataStore'
import { StoreBusyError, withStoreWriteLock } from '@/lib/storeLock'
import { isConfirmedReservationStatus } from '@/lib/reservationStatus'
import { isActiveParticipantQuestionnaire } from '@/lib/questionnaireCompletion'

import { getQrError } from '@/lib/questionnaireToken'
import { RateLimitedError } from '@/lib/withRetry'
import { MSG } from '@/lib/messages'

export const dynamic = 'force-dynamic'

/** GET /api/questionnaires/checkin?token=... — 最新の票と予約状態でQRを照合する */
export async function GET(req: NextRequest) { const auth = await requirePermission(req, 'questionnaires.read');
  if (!auth.ok) {
    return auth.response
  }

  const token = req.nextUrl.searchParams.get('token')?.trim() ?? ''
  if (token.length < 20 || token.length > 128) {
    return staffJson({ error: '受付用QRコードではありません。' }, { status: 400 })
  }

  try {
    const [candidates, reservations] = await Promise.all([
      store.searchQuestionnaires(token),
      store.getReservations(),
    ])
    const questionnaire = candidates.find((item) => item.qrToken === token)
    if (!questionnaire) {
      return staffJson(
        { error: 'MSG-11：該当する問診情報が見つかりません。' },
        { status: 404, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    if (questionnaire.submissionState === 'pending') {
      return staffJson({ error: '問診票の提出が完了していないため受付できません。' }, { status: 409 })
    }
    if (!isActiveParticipantQuestionnaire(questionnaire)) {
      return staffJson(
        { error: 'この問診票は参加者交代または一部キャンセルにより枠外となっているため受付できません。' },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    if (questionnaire.checkinHoldReason?.trim()) {
      return staffJson(
        { error: '受付保留中のためQR受付できません。保留を解除してから受付してください。' },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      )
    }

    const reservation = reservations.find(
      (item) => item.id === questionnaire.reservationId,
    )
    if (!reservation || !isConfirmedReservationStatus(reservation.status)) {
      return staffJson(
        { error: '確定済みの予約を確認できません。' },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
    if (reservation.diveDate !== today) {
      return staffJson(
        { error: '本日の予約ではないため受付できません。' },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      )
    }

    const qrError = getQrError(questionnaire)
    if (qrError === 'QR_USED') {
      return staffJson(
        { error: 'MSG-22：このQRコードは受付済みです。' },
        { status: 409, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    if (qrError) {
      return staffJson(
        { error: 'MSG-10：QRコードの有効期限が切れています。受付にお申し出ください。' },
        { status: 410, headers: { 'Cache-Control': 'no-store' } },
      )
    }

    return staffJson(
      { questionnaire, reservation },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    if (error instanceof RateLimitedError) {
      return staffJson(
        { error: MSG.RATE_LIMITED },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      )
    }
    console.error('[GET /api/questionnaires/checkin]', error)
    return staffJson(
      { error: '受付情報を確認できませんでした。時間をおいて再度お試しください。' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    )
  }
}

const qrNotFound = { error: '受付用QRコードが見つかりません。', status: 404 } as const

function qrParticipantRejection(questionnaire: QuestionnaireData): Extract<CheckinQrResult, { error: string }> | undefined {
  if (questionnaire.submissionState === 'pending') {
    return { error: '問診票の提出が完了していないため受付できません。', status: 409 }
  }
  if (!isActiveParticipantQuestionnaire(questionnaire)) {
    return { error: 'この問診票は参加者交代または一部キャンセルにより枠外となっているため受付できません。', status: 409 }
  }
  if (questionnaire.checkinHoldReason?.trim()) {
    return { error: '受付保留中のためQR受付できません。保留を解除してから受付してください。', status: 409 }
  }
}

const decideQrConsumption: CheckinQrDecision = (questionnaire, reservation) => {
  if (!questionnaire) return qrNotFound
  const rejection = qrParticipantRejection(questionnaire)
  if (rejection) return rejection
  if (!reservation || !isConfirmedReservationStatus(reservation.status)) {
    return { error: '確定済みの予約を確認できません。', status: 409 }
  }
  const expiresAt = Date.parse(questionnaire.qrExpiresAt ?? '')
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return { error: '受付用QRコードの有効期限が切れています。', status: 410 }
  }
  return { questionnaireId: questionnaire.id, alreadyCheckedIn: Boolean(questionnaire.qrUsed) }
}

/** POST /api/questionnaires/checkin — スタッフが読み取った受付QRを使用済みにする */
export async function POST(req: NextRequest) {
  const auth = await requirePermission(req, 'questionnaires.write')
  if (!auth.ok) return auth.response

  try {
    const body: unknown = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return staffJson({ error: 'QRコードを読み取れませんでした。' }, { status: 400 })
    }
    const token = (body as Record<string, unknown>).token
    const normalizedToken = typeof token === 'string' ? token.trim() : ''
    if (normalizedToken.length < 20 || normalizedToken.length > 128) {
      return staffJson({ error: '受付用QRコードではありません。' }, { status: 400 })
    }

    const result = store.consumeCheckinQr
      ? await store.consumeCheckinQr(normalizedToken, decideQrConsumption)
      : await withStoreWriteLock(async () => {
          const candidates = await store.searchQuestionnaires(normalizedToken)
          const questionnaire = candidates.find((item) => item.qrToken === normalizedToken)
          if (!questionnaire) return qrNotFound
          const rejection = qrParticipantRejection(questionnaire)
          if (rejection) return rejection
          const reservation = (await store.getReservations()).find((item) => item.id === questionnaire.reservationId)
          const decision = decideQrConsumption(questionnaire, reservation)
          if (!('error' in decision) && !decision.alreadyCheckedIn) {
            await store.updateQuestionnaire(decision.questionnaireId, { qrUsed: true })
          }
          return decision
        })
    if ('error' in result) return staffJson({ error: result.error }, { status: result.status })
    return staffJson(result)
  } catch (error) {
    if (error instanceof StoreBusyError || error instanceof RateLimitedError) {
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    }
    console.error('[POST /api/questionnaires/checkin]', error instanceof Error ? error.name : 'UnknownError')
    return staffJson({ error: '受付を記録できませんでした。時間をおいて再度お試しください。' }, { status: 500 })
  }
}
