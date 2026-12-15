/**
 * 公開APIの回数制限を、実際の PostgreSQL（public_rate_limits）で確かめる。
 * 実行: npm run test:postgres。TEST_DATABASE_URL がないとき（通常の npm test）はスキップする。
 */
import { randomUUID } from 'node:crypto'
import { afterAll, expect, it, vi } from 'vitest'
import { query } from '@/lib/db'
import { consumePublicQuota } from '@/lib/publicRateLimit'
import { countRecentPublicReservationsByEmail, findReservationByPublicRequestKey } from '@/lib/postgresStore'
import { assertDisposableDatabase } from '../../../scripts/lib/disposable-database.mjs'

const url = process.env.TEST_DATABASE_URL

afterAll(async () => {
  const holder = globalThis as { umibudouPostgresPool?: { end(): Promise<void> } }
  await holder.umibudouPostgresPool?.end()
  delete holder.umibudouPostgresPool
  vi.unstubAllEnvs()
})

it.skipIf(!url)('PostgreSQL では、同時に数えても上限を超えて通さない', async () => {
  assertDisposableDatabase(url!)
  vi.stubEnv('DATABASE_URL', url)
  vi.stubEnv('DATA_STORE', 'postgres')
  vi.stubEnv('PUBLIC_RATE_LIMIT_IN_TESTS', 'true')
  const key = `it-${randomUUID()}`
  const rule = { limit: 3, windowMs: 60 * 60 * 1000 }
  try {
    const results = await Promise.all(Array.from({ length: 8 }, () => consumePublicQuota([{ key, rule }])))
    expect(results.filter((limited) => !limited)).toHaveLength(3)
    const stored = await query<{ count: number }>('SELECT count FROM public_rate_limits WHERE key = $1', [key])
    expect(stored.rows[0].count).toBe(3)
  } finally {
    await query('DELETE FROM public_rate_limits WHERE key = $1', [key])
  }
})

it.skipIf(!url)('PostgreSQL で、同じメールアドレスの最近の公開予約の数と、再送キーの予約を読める', async () => {
  assertDisposableDatabase(url!)
  vi.stubEnv('DATABASE_URL', url)
  const prefix = `R-RL-${randomUUID().slice(0, 8)}`
  const insert = (id: string, email: string, channel: string, createdAt: string, key: string | null) => query(
    `INSERT INTO reservations (id, created_at, updated_at, guest_name, guest_phone, guest_email, dive_date,
       time_slot, course_name, guest_count, status, channel, public_request_key)
     VALUES ($1, $2, $2, '山田', '090', $3, '2099-01-01', 'am', 'ファンダイブ', 1, 'STS-01', $4, $5)`,
    [id, createdAt, email, channel, key],
  )
  const now = Date.now()
  try {
    await insert(`${prefix}-1`, ' Guest@Example.com ', 'hp', new Date(now - 60_000).toISOString(), `${prefix}-key`)
    await insert(`${prefix}-2`, 'guest@example.com', 'hp', new Date(now - 2 * 86_400_000).toISOString(), null)
    await insert(`${prefix}-3`, 'guest@example.com', 'phone', new Date(now - 60_000).toISOString(), null)
    const since = new Date(now - 86_400_000).toISOString()
    expect(await countRecentPublicReservationsByEmail('guest@example.com', since)).toBe(1)
    expect((await findReservationByPublicRequestKey(`${prefix}-key`))?.id).toBe(`${prefix}-1`)
    expect(await findReservationByPublicRequestKey(`${prefix}-missing`)).toBeUndefined()
  } finally {
    await query('DELETE FROM reservations WHERE id LIKE $1', [`${prefix}-%`])
  }
})

