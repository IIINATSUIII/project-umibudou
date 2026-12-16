import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const memory = vi.hoisted(() => ({
  createReservation: vi.fn(),
  generateReservationId: vi.fn(async () => 'R-20261210-legacy'),
  ReservationIdempotencyConflictError: class extends Error {},
  reservations: [] as Record<string, unknown>[],
  addReservation: vi.fn(),
}))

vi.mock('@/lib/reservations', () => ({
  createReservation: memory.createReservation,
  generateReservationId: memory.generateReservationId,
  ReservationIdempotencyConflictError: memory.ReservationIdempotencyConflictError,
}))
vi.mock('@/lib/dataStore', () => ({
  store: {
    getReservations: async () => memory.reservations,
    addReservation: memory.addReservation,
  },
}))
vi.mock('@/lib/storeLock', () => ({
  StoreBusyError: class extends Error {},
  withStoreWriteLock: async <T,>(fn: () => Promise<T>) => fn(),
}))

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
      { sendReceipt: true, requestKey: 'browser-request-1', holdReceipt: false },
    )
  })

  describe('過去日の判定（日本時間基準・#190）', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('日本時間 0:30 に新形式で日本時間の昨日の日付を送ると 400（過去の日付は指定できません）になる', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-10T00:30:00+09:00'))

      const response = await POST(request({ ...validBody, diveDate: '2026-12-09' }, 'browser-request-jst-yesterday'))
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toMatchObject({
        error: 'VALIDATION_ERROR',
        fields: { diveDate: '過去の日付は指定できません' },
      })
    })

    it('日本時間 0:30 に新形式で日本時間の今日の日付を送ると 200 になる', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-10T00:30:00+09:00'))
      memory.createReservation.mockResolvedValueOnce({
        id: 'R-20261210-today',
        questionnaireToken: 'token-today',
        questionnaireTokenExpiresAt: '2026-12-11T00:00:00.000Z',
      })

      const response = await POST(request({ ...validBody, diveDate: '2026-12-10' }, 'browser-request-jst-today'))
      expect(response.status).toBe(200)
    })

    it('日本時間 0:30 に旧形式で日本時間の昨日の日付を送ると 400（過去の日付は指定できません）になる', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-10T00:30:00+09:00'))

      const response = await POST(request({
        date: '2026-12-09',
        course: '体験ダイビング',
        guestName: '山田太郎',
        phone: '090-1234-5678',
        guestCount: 2,
      }))
      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toMatchObject({
        error: '過去の日付は指定できません',
      })
    })

    it('日本時間 0:30 に旧形式で日本時間の今日の日付を送ると 200 になる', async () => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-12-10T00:30:00+09:00'))
      memory.addReservation.mockResolvedValueOnce({
        id: 'R-20261210-legacy',
        questionnaireToken: 'token-legacy',
        questionnaireTokenExpiresAt: '2026-12-11T00:00:00.000Z',
      })

      const response = await POST(request({
        date: '2026-12-10',
        course: '体験ダイビング',
        guestName: '山田太郎',
        phone: '090-1234-5678',
        guestCount: 2,
      }))
      expect(response.status).toBe(200)
    })
  })
})

describe('POST /api/public/bookings の悪用対策', () => {
  afterEach(() => {
    resetPublicRateLimits()
    vi.unstubAllEnvs()
    memory.createReservation.mockReset()
    memory.reservations.splice(0)
  })

  it('氏名にURLを含む申し込みは、保存もメール送信もせず400にする', async () => {
    const response = await POST(request({ ...validBody, guestName: '当選 https://evil.example' }, 'url-name'))
    expect(response.status).toBe(400)
    expect((await response.json()).fields.guestName).toBeTruthy()
    expect(memory.createReservation).not.toHaveBeenCalled()
  })

  it('同じメールアドレスで24時間にできた予約が5件あれば、保存せず429にする（入力ミスや再送は数えない）', async () => {
    vi.stubEnv('PUBLIC_RATE_LIMIT_IN_TESTS', 'true')
    const recent = new Date().toISOString()
    memory.reservations.splice(0, memory.reservations.length,
      ...Array.from({ length: 5 }, (_, i) => ({ id: `R-${i}`, channel: 'hp', guestEmail: 'guest@example.com', createdAt: recent, publicRequestKey: `old-${i}` })))
    memory.createReservation.mockResolvedValue({ id: 'R-new', questionnaireToken: 't', questionnaireTokenExpiresAt: '2026-10-22T00:00:00.000Z' })
    const limited = await POST(request({ ...validBody, guestEmail: 'GUEST@example.com' }, 'key-new'))
    expect(limited.status).toBe(429)
    expect((await limited.json()).error).toContain('お電話')
    expect(memory.createReservation).not.toHaveBeenCalled()
    // 同じ Idempotency-Key の再送は、すでにできた予約を返すだけなので止めない
    expect((await POST(request(validBody, 'old-4'))).status).toBe(200)
    // 別のアドレスは受け付ける
    expect((await POST(request({ ...validBody, guestEmail: 'other@example.com' }, 'key-other'))).status).toBe(200)
    // 入力ミス（400）は回数を使わない
    memory.reservations.splice(0)
    for (let i = 0; i < 12; i++) expect((await POST(request({ ...validBody, guestCount: 0 }, `bad-${i}`))).status).toBe(400)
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

describe('全体の上限に達したとき', () => {
  afterEach(() => {
    resetPublicRateLimits()
    vi.unstubAllEnvs()
    memory.createReservation.mockReset()
  })

  it('予約は受け付け、受付メールだけを保留する（予約の受付は止めない）', async () => {
    vi.stubEnv('PUBLIC_RATE_LIMIT_IN_TESTS', 'true')
    memory.createReservation.mockResolvedValue({ id: 'R-1', questionnaireToken: 't', questionnaireTokenExpiresAt: '2026-10-22T00:00:00.000Z' })
    for (let i = 0; i < 120; i++) {
      const response = await POST(request({ ...validBody, guestEmail: `g${i}@example.com` }, `key-${i}`))
      expect(response.status).toBe(200)
      expect((await response.json()).receiptHeld).toBeUndefined()
    }
    const over = await POST(request({ ...validBody, guestEmail: 'late@example.com' }, 'key-late'))
    expect(over.status).toBe(200)
    expect((await over.json()).receiptHeld).toBe(true)
    expect(memory.createReservation).toHaveBeenLastCalledWith(
      expect.objectContaining({ guestEmail: 'late@example.com' }),
      { sendReceipt: true, requestKey: 'key-late', holdReceipt: true },
    )
  })
})

