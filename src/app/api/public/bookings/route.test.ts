import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const memory = vi.hoisted(() => ({
  createReservation: vi.fn(),
  ReservationIdempotencyConflictError: class extends Error {},
}))

vi.mock('@/lib/reservations', () => memory)

import { POST } from './route'
import { resetPublicRateLimits } from '@/lib/publicRateLimit'

const validBody = {
  diveDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }),
  timeSlot: 'morning',
  courseId: 'CRS-001',
  guestName: '山田太郎',
  guestCount: 2,
  guestPhone: '090-1234-5678',
  guestEmail: 'guest@example.com',
}

function request(body: unknown, key?: string): NextRequest {
  return new NextRequest('http://localhost/api/public/bookings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: JSON.stringify(body),
  })
}

describe('POST /api/public/bookings', () => {
  it('再送キーがない公開POSTを拒否する', async () => {
    const response = await POST(request(validBody))
    expect(response.status).toBe(400)
    expect(memory.createReservation).not.toHaveBeenCalled()
  })

  it('予約受付メール用の再送キーを予約作成サービスへ渡す', async () => {
    memory.createReservation.mockResolvedValueOnce({
      id: 'R-20261021-test',
      questionnaireToken: 'token',
      questionnaireTokenExpiresAt: '2026-10-22T00:00:00.000Z',
    })
    const response = await POST(request(validBody, 'browser-request-1'))
    expect(response.status).toBe(200)
    expect(memory.createReservation).toHaveBeenCalledWith(
      expect.objectContaining({ guestEmail: 'guest@example.com', channel: 'hp' }),
      { sendReceipt: true, requestKey: 'browser-request-1' },
    )
  })
})

describe('POST /api/public/bookings の悪用対策', () => {
  afterEach(() => {
    resetPublicRateLimits()
    vi.unstubAllEnvs()
    memory.createReservation.mockReset()
  })

  it('氏名にURLを含む申し込みは、保存もメール送信もせず400にする', async () => {
    const response = await POST(request({ ...validBody, guestName: '当選 https://evil.example' }, 'url-name'))
    expect(response.status).toBe(400)
    expect((await response.json()).fields.guestName).toBeTruthy()
    expect(memory.createReservation).not.toHaveBeenCalled()
  })

  it('同じ宛先への受付メールが上限（24時間に5通）を超えたら、保存せず429にする', async () => {
    vi.stubEnv('PUBLIC_RATE_LIMIT_IN_TESTS', 'true')
    memory.createReservation.mockResolvedValue({ id: 'R-1', questionnaireToken: 't', questionnaireTokenExpiresAt: '2026-10-22T00:00:00.000Z' })
    for (let i = 0; i < 5; i++) {
      expect((await POST(request(validBody, `key-${i}`))).status).toBe(200)
    }
    const limited = await POST(request({ ...validBody, guestEmail: 'GUEST@example.com' }, 'key-5'))
    expect(limited.status).toBe(429)
    expect(memory.createReservation).toHaveBeenCalledTimes(5)
    expect((await POST(request({ ...validBody, guestEmail: 'other@example.com' }, 'key-6'))).status).toBe(200)
  })

  it('Vercel 上では同じ送信元から1時間に10件を超える申し込みを429にする', async () => {
    vi.stubEnv('PUBLIC_RATE_LIMIT_IN_TESTS', 'true')
    vi.stubEnv('VERCEL', '1')
    memory.createReservation.mockResolvedValue({ id: 'R-1', questionnaireToken: 't', questionnaireTokenExpiresAt: '2026-10-22T00:00:00.000Z' })
    const fromClient = (i: number) => new NextRequest('http://localhost/api/public/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `client-${i}`, 'x-real-ip': '203.0.113.9' },
      body: JSON.stringify({ ...validBody, guestEmail: `guest${i}@example.com` }),
    })
    for (let i = 0; i < 10; i++) expect((await POST(fromClient(i))).status).toBe(200)
    expect((await POST(fromClient(10))).status).toBe(429)
  })
})

