import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const worker = vi.hoisted(() => vi.fn())
const cleanup = vi.hoisted(() => vi.fn())
vi.mock('@/lib/dataStore', () => ({ USE_POSTGRES: true }))
vi.mock('@/lib/sheetsOutboxWorker', () => ({ runSheetsOutboxWorker: worker }))
vi.mock('@/lib/questionnaireDraftStore', () => ({ cleanupExpiredQuestionnaireDrafts: cleanup }))
import { GET, POST } from '@/app/api/cron/sheets-outbox/route'
import { POST as cleanupDrafts } from '@/app/api/cron/questionnaire-drafts/route'

beforeEach(() => {
  vi.stubEnv('CRON_SECRET', 'cron-only-test-secret')
  vi.stubEnv('SHEETS_SYNC_ENABLED', 'true')
  worker.mockReset().mockResolvedValue({ delivered: 0 })
  cleanup.mockReset().mockResolvedValue(2)
})
afterEach(() => vi.unstubAllEnvs())

it.each([GET, POST])('accepts the cron bearer without a staff cookie', async (handle) => {
  const response = await handle(new NextRequest('http://localhost/api/cron/sheets-outbox', {
    headers: { authorization: 'Bearer cron-only-test-secret' },
  }))
  expect(response.status).toBe(200)
  expect(worker).toHaveBeenCalledTimes(1)
})

const invalidHeaders: Record<string, string>[] = [
  {}, { cookie: 'odp_session=staff-session' }, { authorization: 'Bearer wrong-secret' },
]
it.each(invalidHeaders)(
  'rejects missing or invalid service credentials: %j', async (headers) => {
    const response = await POST(new NextRequest('http://localhost/api/cron/sheets-outbox', { headers }))
    expect(response.status).toBe(401)
    expect(worker).not.toHaveBeenCalled()
  },
)

it.each(invalidHeaders)(
  'draft cleanup rejects missing or invalid service credentials: %j', async (headers) => {
    const response = await cleanupDrafts(new NextRequest('http://localhost/api/cron/questionnaire-drafts', { headers }))
    expect(response.status).toBe(401)
    expect(cleanup).not.toHaveBeenCalled()
  },
)

it('draft cleanup accepts the cron bearer and only reports the number deleted', async () => {
  const response = await cleanupDrafts(new NextRequest('http://localhost/api/cron/questionnaire-drafts', {
    headers: { authorization: 'Bearer cron-only-test-secret' },
  }))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ deleted: 2 })
  expect(cleanup).toHaveBeenCalledTimes(1)
})

it('refuses to run when CRON_SECRET is absent', async () => {
  vi.stubEnv('CRON_SECRET', '')
  const response = await GET(new NextRequest('http://localhost/api/cron/sheets-outbox', {
    headers: { authorization: 'Bearer cron-only-test-secret' },
  }))
  expect(response.status).toBe(401)
  expect(worker).not.toHaveBeenCalled()
})

it('refuses to run when Sheets sync is disabled', async () => {
  vi.stubEnv('SHEETS_SYNC_ENABLED', 'false')
  const response = await GET(new NextRequest('http://localhost/api/cron/sheets-outbox', {
    headers: { authorization: 'Bearer cron-only-test-secret' },
  }))
  expect(response.status).toBe(503)
  expect(worker).not.toHaveBeenCalled()
})
