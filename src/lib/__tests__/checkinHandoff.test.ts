import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { QuestionnaireData, Reservation, RosterEntry } from '@/types'
import { invalidateReadCache } from '@/lib/readCache'
import { RateLimitedError } from '@/lib/withRetry'

const memory = vi.hoisted(() => ({
  qs: [] as QuestionnaireData[],
  rs: [] as Reservation[],
  roster: [] as RosterEntry[],
  items: [] as { id: string; questionnaireId: string; createdAt: string; expiresAt: string }[],
  enqueue: vi.fn(),
  dismiss: vi.fn(),
  staffUser: vi.fn(),
  readQuestionnaires: vi.fn(),
  readReservations: vi.fn(),
  readRoster: vi.fn(),
}))
vi.mock('@/lib/dataStore', () => ({ store: { getQuestionnaires: async () => memory.qs, getReservations: async () => memory.rs, getRoster: async () => memory.roster } }))
vi.mock('@/lib/listReads', () => ({ getQuestionnairesForList: memory.readQuestionnaires, getReservationsForList: memory.readReservations, getRosterForList: memory.readRoster }))
vi.mock('@/lib/checkinHandoffStore', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/checkinHandoffStore')>(), listCheckinHandoffs: async () => memory.items, enqueueCheckinHandoff: memory.enqueue, dismissCheckinHandoff: memory.dismiss }))
vi.mock('@/lib/session', () => ({ SESSION_COOKIE: 'odp_session', verifySessionToken: async (token: string) => token === 'db-staff' ? { email: 'staff@example.test', userId: 'U1', sessionVersion: 1 } : token === 'staff' ? { email: 'staff@example.test' } : null }))
vi.mock('@/lib/staffAccounts', () => ({ getStaffUserById: memory.staffUser }))
import { GET, POST, DELETE } from '@/app/api/checkin-handoff/route'

function request(method: string, body?: unknown, authenticated = true, origin = 'https://example.test', summary = false) {
  return new NextRequest(`https://example.test/api/checkin-handoff${summary ? '?summary=1' : ''}`, { method, headers: { ...(authenticated ? { cookie: 'odp_session=staff' } : {}), origin, 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-04T01:00:00Z'))
  vi.stubEnv('DATA_STORE', 'json')
  vi.stubEnv('SESSION_SECRET', 'test-only')
  memory.qs = [{ id: 'Q1', reservationId: 'R1', lastName: '山田', firstName: '花子', qrToken: 'valid-token-with-128-bits-or-more', qrExpiresAt: '2026-11-04T15:00:00Z', qrUsed: false } as QuestionnaireData]
  memory.rs = [{ id: 'R1', diveDate: '2026-11-04', status: 'confirmed' } as Reservation]
  memory.roster = []
  memory.items = [{ id: '00000000-0000-4000-8000-000000000001', questionnaireId: 'Q1', createdAt: '2026-11-04T01:00:00Z', expiresAt: '2026-11-04T15:00:00Z' }]
  vi.clearAllMocks()
  invalidateReadCache()
  memory.readQuestionnaires.mockReset().mockResolvedValue(memory.qs)
  memory.readReservations.mockReset().mockResolvedValue(memory.rs)
  memory.readRoster.mockReset().mockResolvedValue(memory.roster)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

it('requires staff authentication for all operations', async () => {
  expect((await GET(request('GET', undefined, false))).status).toBe(401)
  expect((await POST(request('POST', { qrToken: 'valid-token-with-128-bits-or-more' }, false))).status).toBe(401)
  expect((await DELETE(request('DELETE', { id: memory.items[0].id }, false))).status).toBe(401)
  expect(memory.enqueue).not.toHaveBeenCalled()
})
it('rejects cross-origin writes', async () => {
  expect((await POST(request('POST', { qrToken: 'valid-token-with-128-bits-or-more' }, true, 'https://other.test'))).status).toBe(403)
  expect((await DELETE(request('DELETE', { id: memory.items[0].id }, true, 'https://other.test'))).status).toBe(403)
})
it.each([{ status: 'disabled', sessionVersion: 1 }, { status: 'active', sessionVersion: 2 }])('rejects inactive or revoked database sessions %j', async user => {
  memory.staffUser.mockResolvedValue({ id: 'U1', email: 'staff@example.test', ...user })
  for (const method of ['GET', 'POST', 'DELETE'] as const) {
    const req = request(method, method === 'GET' ? undefined : { qrToken: 'valid-token-with-128-bits-or-more' })
    req.cookies.set('odp_session', 'db-staff')
    const handler = { GET, POST, DELETE }[method]
    expect((await handler(req)).status).toBe(401)
  }
  expect(memory.enqueue).not.toHaveBeenCalled()
  expect(memory.dismiss).not.toHaveBeenCalled()
})
it('enqueues without using the QR and returns only a name', async () => {
  const result = await POST(request('POST', { qrToken: 'valid-token-with-128-bits-or-more' }))
  expect(result.status).toBe(200)
  expect(await result.json()).toEqual({ name: '山田 花子' })
  expect(result.headers.get('cache-control')).toBe('no-store')
  expect(memory.enqueue).toHaveBeenCalledWith('Q1', '2026-11-04T15:00:00Z')
  expect(memory.qs[0].qrUsed).toBe(false)
})
it.each(['unknown', 'used', 'expired', 'cancelled', 'pending', 'completed', 'future'])('rejects %s QR without enqueueing', async reason => {
  if (reason === 'used') memory.qs[0].qrUsed = true
  if (reason === 'expired') memory.qs[0].qrExpiresAt = '2026-11-04T00:00:00Z'
  if (reason === 'cancelled') memory.rs[0].status = 'STS-04'
  if (reason === 'pending') memory.rs[0].status = 'STS-01'
  if (reason === 'completed') memory.rs[0].status = 'STS-05'
  if (reason === 'future') memory.rs[0].diveDate = '2026-11-05'
  const result = await POST(request('POST', { qrToken: reason === 'unknown' ? 'other' : 'valid-token-with-128-bits-or-more' }))
  expect(result.status).toBe(400)
  expect(memory.enqueue).not.toHaveBeenCalled()
})
it('lists minimal data and removes checked-in, cancelled and expired entries from the response', async () => {
  expect(await (await GET(request('GET'))).json()).toEqual({ items: [{ id: memory.items[0].id, questionnaireId: 'Q1', name: '山田 花子', createdAt: '2026-11-04T01:00:00Z' }], pollIntervalMs: 5000 })
  memory.roster.push({ questionnaireId: 'Q1' } as RosterEntry)
  expect(await (await GET(request('GET'))).json()).toEqual({ items: [], pollIntervalMs: 5000 })
  expect((await POST(request('POST', { qrToken: memory.qs[0].qrToken }))).status).toBe(400)
  memory.roster.pop()
  memory.rs[0].status = 'cancelled'
  expect(await (await GET(request('GET'))).json()).toEqual({ items: [], pollIntervalMs: 5000 })
  memory.rs[0].status = 'confirmed'
  memory.qs[0].qrExpiresAt = '2026-11-04T00:00:00Z'
  expect(await (await GET(request('GET'))).json()).toEqual({ items: [], pollIntervalMs: 5000 })
})
it('avoids reading reservations and questionnaires when no handoffs are queued', async () => {
  memory.items = []
  expect(await (await GET(request('GET'))).json()).toEqual({ items: [], pollIntervalMs: 5000 })
  expect(memory.readQuestionnaires).not.toHaveBeenCalled()
  expect(memory.readReservations).not.toHaveBeenCalled()
  expect(memory.readRoster).not.toHaveBeenCalled()
})
it('shares only the Sheets count within the summary cache and returns an error after live reads fail', async () => {
  vi.stubEnv('DATA_STORE', 'sheets')
  const summary = () => GET(request('GET', undefined, true, 'https://example.test', true))

  const result = await summary()
  expect(await result.json()).toEqual({ count: 1, pollIntervalMs: 120_000 })
  expect(result.headers.get('cache-control')).toBe('no-store')
  vi.advanceTimersByTime(10_000)
  expect(await (await summary()).json()).toEqual({ count: 1, pollIntervalMs: 120_000 })
  expect(memory.readQuestionnaires).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(21_000)
  memory.readQuestionnaires.mockRejectedValue(new RateLimitedError('test quota reached'))
  expect((await summary()).status).toBe(503)
})

it('requires read permission for the summary response', async () => {
  expect((await GET(request('GET', undefined, false, 'https://example.test', true))).status).toBe(401)
  expect(memory.readQuestionnaires).not.toHaveBeenCalled()
})
it('keeps QR-only legacy check-in waiting for manual matching until the roster contains the questionnaire', async () => {
  memory.qs[0].qrUsed = true
  expect((await (await GET(request('GET'))).json()).items).toEqual([expect.objectContaining({ questionnaireId: 'Q1', manual: true })])
  memory.roster.push({ questionnaireId: 'Q1' } as RosterEntry)
  expect((await (await GET(request('GET'))).json()).items).toEqual([])
})
it.each(['replaced', 'cancelled'] as const)('excludes %s participants from the queue and refuses new handoffs', async participantStatus => {
  memory.qs[0].participantStatus = participantStatus
  expect((await (await GET(request('GET'))).json()).items).toEqual([])
  expect((await POST(request('POST', { qrToken: memory.qs[0].qrToken }))).status).toBe(400)
  expect(memory.enqueue).not.toHaveBeenCalled()
})
it('keeps a held participant visible with only the hold flag until it is cleared or check-in is complete', async () => {
  memory.qs[0].checkinHoldReason = '本人確認の再照合が必要'
  const listed = await (await GET(request('GET'))).json()
  expect(listed.items).toEqual([{
    id: memory.items[0].id,
    questionnaireId: 'Q1',
    name: '山田 花子',
    createdAt: memory.items[0].createdAt,
    held: true,
  }])
  memory.qs[0].checkinHoldReason = ''
  const released = await (await GET(request('GET'))).json()
  expect(released.items).toHaveLength(1)
  expect(released.items[0]).not.toHaveProperty('held')
  memory.roster.push({ questionnaireId: 'Q1' } as RosterEntry)
  expect((await (await GET(request('GET'))).json()).items).toEqual([])
})
it('dismisses without changing check-in state', async () => {
  expect((await DELETE(request('DELETE', { id: memory.items[0].id }))).status).toBe(200)
  expect(memory.dismiss).toHaveBeenCalledWith(memory.items[0].id)
  expect(memory.qs[0].qrUsed).toBe(false)
})
it.each([['json', 5000], ['postgres', 5000], ['sheets', 15000], ['', 15000]])('returns the polling interval for %s storage', async (backend, interval) => {
  vi.stubEnv('DATA_STORE', String(backend))
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL', 'test@example.test')
  vi.stubEnv('GOOGLE_PRIVATE_KEY', 'test-key')
  vi.stubEnv('GOOGLE_SPREADSHEET_ID', 'test-sheet')
  expect((await (await GET(request('GET'))).json()).pollIntervalMs).toBe(interval)
})
