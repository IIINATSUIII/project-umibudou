import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer, RosterEntry } from '@/types'

const mock = vi.hoisted(() => ({
  getCustomers: vi.fn(),
  getRoster: vi.fn(),
  getQuestionnaires: vi.fn(),
  updateCustomer: vi.fn(),
  lock: vi.fn(),
  requirePermission: vi.fn(),
  hasPermission: vi.fn(),
}))
vi.mock('@/lib/dataStore', () => ({
  USES_SHEETS_STORE: false,
  store: {
    getCustomers: mock.getCustomers,
    getRoster: mock.getRoster,
    getQuestionnaires: mock.getQuestionnaires,
    updateCustomer: mock.updateCustomer,
  },
}))
vi.mock('@/lib/storeLock', () => ({
  withStoreWriteLock: mock.lock,
  StoreBusyError: class StoreBusyError extends Error {},
}))
vi.mock('@/lib/permissions', async () => {
  const actual = await vi.importActual<typeof import('@/lib/permissions')>('@/lib/permissions')
  return { ...actual, hasPermission: mock.hasPermission }
})
vi.mock('@/lib/staffAuth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/staffAuth')>('@/lib/staffAuth')
  return { ...actual, requirePermission: mock.requirePermission }
})

import { GET, POST } from '@/app/api/customers/visit-review/route'
import { DataStoreConflictError } from '@/lib/dataStoreErrors'

const UPDATED_AT = '2026-12-01T00:00:00.000Z'
const customer = {
  id: 'C-1', lastName: '山田', firstName: '太郎', phone: '090-1111-2222', email: 'taro@example.com',
  visitCount: 3, countedReservationIds: '["R-1","R-cancelled"]', lastVisit: '2026-11-20',
  healthNotes: '高血圧', guideNotes: '', updatedAt: UPDATED_AT,
} as Customer
const roster = [{ customerId: 'C-1', reservationId: 'R-1', diveDate: '2026-10-01' }] as RosterEntry[]

function post(body: unknown) {
  return new NextRequest('http://localhost/api/customers/visit-review', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  mock.requirePermission.mockResolvedValue({ ok: true, session: { email: 'staff@example.com' } })
  mock.hasPermission.mockReturnValue(true)
  mock.getCustomers.mockResolvedValue([customer])
  mock.getRoster.mockResolvedValue(roster)
  mock.getQuestionnaires.mockResolvedValue([])
  mock.updateCustomer.mockResolvedValue(undefined)
  mock.lock.mockImplementation(async (work: () => Promise<unknown>) => work())
})
afterEach(() => vi.resetAllMocks())

it('GET はずれている顧客を返し、連絡先・健康情報は返さない', async () => {
  const response = await GET(new NextRequest('http://localhost/api/customers/visit-review'))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const body = await response.json()
  expect(body.rows).toEqual([expect.objectContaining({ customerId: 'C-1', visitCount: 3, rosterVisitCount: 1 })])
  expect(JSON.stringify(body)).not.toContain('090-1111-2222')
  expect(JSON.stringify(body)).not.toContain('高血圧')
})

it('名簿の閲覧権限がなければ 403 で、データを読まない', async () => {
  mock.hasPermission.mockImplementation((_s: unknown, permission: string) => permission !== 'roster.read')
  expect((await GET(new NextRequest('http://localhost/api/customers/visit-review'))).status).toBe(403)
  expect((await POST(post({ customerId: 'C-1', expectedUpdatedAt: UPDATED_AT }))).status).toBe(403)
  expect(mock.getCustomers).not.toHaveBeenCalled()
  expect(mock.updateCustomer).not.toHaveBeenCalled()
})

it('POST は顧客台帳の編集権限で確認する', async () => {
  await POST(post({ customerId: 'C-1', expectedUpdatedAt: UPDATED_AT }))
  expect(mock.requirePermission).toHaveBeenCalledWith(expect.anything(), 'customers.write')
})

it('POST で来店回数・加算済み予約・最終来店日を名簿に合わせる', async () => {
  const response = await POST(post({ customerId: 'C-1', expectedUpdatedAt: UPDATED_AT }))
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ customerId: 'C-1', action: 'align', visitCount: 1, lastVisit: '2026-10-01' })
  expect(mock.updateCustomer).toHaveBeenCalledWith(
    'C-1',
    expect.objectContaining({
      visitCount: 1,
      countedReservationIds: '["R-1"]',
      countedQuestionnaireIds: '[]',
      lastVisit: '2026-10-01',
      visitCountReview: '',
      updatedAt: expect.any(String),
    }),
    UPDATED_AT,
  )
  expect(mock.lock).toHaveBeenCalledTimes(1)
})

