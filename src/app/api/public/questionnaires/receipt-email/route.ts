import { timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { store } from '@/lib/dataStore'
import { isActiveParticipantQuestionnaire } from '@/lib/questionnaireCompletion'
import { isReservationActive } from '@/lib/questionnaireToken'
import { resolveEmailBaseUrl, sendQuestionnaireCompletionEmail } from '@/lib/questionnaireEmail'

export const dynamic = 'force-dynamic'

function matchesSecret(provided: string, expected: string): boolean {
  const providedBytes = Buffer.from(provided)
  const expectedBytes = Buffer.from(expected)
  return providedBytes.length === expectedBytes.length && timingSafeEqual(providedBytes, expectedBytes)
}

function publicJson(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

/**
 * POST /api/public/questionnaires/receipt-email
 * 問診完了（QR表示）画面から、提出時に保存されたメールアドレス宛に完了控えを送信する。
 * 宛先はクライアント入力を受け取らず、予約トークン＋受付QRトークンの両方を照合した保存済み問診票の email のみを使用する。
 */
export async function POST(req: NextRequest) {
  const body: unknown = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return publicJson({ error: '送信に必要な情報が不足しています' }, 400)
  }

  const values = body as Record<string, unknown>
  const reservationToken = typeof values.reservationToken === 'string' ? values.reservationToken.trim() : ''
  const questionnaireId = typeof values.questionnaireId === 'string' ? values.questionnaireId.trim() : ''
  const qrToken = typeof values.qrToken === 'string' ? values.qrToken.trim() : ''

  if (
    reservationToken.length < 20 ||
    reservationToken.length > 128 ||
    !questionnaireId ||
    questionnaireId.length > 64 ||
    qrToken.length < 16 ||
    qrToken.length > 256
  ) {
    return publicJson({ error: '送信に必要な情報が正しくありません' }, 400)
  }

  try {
    const [reservations, questionnaires] = await Promise.all([
      store.getReservations(),
      store.getQuestionnaires(),
    ])
    const matchedByReservationToken = reservations.find(
      (item) =>
        Boolean(item.questionnaireToken) &&
        matchesSecret(reservationToken, item.questionnaireToken as string),
    )
    const questionnaire = questionnaires.find((item) => {
      if (
        item.id !== questionnaireId ||
        item.submissionState === 'pending' ||
        !isActiveParticipantQuestionnaire(item) ||
        !item.qrToken ||
        !matchesSecret(qrToken, item.qrToken)
      ) {
        return false
      }
      if (matchedByReservationToken && item.reservationId === matchedByReservationToken.id) {
        return true
      }
      return Boolean(item.replacementToken) && matchesSecret(reservationToken, item.replacementToken as string)
    })
    const reservation =
      matchedByReservationToken ??
      (questionnaire ? reservations.find((item) => item.id === questionnaire.reservationId) : undefined)
    if (!reservation || !questionnaire || !isReservationActive(reservation)) {
      return publicJson({ error: '該当する問診票が見つかりませんでした' }, 404)
    }

    const qrExpiryMs = questionnaire.qrExpiresAt ? Date.parse(questionnaire.qrExpiresAt) : Number.NaN
    if (!Number.isFinite(qrExpiryMs) || qrExpiryMs <= Date.now()) {
      return publicJson({ error: '受付QRの有効期限が切れているため送信できません' }, 410)
    }

    const recipientEmail = questionnaire.email?.trim() ?? ''
    if (!recipientEmail) {
      return publicJson({ error: 'メールアドレスが登録されていないため送信できません' }, 400)
    }

    const baseUrl = resolveEmailBaseUrl(req.nextUrl.origin)
    const checkinPageUrl = baseUrl ? `${baseUrl}/line-menu/checkin` : undefined
    const guestName = `${questionnaire.lastName} ${questionnaire.firstName}`.trim() || reservation.guestName

    const result = await sendQuestionnaireCompletionEmail({
      to: recipientEmail,
      guestName,
      questionnaireId: questionnaire.id,
      diveDate: reservation.diveDate,
      courseName: reservation.courseName,
      qrExpiresAt: questionnaire.qrExpiresAt,
      checkinPageUrl,
    })

    if (!result.sent) {
      if (result.reason === 'not_configured') {
        return publicJson(
          { error: 'メール送信設定（EMAIL_WEBHOOK_URL または RESEND_API_KEY）が未設定のため送信できません' },
          503,
        )
      }
      return publicJson({ error: 'メールの送信に失敗しました。時間をおいて再度お試しください' }, 502)
    }

    return publicJson({ ok: true }, 200)
  } catch (error) {
    console.error(
      '[POST /api/public/questionnaires/receipt-email]',
      error instanceof Error ? error.message : 'unknown error',
    )
    return publicJson({ error: 'メールの送信に失敗しました。時間をおいて再度お試しください' }, 500)
  }
}
