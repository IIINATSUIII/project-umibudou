// PostgreSQL 保存方式でも、本人確認の 409 は紐付け先の顧客IDを示す（Issue #112）
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const postgres = vi.hoisted(() => ({
  resolveQuestionnaireForCustomer: vi.fn(),
  registerQuestionnaireAsNewCustomer: vi.fn(),
}))

vi.mock('@/lib/dataStore', () => ({ USE_POSTGRES: true, store: postgres }))
vi.mock('@/lib/storeLock', () => ({
  withStoreWriteLock: async <T>(work: () => Promise<T>) => work(),
  StoreBusyError: class StoreBusyError extends Error {},
}))
vi.mock('@/lib/session', () => ({
  SESSION_COOKIE: 'odp_session',
  verifySessionToken: async (token: string) => token === 'staff-session' ? { email: 'staff@example.com' } : null,
}))
vi.mock('@/lib/staffAccounts', () => ({ getStaffUserById: async () => null }))

import { PATCH } from '@/app/api/questionnaires/route'

const patch = (body: Record<string, unknown>) =>
  PATCH(new NextRequest('http://localhost/api/questionnaires', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: 'odp_session=staff-session' },
    body: JSON.stringify(body),
  }))

const MESSAGE = 'この問診票は顧客 C-0009 に紐付け済みです。内容が違う場合は顧客詳細で修正してください。'

beforeEach(() => {
  postgres.resolveQuestionnaireForCustomer.mockResolvedValue({ status: 'customer_conflict', customerId: 'C-0009' })
  postgres.registerQuestionnaireAsNewCustomer.mockResolvedValue({ status: 'customer_conflict', customerId: 'C-0009' })
})

describe('PostgreSQL：本人確認の 409 の文言', () => {
  it.each([
    ['既存顧客への反映', { questionnaireId: 'Q-1', customerId: 'C-0001' }],
    ['新規顧客としての登録', { questionnaireId: 'Q-1', createCustomer: true }],
  ])('%s：紐付け先の顧客IDを示す', async (_, body) => {
    const response = await patch(body)
    expect(response.status).toBe(409)
    expect((await response.json()).error).toBe(MESSAGE)
  })
})
