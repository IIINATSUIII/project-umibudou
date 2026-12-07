import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer } from '@/types'

const mock = vi.hoisted(() => ({
  getQuestionnaires: vi.fn(),
  getReservations: vi.fn(),
  getCustomers: vi.fn(),
  getRoster: vi.fn(),
  requirePermission: vi.fn(),
  hasPermission: vi.fn(),
}))
vi.mock('@/lib/dataStore', () => ({
  USES_SHEETS_STORE: false,
  store: {
    getQuestionnaires: mock.getQuestionnaires,
    getReservations: mock.getReservations,
    getCustomers: mock.getCustomers,
    getRoster: mock.getRoster,
  },
}))
vi.mock('@/lib/permissions', async () => {
  const actual = await vi.importActual<typeof import('@/lib/permissions')>('@/lib/permissions')
  return { ...actual, hasPermission: mock.hasPermission }
})
vi.mock('@/lib/staffAuth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/staffAuth')>('@/lib/staffAuth')
  return { ...actual, requirePermission: mock.requirePermission }
})

import { GET } from '@/app/api/questionnaires/visit-history/route'

const customer = {
  id: 'C-1', lastName: '山田', firstName: '太郎', phone: '090-1111-2222', email: 'taro@example.com',
  visitCount: 2, countedReservationIds: '["R-a","R-b"]', lastVisit: '2026-10-01',
  healthNotes: '高血圧', guideNotes: '耳抜きが苦手',
} as Customer

function get(id: string) {
  return new NextRequest(`http://localhost/api/questionnaires/visit-history?id=${encodeURIComponent(id)}`)
}

beforeEach(() => {
  mock.requirePermission.mockResolvedValue({ ok: true, session: { email: 'staff@example.com' } })
  mock.hasPermission.mockReturnValue(true)
  mock.getQuestionnaires.mockResolvedValue([{ id: 'Q-1', reservationId: 'R-today', customerId: 'C-1' }])
  mock.getReservations.mockResolvedValue([{ id: 'R-today', diveDate: '2026-12-07' }])
  mock.getCustomers.mockResolvedValue([customer])
  mock.getRoster.mockResolvedValue([{ customerId: 'C-1', reservationId: 'R-b', diveDate: '2026-10-01' }])
})
afterEach(() => vi.resetAllMocks())

it('来店回数と前回のダイブ日だけを返し、台帳の中身は返さない', async () => {
  const response = await GET(get('Q-1'))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const body = await response.json()
  expect(body).toEqual({ status: 'returning', pastVisits: 2, previousDiveDate: '2026-10-01' })
  const text = JSON.stringify(body)
  expect(text).not.toContain('090-1111-2222')
  expect(text).not.toContain('高血圧')
  expect(text).not.toContain('耳抜き')
})

it('問診が見つからなければ 404', async () => {
  expect((await GET(get('Q-missing'))).status).toBe(404)
})

it('ID がなければ 400 で、データを読まない', async () => {
  expect((await GET(get(''))).status).toBe(400)
  expect(mock.getCustomers).not.toHaveBeenCalled()
})

it('問診の閲覧権限で確認し、権限がなければデータを読まない', async () => {
  mock.requirePermission.mockResolvedValue({
    ok: false,
    response: new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
  })
  const response = await GET(get('Q-1'))
  expect(response.status).toBe(403)
  expect(mock.requirePermission).toHaveBeenCalledWith(expect.anything(), 'questionnaires.read')
  expect(mock.getCustomers).not.toHaveBeenCalled()
  expect(mock.getQuestionnaires).not.toHaveBeenCalled()
})

it('顧客台帳の閲覧権限がなければ 403 で、データを読まない', async () => {
  mock.hasPermission.mockImplementation((_session: unknown, permission: string) => permission !== 'customers.read')
  const response = await GET(get('Q-1'))
  expect(response.status).toBe(403)
  expect(mock.getCustomers).not.toHaveBeenCalled()
  expect(mock.getQuestionnaires).not.toHaveBeenCalled()
})
