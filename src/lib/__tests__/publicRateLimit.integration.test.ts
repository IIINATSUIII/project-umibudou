/**
 * 公開APIの回数制限を、実際の PostgreSQL（public_rate_limits）で確かめる。
 * 実行: npm run test:postgres。TEST_DATABASE_URL がないとき（通常の npm test）はスキップする。
 */
import { randomUUID } from 'node:crypto'
import { afterAll, expect, it, vi } from 'vitest'
import { query } from '@/lib/db'
import { consumePublicQuota } from '@/lib/publicRateLimit'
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
