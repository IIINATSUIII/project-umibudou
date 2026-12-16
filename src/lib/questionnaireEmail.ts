import {
  buildNoReplyFooterHtml,
  buildNoReplyFooterLines,
  escapeEmailHtml,
  getEmailReplyTo,
  getEmailShopName,
} from '@/lib/emailConfig'

export type QuestionnaireEmailResult =
  | { sent: true; provider: 'resend' | 'webhook' }
  | { sent: false; reason: 'not_configured' | 'send_failed' }

type QuestionnaireUrlEmailInput = {
  to: string
  guestName: string
  reservationId: string
  diveDate: string
  timeSlotLabel: string
  courseName: string
  questionnaireUrl: string
}

type QuestionnaireCompletionEmailInput = {
  to: string
  guestName: string
  questionnaireId: string
  diveDate: string
  courseName: string
  qrExpiresAt?: string
  checkinPageUrl?: string
}

/** APP_BASE_URL が設定されていれば優先し、なければリクエストオリジンから公開ベース URL を組み立てる。 */
export function resolveEmailBaseUrl(requestOrigin?: string | null): string {
  const configured = process.env.APP_BASE_URL?.trim().replace(/\/+$/, '')
  if (configured && /^https?:\/\//i.test(configured)) return configured
  const fallback = requestOrigin?.trim().replace(/\/+$/, '')
  if (fallback && /^https?:\/\//i.test(fallback)) return fallback
  return ''
}

async function sendViaWebhook(payload: {
  webhookUrl: string
  secret: string
  to: string
  subject: string
  text: string
  html: string
  logLabel: string
}): Promise<QuestionnaireEmailResult> {
  const replyTo = getEmailReplyTo()
  try {
    const response = await fetch(payload.webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        secret: payload.secret,
        to: payload.to,
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
        senderName: getEmailShopName(),
        ...(replyTo ? { replyTo } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    })

    if (!response.ok) {
      console.error(`[${payload.logLabel}] webhook rejected message`, { status: response.status })
      return { sent: false, reason: 'send_failed' }
    }
    const data: unknown = await response.json().catch(() => null)
    if (!data || typeof data !== 'object' || (data as { ok?: unknown }).ok !== true) {
      console.error(`[${payload.logLabel}] webhook returned unsuccessful payload`)
      return { sent: false, reason: 'send_failed' }
    }
    return { sent: true, provider: 'webhook' }
  } catch (error) {
    console.error(
      `[${payload.logLabel}] webhook request failed`,
      error instanceof Error ? error.message : 'unknown error',
    )
    return { sent: false, reason: 'send_failed' }
  }
}

async function sendEmail(payload: {
  to: string
  subject: string
  text: string
  html: string
  logLabel: string
}): Promise<QuestionnaireEmailResult> {
  // 本番推奨の Resend 設定が揃っていれば優先し、未設定時のみ開発・暫定用の Webhook（GAS）へフォールバックする。
  const apiKey = process.env.RESEND_API_KEY?.trim()
  const from = process.env.EMAIL_FROM?.trim()
  if (apiKey && from) {
    const replyTo = getEmailReplyTo()
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [payload.to],
          ...(replyTo ? { reply_to: replyTo } : {}),
          subject: payload.subject,
          text: payload.text,
          html: payload.html,
        }),
        signal: AbortSignal.timeout(10_000),
      })

      if (!response.ok) {
        console.error(`[${payload.logLabel}] provider rejected message`, { status: response.status })
        return { sent: false, reason: 'send_failed' }
      }
      return { sent: true, provider: 'resend' }
    } catch (error) {
      console.error(
        `[${payload.logLabel}] provider request failed`,
        error instanceof Error ? error.message : 'unknown error',
      )
      return { sent: false, reason: 'send_failed' }
    }
  }

  const webhookUrl = process.env.EMAIL_WEBHOOK_URL?.trim()
  const webhookSecret = process.env.EMAIL_WEBHOOK_SECRET?.trim()
  if (webhookUrl && webhookSecret && /^https:\/\//i.test(webhookUrl)) {
    return sendViaWebhook({ ...payload, webhookUrl, secret: webhookSecret })
  }

  return { sent: false, reason: 'not_configured' }
}

