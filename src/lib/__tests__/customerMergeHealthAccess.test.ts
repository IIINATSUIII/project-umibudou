/** 顧客の統合（POST /api/customers/merge）の応答でも、権限がなければ健康情報を返さない（Issue #203） */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer } from '@/types'
import type { PermissionKey } from '@/lib/permissions'

const mock = vi.hoisted(() => ({ mergeCustomers: vi.fn(), requirePermission: vi.fn() }))
vi.mock('@/lib/dataStore', () => ({ store: { mergeCustomers: mock.mergeCustomers }, USE_POSTGRES: true }))
vi.mock('@/lib/staffAuth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/staffAuth')>('@/lib/staffAuth')
  return { ...actual, requirePermission: mock.requirePermission }
})

import { POST } from '@/app/api/customers/merge/route'

const customer = (id: string): Customer => ({
  id, lastName: '山田', firstName: '太郎', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ', phone: '', email: '',
  lastVisit: '', visitCount: 0, hasCCard: false, cCardType: '', totalDives: null,
  healthNotes: '心臓疾患', guideNotes: 'メモ',
})

async function merge(permissions: PermissionKey[]) {
  mock.requirePermission.mockResolvedValue({ ok: true, session: { email: 's@example.com', userId: 'u', role: 'staff', sessionVersion: 0, permissions } })
  mock.mergeCustomers.mockResolvedValue({ status: 'merged', target: customer('C-1'), source: customer('C-2'), movedQuestionnaires: 1, movedReservations: 1 })
  const response = await POST(new NextRequest('http://localhost/api/customers/merge', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ targetCustomerId: 'C-1', sourceCustomerId: 'C-2' }),
  }))
  return response.json()
}

afterEach(() => vi.resetAllMocks())

describe('POST /api/customers/merge の健康情報', () => {
  it('顧客台帳の権限だけなら、統合後の顧客の健康情報を返さない', async () => {
    const body = await merge(['customers.read', 'customers.write'])
    expect(body.target.healthNotes).toBe('')
    expect(body.source.healthNotes).toBe('')
    expect(body.target.guideNotes).toBe('メモ')
  })

  it('問診・健康情報の閲覧権限があれば返す', async () => {
    const body = await merge(['customers.read', 'customers.write', 'questionnaires.read'])
    expect(body.target.healthNotes).toBe('心臓疾患')
  })
})
