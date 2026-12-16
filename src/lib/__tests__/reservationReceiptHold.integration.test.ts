/**
 * 受付メールの保留を、実際の PostgreSQL で確かめる（予約と保留のメールが同じトランザクションで保存される）。
 * 実行: npm run test:postgres。TEST_DATABASE_URL がないとき（通常の npm test）はスキップする。
 */
import { randomUUID } from 'node:crypto'
import { afterAll, expect, it, vi } from 'vitest'
import { assertDisposableDatabase } from '../../../scripts/lib/disposable-database.mjs'

const url = process.env.TEST_DATABASE_URL

afterAll(async () => {
  const holder = globalThis as { umibudouPostgresPool?: { end(): Promise<void> } }
  await holder.umibudouPostgresPool?.end()
  delete holder.umibudouPostgresPool
  vi.unstubAllEnvs()
})

it.skipIf(!url)('PostgreSQL で、保留した受付メールは送られない状態で予約と一緒に保存され、スタッフの再送で送信待ちに戻る', async () => {
  assertDisposableDatabase(url!)
  vi.stubEnv('DATABASE_URL', url)
  vi.stubEnv('DATA_STORE', 'postgres')
  vi.resetModules()
  const { createReservation, RECEIPT_HELD_BY_RATE_LIMIT } = await import('@/lib/reservations')
  const { query } = await import('@/lib/db')
  const { retryReservationEmailByReservationId } = await import('@/lib/postgresStore')
  const requestKey = `held-${randomUUID()}`
  const saved = await createReservation({
    diveDate: new Date(Date.now() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }),
    timeSlot: 'morning', courseId: 'CRS-001', guestName: '山田太郎', guestCount: 2,
    guestPhone: '090-1234-5678', guestEmail: 'held@example.com', channel: 'hp', status: 'STS-01',
  }, { sendReceipt: true, requestKey, holdReceipt: true })
  try {
    const email = await query<{ status: string; last_error: string }>('SELECT status, last_error FROM reservation_emails WHERE reservation_id = $1', [saved.id])
    expect(email.rows[0]).toEqual({ status: 'dead_letter', last_error: RECEIPT_HELD_BY_RATE_LIMIT })
    expect(await retryReservationEmailByReservationId(saved.id)).toBe('requeued')
    const requeued = await query<{ status: string }>('SELECT status FROM reservation_emails WHERE reservation_id = $1', [saved.id])
    expect(requeued.rows[0].status).toBe('pending')
  } finally {
    await query('DELETE FROM reservation_emails WHERE reservation_id = $1', [saved.id])
    await query('DELETE FROM reservations WHERE id = $1', [saved.id])
  }
})
