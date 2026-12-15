import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const memory = vi.hoisted(() => ({
  createReservation: vi.fn(),
  generateReservationId: vi.fn(async () => 'R-20261210-legacy'),
  ReservationIdempotencyConflictError: class extends Error {},
  addReservation: vi.fn(),
}))

vi.mock('@/lib/reservations', () => ({
  createReservation: memory.createReservation,
  generateReservationId: memory.generateReservationId,
  ReservationIdempotencyConflictError: memory.ReservationIdempotencyConflictError,
}))
vi.mock('@/lib/dataStore', () => ({
  store: {
    addReservation: memory.addReservation,
  },
}))
vi.mock('@/lib/storeLock', () => ({
  StoreBusyError: class extends Error {},
  withStoreWriteLock: async <T,>(fn: () => Promise<T>) => fn(),
}))

import { POST } from './route'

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
