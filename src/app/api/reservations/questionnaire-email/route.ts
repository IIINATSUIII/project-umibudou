import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { store } from '@/lib/dataStore'
import { isQuestionnaireUrlValid, isReservationActive } from '@/lib/questionnaireToken'
import { resolveEmailBaseUrl, sendQuestionnaireUrlEmail } from '@/lib/questionnaireEmail'
import { timeSlotLabel } from '@/lib/reservationEmail'

export const dynamic = 'force-dynamic'

/**
 * POST /api/reservations/questionnaire-email
 * 予約に登録されたメールアドレス宛に、発行済みの電子問診票 URL を送信する。
 * 宛先はクライアント入力を受け取らず、必ず保存済みの reservation.guestEmail を使用する。
 */
export async function POST(req: NextRequest) {
  const auth = await requirePermission(req, 'reservations.write')
  if (!auth.ok) return auth.response

  const body: unknown = await req.json().catch(() => null)
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    typeof (body as { id?: unknown }).id !== 'string' ||
    !(body as { id: string }).id.trim()
  ) {
    return staffJson({ error: '予約IDが必要です' }, { status: 400 })
  }

  const reservationId = (body as { id: string }).id.trim()

  try {
    const reservation = (await store.getReservations()).find((item) => item.id === reservationId)
    if (!reservation || !isReservationActive(reservation) || !isQuestionnaireUrlValid(reservation)) {
      return staffJson({ error: '送信できる有効な問診票URLがありません' }, { status: 404 })
    }

    const recipientEmail = reservation.guestEmail?.trim() ?? ''
    if (!recipientEmail) {
      return staffJson({ error: '予約にメールアドレスが登録されていません' }, { status: 400 })
    }

    const baseUrl = resolveEmailBaseUrl(req.nextUrl.origin)
    if (!baseUrl) {
      return staffJson({ error: '公開URLを特定できませんでした' }, { status: 500 })
    }

    const questionnaireUrl = `${baseUrl}/questionnaire/${encodeURIComponent(reservation.questionnaireToken!)}`
    const result = await sendQuestionnaireUrlEmail({
      to: recipientEmail,
      guestName: reservation.guestName,
      reservationId: reservation.id,
      diveDate: reservation.diveDate,
      timeSlotLabel: timeSlotLabel(reservation.timeSlot ?? 'unspecified'),
      courseName: reservation.courseName,
      questionnaireUrl,
    })

    if (!result.sent) {
      if (result.reason === 'not_configured') {
        return staffJson(
          { error: 'メール送信設定（EMAIL_WEBHOOK_URL または RESEND_API_KEY）が未設定のため送信できません' },
          { status: 503 },
        )
      }
      return staffJson({ error: '問診票URLメールの送信に失敗しました' }, { status: 502 })
    }

    return staffJson({ ok: true })
  } catch (error) {
    console.error(
      '[POST /api/reservations/questionnaire-email]',
      error instanceof Error ? error.message : 'unknown error',
    )
    return staffJson({ error: '問診票URLメールの送信に失敗しました' }, { status: 500 })
  }
}
