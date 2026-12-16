import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createSessionToken, SESSION_COOKIE } from '@/lib/session'

const mocks = vi.hoisted(() => ({
  getReservations: vi.fn(),
  getQuestionnaires: vi.fn(),
}))

vi.mock('@/lib/dataStore', () => ({
  store: {
    getReservations: mocks.getReservations,
    getQuestionnaires: mocks.getQuestionnaires,
  },
}))

import { POST as sendStaffQuestionnaireUrlEmail } from '@/app/api/reservations/questionnaire-email/route'
import { POST as sendPublicReceiptEmail } from '@/app/api/public/questionnaires/receipt-email/route'

const SECRET = 'questionnaire-email-test-secret-never-use-in-prod'
const RESERVATION_TOKEN = 'valid-reservation-token-at-least-24-chars'
const QR_TOKEN = 'valid-checkin-qr-token-at-least-24-chars'

describe('問診票メール送信 API（スタッフ問診URL送信 / 問診完了控え送信）', () => {
  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', SECRET)
    vi.stubEnv('RESEND_API_KEY', 're_test_key')
    vi.stubEnv('EMAIL_FROM', '沖ダイブ・パートナー <noreply@example.com>')
    vi.stubEnv('APP_BASE_URL', 'https://project-umibudou-mu.vercel.app')
    vi.resetAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    mocks.getReservations.mockResolvedValue([
      {
        id: 'R-100',
        diveDate: '2099-07-15',
        timeSlot: 'morning',
        courseName: '青の洞窟体験ダイビング',
        guestName: '沖縄 太郎',
        guestEmail: 'taro@example.com',
        guestCount: 2,
        status: 'STS-03',
        questionnaireToken: RESERVATION_TOKEN,
        questionnaireTokenExpiresAt: '2099-07-15T15:00:00.000Z',
      },
    ])
    mocks.getQuestionnaires.mockResolvedValue([
      {
        id: 'Q-200',
        reservationId: 'R-100',
        lastName: '沖縄',
        firstName: '太郎',
        email: 'q-taro@example.com',
        heartDisease: true,
        medicationName: '秘密の薬',
        qrToken: QR_TOKEN,
        qrExpiresAt: '2099-07-15T15:00:00.000Z',
        submissionState: 'submitted',
      },
    ])
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('POST /api/reservations/questionnaire-email は予約に登録されたメールアドレス宛に問診URLを送信する', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 'email_1' }), { status: 200 }),
    )
    const token = await createSessionToken('owner@example.com', { role: 'admin' })
    const req = new NextRequest('http://localhost/api/reservations/questionnaire-email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify({ id: 'R-100', email: 'attacker@evil.example' }),
    })

    const res = await sendStaffQuestionnaireUrlEmail(req)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const sentBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))
    expect(sentBody.to).toEqual(['taro@example.com'])
    expect(sentBody.text).toContain(
      `https://project-umibudou-mu.vercel.app/questionnaire/${RESERVATION_TOKEN}`,
    )
  })

  it('POST /api/reservations/questionnaire-email は RESEND_API_KEY 未設定時に 503 を返す', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    const token = await createSessionToken('owner@example.com', { role: 'admin' })
    const req = new NextRequest('http://localhost/api/reservations/questionnaire-email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify({ id: 'R-100' }),
    })

    const res = await sendStaffQuestionnaireUrlEmail(req)
    expect(res.status).toBe(503)
  })

  it('POST /api/public/questionnaires/receipt-email は予約トークンとQRトークンを照合し、保存済みメールへ健康情報なしで送信する', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 'email_2' }), { status: 200 }),
    )
    const req = new NextRequest('http://localhost/api/public/questionnaires/receipt-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        reservationToken: RESERVATION_TOKEN,
        questionnaireId: 'Q-200',
        qrToken: QR_TOKEN,
        email: 'attacker@evil.example',
      }),
    })

    const res = await sendPublicReceiptEmail(req)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ ok: true })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const sentBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))
    expect(sentBody.to).toEqual(['q-taro@example.com'])
    expect(sentBody.text).toContain('Q-200')
    expect(sentBody.text).not.toContain('秘密の薬')
    expect(sentBody.html).not.toContain('秘密の薬')
  })

  it('POST /api/public/questionnaires/receipt-email は QR トークン不一致を 404 で拒否しメールを送信しない', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const req = new NextRequest('http://localhost/api/public/questionnaires/receipt-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        reservationToken: RESERVATION_TOKEN,
        questionnaireId: 'Q-200',
        qrToken: 'wrong-checkin-qr-token-at-least-24-chars',
      }),
    })

    const res = await sendPublicReceiptEmail(req)
    expect(res.status).toBe(404)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('POST /api/public/questionnaires/receipt-email は期限切れQRを 410 で拒否しメールを送信しない', async () => {
    mocks.getQuestionnaires.mockResolvedValue([
      {
        id: 'Q-200',
        reservationId: 'R-100',
        lastName: '沖縄',
        firstName: '太郎',
        email: 'q-taro@example.com',
        qrToken: QR_TOKEN,
        qrExpiresAt: '2020-01-01T00:00:00.000Z',
        submissionState: 'submitted',
      },
    ])
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const req = new NextRequest('http://localhost/api/public/questionnaires/receipt-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        reservationToken: RESERVATION_TOKEN,
        questionnaireId: 'Q-200',
        qrToken: QR_TOKEN,
      }),
    })

    const res = await sendPublicReceiptEmail(req)
    expect(res.status).toBe(410)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('POST /api/public/questionnaires/receipt-email はキャンセル済み予約を 404 で拒否しメールを送信しない', async () => {
    mocks.getReservations.mockResolvedValue([
      {
        id: 'R-100',
        diveDate: '2099-07-15',
        timeSlot: 'morning',
        courseName: '青の洞窟体験ダイビング',
        guestName: '沖縄 太郎',
        guestEmail: 'taro@example.com',
        guestCount: 2,
        status: 'STS-04',
        questionnaireToken: RESERVATION_TOKEN,
        questionnaireTokenExpiresAt: '2099-07-15T15:00:00.000Z',
      },
    ])
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const req = new NextRequest('http://localhost/api/public/questionnaires/receipt-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        reservationToken: RESERVATION_TOKEN,
        questionnaireId: 'Q-200',
        qrToken: QR_TOKEN,
      }),
    })

    const res = await sendPublicReceiptEmail(req)
    expect(res.status).toBe(404)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('EMAIL_WEBHOOK_URL と EMAIL_WEBHOOK_SECRET が設定されていれば GAS Webhook 経由で送信する', async () => {
    vi.stubEnv('RESEND_API_KEY', '')
    vi.stubEnv('EMAIL_FROM', '')
    vi.stubEnv('EMAIL_WEBHOOK_URL', 'https://script.google.com/macros/s/test-deploy/exec')
    vi.stubEnv('EMAIL_WEBHOOK_SECRET', 'gas-shared-secret-value')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    )
    const token = await createSessionToken('owner@example.com', { role: 'admin' })
    const req = new NextRequest('http://localhost/api/reservations/questionnaire-email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify({ id: 'R-100' }),
    })

    const res = await sendStaffQuestionnaireUrlEmail(req)
    expect(res.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('https://script.google.com/macros/s/test-deploy/exec')
    const sentBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))
    expect(sentBody.secret).toBe('gas-shared-secret-value')
    expect(sentBody.to).toBe('taro@example.com')
    expect(sentBody.text).toContain(
      `https://project-umibudou-mu.vercel.app/questionnaire/${RESERVATION_TOKEN}`,
    )
    expect(sentBody.text).toContain('本メールは送信専用アドレスから自動送信されています')
  })

  it('Resend と GAS Webhook が両方設定されている場合は Resend を優先し、reply_to と店舗問い合わせ先を反映する', async () => {
    vi.stubEnv('EMAIL_WEBHOOK_URL', 'https://script.google.com/macros/s/test-deploy/exec')
    vi.stubEnv('EMAIL_WEBHOOK_SECRET', 'gas-shared-secret-value')
    vi.stubEnv('EMAIL_REPLY_TO', 'support@example.com')
    vi.stubEnv('SHOP_NAME', '沖縄マリンショップ')
    vi.stubEnv('SHOP_CONTACT_INFO', 'TEL 098-111-2222')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 'email_resend_priority' }), { status: 200 }),
    )
    const token = await createSessionToken('owner@example.com', { role: 'admin' })
    const req = new NextRequest('http://localhost/api/reservations/questionnaire-email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify({ id: 'R-100' }),
    })

    const res = await sendStaffQuestionnaireUrlEmail(req)
    expect(res.status).toBe(200)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('https://api.resend.com/emails')
    const sentBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))
    expect(sentBody.subject).toContain('【沖縄マリンショップ】')
    expect(sentBody.reply_to).toBe('support@example.com')
    expect(sentBody.text).not.toContain('本メールは送信専用アドレスから自動送信されています')
    expect(sentBody.text).toContain('お問い合わせ先: TEL 098-111-2222')
    expect(sentBody.html).toContain('お問い合わせ先: TEL 098-111-2222')
  })

  it('POST /api/public/questionnaires/receipt-email にも SHOP_NAME・EMAIL_REPLY_TO・SHOP_CONTACT_INFO を反映し健康情報を含めない', async () => {
    vi.stubEnv('SHOP_NAME', '沖縄ダイブ')
    vi.stubEnv('EMAIL_REPLY_TO', 'info@example.com')
    vi.stubEnv('SHOP_CONTACT_INFO', 'TEL 098-111-2222')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ id: 'email_receipt_cfg' }), { status: 200 }),
    )
    const req = new NextRequest('http://localhost/api/public/questionnaires/receipt-email', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        reservationToken: RESERVATION_TOKEN,
        questionnaireId: 'Q-200',
        qrToken: QR_TOKEN,
      }),
    })

    const res = await sendPublicReceiptEmail(req)
    expect(res.status).toBe(200)
    const sentBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))
    expect(sentBody.subject).toContain('【沖縄ダイブ】')
    expect(sentBody.reply_to).toBe('info@example.com')
    expect(sentBody.text).toContain('お問い合わせ先: TEL 098-111-2222')
    expect(sentBody.text).not.toContain('本メールは送信専用アドレスから自動送信されています')
    expect(sentBody.text).not.toContain('秘密の薬')
    expect(sentBody.html).not.toContain('秘密の薬')
  })

  it('RESEND_API_KEY のみ設定（EMAIL_FROM 未設定）のときは GAS Webhook へフォールバックし senderName と replyTo を渡す', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_only_key')
    vi.stubEnv('EMAIL_FROM', '')
    vi.stubEnv('EMAIL_WEBHOOK_URL', 'https://script.google.com/macros/s/test-deploy/exec')
    vi.stubEnv('EMAIL_WEBHOOK_SECRET', 'gas-shared-secret-value')
    vi.stubEnv('SHOP_NAME', 'テストダイブ')
    vi.stubEnv('EMAIL_REPLY_TO', 'reply@example.com')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    )
    const token = await createSessionToken('owner@example.com', { role: 'admin' })
    const req = new NextRequest('http://localhost/api/reservations/questionnaire-email', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify({ id: 'R-100' }),
    })

    const res = await sendStaffQuestionnaireUrlEmail(req)
    expect(res.status).toBe(200)
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('https://script.google.com/macros/s/test-deploy/exec')
    const sentBody = JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body))
    expect(sentBody.senderName).toBe('テストダイブ')
    expect(sentBody.replyTo).toBe('reply@example.com')
  })
})