it('一覧を開いた後に台帳が変わっていたら 409 で、更新しない', async () => {
  const response = await POST(post({ customerId: 'C-1', expectedUpdatedAt: '2026-11-30T00:00:00.000Z' }))
  expect(response.status).toBe(409)
  expect(mock.updateCustomer).not.toHaveBeenCalled()
})

it('保存時の競合（PostgreSQL の更新日時チェック）も 409 にする', async () => {
  mock.updateCustomer.mockRejectedValue(new DataStoreConflictError())
  expect((await POST(post({ customerId: 'C-1', expectedUpdatedAt: UPDATED_AT }))).status).toBe(409)
})

it('統合済み・見つからない顧客は更新しない', async () => {
  mock.getCustomers.mockResolvedValue([{ ...customer, mergedIntoCustomerId: 'C-9' }])
  expect((await POST(post({ customerId: 'C-1', expectedUpdatedAt: UPDATED_AT }))).status).toBe(409)
  expect((await POST(post({ customerId: 'C-x', expectedUpdatedAt: UPDATED_AT }))).status).toBe(404)
  expect(mock.updateCustomer).not.toHaveBeenCalled()
})

it('本文が壊れている・顧客や更新日時がないときは 400', async () => {
  const broken = new NextRequest('http://localhost/api/customers/visit-review', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{',
  })
  expect((await POST(broken)).status).toBe(400)
  expect((await POST(post({}))).status).toBe(400)
  expect((await POST(post({ customerId: 'C-1' }))).status).toBe(400)
  expect(mock.updateCustomer).not.toHaveBeenCalled()
})

it('「回数を入力」で来店回数・最終来店日を保存し、確認済みとして記録する（加算済み予約は変えない）', async () => {
  const response = await POST(post({
    customerId: 'C-1', expectedUpdatedAt: UPDATED_AT, action: 'set', visitCount: '219', lastVisit: '2026-11-20',
  }))
  expect(response.status).toBe(200)
  const delta = mock.updateCustomer.mock.calls[0][1] as Partial<Customer>
  expect(delta).toMatchObject({ visitCount: 219, lastVisit: '2026-11-20' })
  expect(delta).not.toHaveProperty('countedReservationIds')
  expect(JSON.parse(delta.visitCountReview!)).toMatchObject({
    visitCount: 219, rosterVisitCount: 1, reviewedBy: 'staff@example.com',
  })
})

it('「回数を入力」で名簿より少ない回数は 400 で項目ごとのエラーを返し、保存しない', async () => {
  const response = await POST(post({
    customerId: 'C-1', expectedUpdatedAt: UPDATED_AT, action: 'set', visitCount: '0', lastVisit: '',
  }))
  expect(response.status).toBe(400)
  const body = await response.json()
  expect(body.error).toBe('VALIDATION_ERROR')
  expect(body.fields).toMatchObject({ visitCount: expect.any(String), lastVisit: expect.any(String) })
  expect(mock.updateCustomer).not.toHaveBeenCalled()
})

it('「このままでよい」は回数を変えず、確認済みの記録だけを保存する', async () => {
  const response = await POST(post({ customerId: 'C-1', expectedUpdatedAt: UPDATED_AT, action: 'keep' }))
  expect(response.status).toBe(200)
  const delta = mock.updateCustomer.mock.calls[0][1] as Partial<Customer>
  expect(Object.keys(delta).sort()).toEqual(['updatedAt', 'visitCountReview'])
  expect(JSON.parse(delta.visitCountReview!)).toMatchObject({ visitCount: 3, rosterVisitCount: 1 })
})

it('GET は名簿で数える予約と、確認済みかどうかを返す', async () => {
  mock.getRoster.mockResolvedValue([{ ...roster[0], name: '別人 花子', course: '体験' }])
  const body = await (await GET(new NextRequest('http://localhost/api/customers/visit-review'))).json()
  expect(body.rows[0]).toMatchObject({
    rosterVisits: [{ reservationId: 'R-1', diveDate: '2026-10-01', course: '体験', name: '別人 花子' }],
    reviewed: false,
  })
})

it('不明な操作は 400', async () => {
  expect((await POST(post({ customerId: 'C-1', expectedUpdatedAt: UPDATED_AT, action: 'delete' }))).status).toBe(400)
  expect(mock.updateCustomer).not.toHaveBeenCalled()
})
