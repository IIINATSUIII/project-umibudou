/** 全体の上限に達したとき、受付メールを送らずに保留として記録する（Issue #206） */
import { afterEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  reservations: [] as Record<string, unknown>[],
  emails: [] as Record<string, unknown>[],
}))
vi.mock('@/lib/dataStore', () => ({
  store: {
    getReservations: async () => store.reservations,
    addReservation: async (reservation: Record<string, unknown>) => { store.reservations.push(reservation); return reservation },
    getReservationEmails: async () => store.emails,
    addReservationEmail: async (email: Record<string, unknown>) => { store.emails.push(email) },
  },
}))
vi.mock('@/lib/storeLock', () => ({ withStoreWriteLock: (work: () => Promise<unknown>) => work(), StoreBusyError: class extends Error {} }))

import { createReservation, RECEIPT_HELD_BY_RATE_LIMIT } from '@/lib/reservations'

const input = {
  diveDate: new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }),
  timeSlot: 'morning' as const, courseId: 'CRS-001', guestName: '山田太郎', guestCount: 2,
  guestPhone: '090-1234-5678', guestEmail: 'guest@example.com', channel: 'hp' as const, status: 'STS-01',
}

afterEach(() => { store.reservations.length = 0; store.emails.length = 0 })

describe('受付メールの保留', () => {
  it('保留を指定すると、予約は保存し、メールは送らない状態（dead_letter）で記録する', async () => {
    const saved = await createReservation(input, { sendReceipt: true, requestKey: 'k-1', holdReceipt: true })
    expect(store.reservations).toHaveLength(1)
    expect(store.emails).toHaveLength(1)
    expect(store.emails[0]).toMatchObject({ reservationId: saved.id, status: 'dead_letter', lastError: RECEIPT_HELD_BY_RATE_LIMIT })
  })

  it('保留しなければ、従来どおり送信待ち（pending）で記録する', async () => {
    await createReservation(input, { sendReceipt: true, requestKey: 'k-2' })
    expect(store.emails[0]).toMatchObject({ status: 'pending' })
    expect(store.emails[0]).not.toHaveProperty('lastError')
  })
})
