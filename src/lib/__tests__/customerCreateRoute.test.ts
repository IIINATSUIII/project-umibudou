import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer } from '@/types'

const mock = vi.hoisted(() => ({
  getCustomers: vi.fn(),
  addCustomer: vi.fn(),
  lock: vi.fn(),
  requirePermission: vi.fn(),
}))
vi.mock('@/lib/dataStore', () => ({
  store: { getCustomers: mock.getCustomers, addCustomer: mock.addCustomer },
}))
vi.mock('@/lib/storeLock', () => ({
  withStoreWriteLock: mock.lock,
  StoreBusyError: class StoreBusyError extends Error {},
}))
vi.mock('@/lib/staffAuth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/staffAuth')>('@/lib/staffAuth')
  return { ...actual, requireStaffSession: mock.requirePermission, requirePermission: mock.requirePermission }
})

import { POST } from '@/app/api/customers/route'

const existing: Customer = {
  id: 'C-1', lastName: '山田', firstName: '太郎', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ',
  phone: '090-1111-2222', email: 'taro@example.com', lastVisit: '2026-10-01', visitCount: 3,
  hasCCard: false, cCardType: '', totalDives: null, healthNotes: '', guideNotes: '', birthDate: '1985-04-01',
}

function post(body: unknown) {
  return new NextRequest('http://localhost/api/customers', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  mock.requirePermission.mockResolvedValue({ ok: true, session: { email: 'staff@example.com' } })
  mock.lock.mockImplementation(async (work: () => Promise<unknown>) => work())
  mock.getCustomers.mockResolvedValue([existing])
  mock.addCustomer.mockResolvedValue(undefined)
})
afterEach(() => vi.resetAllMocks())

it('登録すると 201 で作成した顧客を返し、IDや来店回数はサーバーが決める', async () => {
  const response = await POST(post({
    lastName: '佐藤', firstName: '一郎', phone: '080-3333-4444',
    id: 'C-hijack', visitCount: 99, lastVisit: '2026-01-01', mergedIntoCustomerId: 'C-1',
  }))

  expect(response.status).toBe(201)
  const body = await response.json()
  expect(body.customer.id).toMatch(/^C-[0-9a-f-]{36}$/)
  expect(body.customer.id).not.toBe('C-hijack')
  expect(mock.addCustomer).toHaveBeenCalledTimes(1)
  const saved = mock.addCustomer.mock.calls[0][0] as Customer
  expect(saved).toMatchObject({ id: body.customer.id, lastName: '佐藤', visitCount: 0, lastVisit: '' })
  expect(saved.mergedIntoCustomerId).toBeUndefined()
  expect(mock.lock).toHaveBeenCalledTimes(1)
  expect(response.headers.get('cache-control')).toBe('no-store')
})

it('入力に誤りがあれば 400 で項目ごとのエラーを返し、保存しない', async () => {
  const response = await POST(post({ lastName: '', firstName: '一郎', email: 'bad' }))

  expect(response.status).toBe(400)
  const body = await response.json()
  expect(body.error).toBe('VALIDATION_ERROR')
  expect(body.fields).toMatchObject({ lastName: expect.any(String), email: expect.any(String) })
  expect(mock.addCustomer).not.toHaveBeenCalled()
})

it('配列などオブジェクト以外の本文は 400', async () => {
  const response = await POST(post(['x']))
  expect(response.status).toBe(400)
  expect(mock.addCustomer).not.toHaveBeenCalled()
})

it('同一人物の可能性がある顧客がいれば 409 で候補を返し、保存しない', async () => {
  const response = await POST(post({ lastName: '山田', firstName: '花子', phone: '090-1111-2222' }))

  expect(response.status).toBe(409)
  const body = await response.json()
  expect(body.error).toBe('DUPLICATE_CANDIDATES')
  expect(body.candidates).toEqual([
    expect.objectContaining({ id: 'C-1', lastName: '山田', reasons: expect.stringContaining('電話番号') }),
  ])
  // 候補には照合と確認に必要な項目だけを返す
  expect(body.candidates[0]).not.toHaveProperty('guideNotes')
  expect(body.candidates[0]).not.toHaveProperty('healthNotes')
  expect(mock.addCustomer).not.toHaveBeenCalled()
})

it('別人と確認して confirmDuplicate で再送すると登録する', async () => {
  const response = await POST(post({
    lastName: '山田', firstName: '花子', phone: '090-1111-2222', confirmDuplicate: true,
  }))

  expect(response.status).toBe(201)
  expect(mock.addCustomer).toHaveBeenCalledWith(expect.objectContaining({ firstName: '花子', phone: '090-1111-2222' }))
})

it('生年月日がなくても、氏名が一致する顧客がいれば 409 で確認を求める', async () => {
  const response = await POST(post({ lastName: '山田', firstName: '太郎', phone: '080-9999-0000' }))
  expect(response.status).toBe(409)
  expect((await response.json()).candidates).toEqual([expect.objectContaining({ id: 'C-1', reasons: '氏名が一致' })])
  expect(mock.addCustomer).not.toHaveBeenCalled()
})

it('壊れた JSON の本文は 500 ではなく 400 で返す', async () => {
  const req = new NextRequest('http://localhost/api/customers', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{',
  })
  const response = await POST(req)
  expect(response.status).toBe(400)
  expect((await response.json()).error).toBe('INVALID_REQUEST')
})

describe('照合と追加を1回で行えるストア（PostgreSQL）', () => {
  it('ストアのトランザクション内で照合して追加し、共有ロックは使わない', async () => {
    const addCustomerUnlessDuplicate = vi.fn(async (customer: Customer, find: (all: Customer[]) => unknown[]) => {
      const candidates = find([existing])
      return candidates.length ? { status: 'duplicate' as const, candidates } : { status: 'created' as const }
    })
    const { store } = await import('@/lib/dataStore')
    Object.assign(store, { addCustomerUnlessDuplicate })
    try {
      const duplicate = await POST(post({ lastName: '山田', firstName: '花子', phone: '090-1111-2222' }))
      expect(duplicate.status).toBe(409)
      const created = await POST(post({ lastName: '佐藤', firstName: '一郎', phone: '080-3333-4444' }))
      expect(created.status).toBe(201)
      expect(addCustomerUnlessDuplicate).toHaveBeenCalledTimes(2)
      expect(addCustomerUnlessDuplicate.mock.calls[1][0]).toMatchObject({ lastName: '佐藤', visitCount: 0 })
      expect(mock.lock).not.toHaveBeenCalled()
      expect(mock.addCustomer).not.toHaveBeenCalled()
    } finally {
      delete (store as { addCustomerUnlessDuplicate?: unknown }).addCustomerUnlessDuplicate
    }
  })
})

it('統合済みの顧客は重複候補にしない', async () => {
  mock.getCustomers.mockResolvedValue([{ ...existing, mergedIntoCustomerId: 'C-9' }])
  const response = await POST(post({ lastName: '山田', firstName: '花子', phone: '090-1111-2222' }))
  expect(response.status).toBe(201)
})

it('権限がなければ本文を読まずに拒否する', async () => {
  mock.requirePermission.mockResolvedValue({
    ok: false,
    response: new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
  })
  const req = post({ lastName: '佐藤', firstName: '一郎', phone: '080-3333-4444' })
  const parse = vi.spyOn(req, 'json')

  const response = await POST(req)

  expect(response.status).toBe(403)
  expect(parse).not.toHaveBeenCalled()
  expect(mock.getCustomers).not.toHaveBeenCalled()
  expect(mock.addCustomer).not.toHaveBeenCalled()
})