/** スタッフの新規予約登録後に、予約時のメールアドレスへ問診票 URL を送信する。 */
export async function sendQuestionnaireUrlEmail(
  input: QuestionnaireUrlEmailInput,
): Promise<QuestionnaireEmailResult> {
  const shopName = getEmailShopName()
  const safeName = escapeEmailHtml(input.guestName)
  const safeReservationId = escapeEmailHtml(input.reservationId)
  const safeDiveDate = escapeEmailHtml(input.diveDate)
  const safeTimeSlot = escapeEmailHtml(input.timeSlotLabel)
  const safeCourse = escapeEmailHtml(input.courseName)
  const safeUrl = escapeEmailHtml(input.questionnaireUrl)

  const subject = `【${shopName}】電子問診票のご入力案内（${input.diveDate}）`
  const text = [
    `${input.guestName} 様`,
    '',
    'ご予約ありがとうございます。',
    'ダイビング当日の受付をスムーズに行うため、下記の URL より電子問診票のご入力をお願いいたします。',
    '',
    `問診票 URL: ${input.questionnaireUrl}`,
    '',
    `予約番号: ${input.reservationId}`,
    `ダイブ日: ${input.diveDate}（${input.timeSlotLabel}）`,
    `コース: ${input.courseName}`,
    '',
    'ご不明な点がありましたらショップまでお問い合わせください。',
    ...buildNoReplyFooterLines(),
  ].join('\n')

  const html = `
    <p>${safeName} 様</p>
    <p>ご予約ありがとうございます。<br>ダイビング当日の受付をスムーズに行うため、下記のリンクより電子問診票のご入力をお願いいたします。</p>
    <p><a href="${safeUrl}">電子問診票を入力する</a></p>
    <p>URL: ${safeUrl}</p>
    <table><tbody>
      <tr><th align="left">予約番号</th><td>${safeReservationId}</td></tr>
      <tr><th align="left">ダイブ日</th><td>${safeDiveDate}（${safeTimeSlot}）</td></tr>
      <tr><th align="left">コース</th><td>${safeCourse}</td></tr>
    </tbody></table>
    <p>ご不明な点がありましたらショップまでお問い合わせください。</p>
    ${buildNoReplyFooterHtml()}
  `

  return sendEmail({
    to: input.to,
    subject,
    text,
    html,
    logLabel: 'questionnaire url email',
  })
}

/**
 * 問診票提出完了後に、提出時に登録されたメールアドレスへ完了控えを送信する。
 * 健康情報（既往歴・体調等）はメール本文に一切含めない。
 */
export async function sendQuestionnaireCompletionEmail(
  input: QuestionnaireCompletionEmailInput,
): Promise<QuestionnaireEmailResult> {
  const shopName = getEmailShopName()
  const safeName = escapeEmailHtml(input.guestName)
  const safeQId = escapeEmailHtml(input.questionnaireId)
  const safeDiveDate = escapeEmailHtml(input.diveDate)
  const safeCourse = escapeEmailHtml(input.courseName)
  const expiryText = input.qrExpiresAt
    ? new Date(input.qrExpiresAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })
    : ''
  const safeExpiry = escapeEmailHtml(expiryText)
  const safeCheckinUrl = input.checkinPageUrl ? escapeEmailHtml(input.checkinPageUrl) : ''

  const subject = `【${shopName}】問診票の提出完了のお知らせ（${input.diveDate}）`
  const textLines = [
    `${input.guestName} 様`,
    '',
    '電子問診票のご提出ありがとうございました。',
    '当日は受付スタッフに完了画面の受付 QR コードをご提示ください。',
    '',
    `問診票 ID: ${input.questionnaireId}`,
    `ダイブ日: ${input.diveDate}`,
    `コース: ${input.courseName}`,
    ...(expiryText ? [`受付 QR 有効期限: ${expiryText}`] : []),
    ...(input.checkinPageUrl ? ['', `受付 QR の再確認ページ: ${input.checkinPageUrl}`] : []),
    '',
    '※ 本メールには健康状態などの回答内容は記載していません。',
    ...buildNoReplyFooterLines(),
  ]

  const html = `
    <p>${safeName} 様</p>
    <p>電子問診票のご提出ありがとうございました。<br>当日は受付スタッフに完了画面の受付 QR コードをご提示ください。</p>
    <table><tbody>
      <tr><th align="left">問診票 ID</th><td>${safeQId}</td></tr>
      <tr><th align="left">ダイブ日</th><td>${safeDiveDate}</td></tr>
      <tr><th align="left">コース</th><td>${safeCourse}</td></tr>
      ${safeExpiry ? `<tr><th align="left">受付 QR 有効期限</th><td>${safeExpiry}</td></tr>` : ''}
    </tbody></table>
    ${safeCheckinUrl ? `<p><a href="${safeCheckinUrl}">受付 QR を再確認する</a></p>` : ''}
    <p>※ 本メールには健康状態などの回答内容は記載していません。</p>
    ${buildNoReplyFooterHtml()}
  `

  return sendEmail({
    to: input.to,
    subject,
    text: textLines.join('\n'),
    html,
    logLabel: 'questionnaire receipt email',
  })
}
