import { randomUUID } from 'node:crypto'
import { afterAll, expect, it, vi } from 'vitest'
import { query } from '@/lib/db'
import { DraftLimitExceededError, saveQuestionnaireDraft } from '@/lib/questionnaireDraftStore'
import { assertDisposableDatabase } from '../../../scripts/lib/disposable-database.mjs'

const url = process.env.TEST_DATABASE_URL

afterAll(async () => {
  const holder = globalThis as { umibudouPostgresPool?: { end(): Promise<void> } }
  await holder.umibudouPostgresPool?.end()
  delete holder.umibudouPostgresPool
  vi.unstubAllEnvs()
})

it.skipIf(!url)('PostgreSQL で同時保存しても予約ごとの下書き件数上限を超えない', async () => {
  assertDisposableDatabase(url!)
  vi.stubEnv('DATABASE_URL', url)
  vi.stubEnv('DATA_STORE', 'postgres')
  const reservationId = `R-DRAFT-${randomUUID()}`
  const nowMs = Date.now()

  try {
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => saveQuestionnaireDraft({
      reservationId,
      step: 'basic',
      formData: { lastName: '合成' },
      nowMs,
      expiresAt: new Date(nowMs + 60_000).toISOString(),
      maxDraftsPerReservation: 2,
    })))

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2)
    for (const result of results) {
      if (result.status === 'rejected') expect(result.reason).toBeInstanceOf(DraftLimitExceededError)
    }
    const stored = await query('SELECT id FROM questionnaire_drafts WHERE reservation_id = $1', [reservationId])
    expect(stored.rowCount).toBe(2)
  } finally {
    await query('DELETE FROM questionnaire_drafts WHERE reservation_id = $1', [reservationId])
  }
})
