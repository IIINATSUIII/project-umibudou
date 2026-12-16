import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildReservationReceiptEmail,
  sendReservationReceiptEmail,
} from '../reservationEmail'
import type { ReservationEmail } from '@/types'

const email: ReservationEmail = {
  id: 'RE-R-20261020-abc',
  reservationId: 'R-20261020-abc',
  requestKey: 'request-1',
  recipientEmail: 'guest@example.com',
  guestName: '<山田>',
  diveDate: '2026-10-21',
  timeSlot: 'morning',
  courseId: 'CRS-001',
  courseName: '体験ダイビング',
  guestCount: 2,
  status: 'pending',
  attemptCount: 0,
  availableAt: '2026-10-20T00:00:00.000Z',
  createdAt: '2026-10-20T00:00:00.000Z',
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('reservation receipt email', () => {
  it('受付情報と仮予約の説明をテキスト・HTMLへ出力する', () => {
    const content = buildReservationReceiptEmail(email)
    expect(content.subject).toBe('【沖ダイブ・パートナー】予約受付完了（仮予約） R-20261020-abc')
    expect(content.subject).not.toContain('海ぶどうギャング')
    expect(content.text).toContain('予約ID: R-20261020-abc')
    expect(content.text).toContain('希望時間帯: 午前')
    expect(content.text).toContain('コース: 体験ダイビング')
    expect(content.text).toContain('人数: 2名')
    expect(content.text).toContain('予約確定の通知ではありません')
    expect(content.text).toContain('本メールは送信専用アドレスから自動送信されています')
    expect(content.html).toContain('&lt;山田&gt;')
    expect(content.html).toContain('本メールは送信専用アドレスから自動送信されています')
  })

  it('SHOP_NAME・SHOP_CONTACT_INFO・EMAIL_REPLY_TO を件名・本文・Resend送信ペイロードへ反映する', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test')
    vi.stubEnv('EMAIL_FROM', '店 <noreply@example.com>')
    vi.stubEnv('EMAIL_REPLY_TO', 'info@example.com')
    vi.stubEnv('SHOP_NAME', 'テストダイブショップ')
    vi.stubEnv('SHOP_CONTACT_INFO', 'TEL 098-000-0000 <info@example.com>')
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'provider-2' }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(sendReservationReceiptEmail(email)).resolves.toBe('provider-2')
    const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))
    expect(sentBody.subject).toBe('【テストダイブショップ】予約受付完了（仮予約） R-20261020-abc')
    expect(sentBody.reply_to).toBe('info@example.com')
    expect(sentBody.text).not.toContain('本メールは送信専用アドレスから自動送信されています')
    expect(sentBody.html).not.toContain('本メールは送信専用アドレスから自動送信されています')
    expect(sentBody.text).toContain('お問い合わせ先: TEL 098-000-0000 <info@example.com>')
    expect(sentBody.html).toContain('お問い合わせ先: TEL 098-000-0000 &lt;info@example.com&gt;')
  })

  it('EMAIL_REPLY_TO が不正形式のときは reply_to を省略し送信専用注記を出力する', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test')
    vi.stubEnv('EMAIL_FROM', '店 <noreply@example.com>')
    vi.stubEnv('EMAIL_REPLY_TO', 'not-an-email')
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'provider-3' }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(sendReservationReceiptEmail(email)).resolves.toBe('provider-3')
    const sentBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))
    expect(sentBody).not.toHaveProperty('reply_to')
    expect(sentBody.text).toContain('本メールは送信専用アドレスから自動送信されています')
  })

  it('Resendへ予約ID固定の冪等キーを付けて送信する', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test')
    vi.stubEnv('EMAIL_FROM', '店 <noreply@example.com>')
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: 'provider-1' }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(sendReservationReceiptEmail(email)).resolves.toBe('provider-1')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.resend.com/emails',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: 'Bearer re_test',
          'Idempotency-Key': 'reservation-received/R-20261020-abc',
        }),
      }),
    )
  })
})
