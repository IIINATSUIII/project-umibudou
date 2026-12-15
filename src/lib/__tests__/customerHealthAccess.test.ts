import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer } from '@/types'
import type { PermissionKey } from '@/lib/permissions'
import {
  canAccessCustomerHealth,
  dropCustomerHealthInput,
  redactCustomerHealth,
} from '@/lib/customerHealthAccess'

const mock = vi.hoisted(() => ({
  getCustomers: vi.fn(),
  searchCustomers: vi.fn(),
  addCustomer: vi.fn(),
  updateCustomer: vi.fn(),
  lock: vi.fn(),
  requirePermission: vi.fn(),
}))
vi.mock('@/lib/dataStore', () => ({
  store: {
    getCustomers: mock.getCustomers,
    searchCustomers: mock.searchCustomers,
    addCustomer: mock.addCustomer,
    updateCustomer: mock.updateCustomer,
  },
}))
vi.mock('@/lib/storeLock', () => ({
  withStoreWriteLock: mock.lock,
  StoreBusyError: class StoreBusyError extends Error {},
}))
vi.mock('@/lib/staffAuth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/staffAuth')>('@/lib/staffAuth')
  return { ...actual, requireStaffSession: mock.requirePermission, requirePermission: mock.requirePermission }
})

import { GET, PATCH, POST } from '@/app/api/customers/route'

const customer: Customer = {
  id: 'C-1', lastName: '山田', firstName: '太郎', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ',
  phone: '090-1111-2222', email: 'taro@example.com', lastVisit: '2026-10-01', visitCount: 3,
  hasCCard: false, cCardType: '', totalDives: null, healthNotes: '高血圧、服薬：降圧剤', guideNotes: '耳抜きが苦手',
  birthDate: '1985-04-01', updatedAt: '2026-10-01T00:00:00.000Z',
}

const LEDGER_ONLY: PermissionKey[] = ['customers.read', 'customers.write']
const WITH_HEALTH: PermissionKey[] = ['customers.read', 'customers.write', 'questionnaires.read']

function signIn(permissions: PermissionKey[]) {
  mock.requirePermission.mockResolvedValue({
    ok: true,
    session: { email: 'staff@example.com', userId: 'u-1', role: 'staff', sessionVersion: 0, permissions },
  })
}

function request(method: string, body?: unknown, url = 'http://localhost/api/customers') {
  return new NextRequest(url, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

beforeEach(() => {
  mock.lock.mockImplementation(async (work: () => Promise<unknown>) => work())
  mock.getCustomers.mockResolvedValue([customer])
  mock.searchCustomers.mockResolvedValue([customer])
  mock.addCustomer.mockResolvedValue(undefined)
  mock.updateCustomer.mockResolvedValue(undefined)
})
afterEach(() => vi.resetAllMocks())

describe('customerHealthAccess', () => {
  it('問診・健康情報の閲覧権限があるときだけ健康情報を扱える', () => {
    expect(canAccessCustomerHealth({ permissions: WITH_HEALTH })).toBe(true)
    expect(canAccessCustomerHealth({ permissions: LEDGER_ONLY })).toBe(false)
    // 旧方式のセッション（権限一覧なし）は従来どおり通常スタッフの権限で判定する
    expect(canAccessCustomerHealth({ role: 'staff' })).toBe(true)
  })

  it('権限がなければ healthNotes だけを空にし、元のオブジェクトは変えない', () => {
    const redacted = redactCustomerHealth(customer, { permissions: LEDGER_ONLY })
    expect(redacted.healthNotes).toBe('')
    expect(redacted.guideNotes).toBe('耳抜きが苦手')
    expect(customer.healthNotes).toBe('高血圧、服薬：降圧剤')
    expect(redactCustomerHealth(customer, { permissions: WITH_HEALTH })).toBe(customer)
  })

  it('権限がなければ保存する差分から healthNotes を取り除く', () => {
    expect(dropCustomerHealthInput({ healthNotes: '', phone: '1' }, { permissions: LEDGER_ONLY })).toEqual({ phone: '1' })
    expect(dropCustomerHealthInput({ healthNotes: 'x' }, { permissions: WITH_HEALTH })).toEqual({ healthNotes: 'x' })
  })
})

describe('GET /api/customers', () => {
  it('顧客台帳の権限だけでは健康情報を返さない', async () => {
    signIn(LEDGER_ONLY)
    const body = await (await GET(request('GET'))).json()
    expect(body[0].healthNotes).toBe('')
    expect(body[0].guideNotes).toBe('耳抜きが苦手')
  })

  it('検索結果でも健康情報を返さない', async () => {
    signIn(LEDGER_ONLY)
    const body = await (await GET(request('GET', undefined, 'http://localhost/api/customers?q=山田'))).json()
    expect(body[0].healthNotes).toBe('')
  })

  it('問診・健康情報の閲覧権限があれば健康情報を返す', async () => {
    signIn(WITH_HEALTH)
    const body = await (await GET(request('GET'))).json()
    expect(body[0].healthNotes).toBe('高血圧、服薬：降圧剤')
  })
})

describe('PATCH /api/customers', () => {
  it('権限がない画面から空の healthNotes が送られても、既存の健康情報を消さない', async () => {
    signIn(LEDGER_ONLY)
    const response = await PATCH(request('PATCH', {
      id: 'C-1', expectedUpdatedAt: customer.updatedAt, phone: '090-9999-0000', healthNotes: '',
    }))
    expect(response.status).toBe(200)
    const saved = mock.updateCustomer.mock.calls[0][1] as Partial<Customer>
    expect(saved).not.toHaveProperty('healthNotes')
    expect(saved.phone).toBe('090-9999-0000')
    const body = await response.json()
    expect(body.customer.healthNotes).toBe('')
  })

  it('健康情報だけの変更は、権限がなければ更新項目なしとして扱う', async () => {
    signIn(LEDGER_ONLY)
    const response = await PATCH(request('PATCH', { id: 'C-1', healthNotes: '上書き' }))
    expect(response.status).toBe(400)
    expect(mock.updateCustomer).not.toHaveBeenCalled()
  })

  it('権限があれば健康情報を更新できる', async () => {
    signIn(WITH_HEALTH)
    const response = await PATCH(request('PATCH', { id: 'C-1', healthNotes: '特記なし' }))
    expect(response.status).toBe(200)
    expect(mock.updateCustomer.mock.calls[0][1]).toMatchObject({ healthNotes: '特記なし' })
  })

  it('更新の競合（409）の応答でも健康情報を返さない', async () => {
    signIn(LEDGER_ONLY)
    const response = await PATCH(request('PATCH', { id: 'C-1', expectedUpdatedAt: 'old', phone: '1' }))
    expect(response.status).toBe(409)
    expect((await response.json()).customer.healthNotes).toBe('')
  })
})

describe('POST /api/customers', () => {
  it('権限がなければ健康情報を登録せず、応答にも含めない', async () => {
    signIn(LEDGER_ONLY)
    const response = await POST(request('POST', {
      lastName: '佐藤', firstName: '一郎', phone: '080-3333-4444', healthNotes: 'てんかん',
    }))
    expect(response.status).toBe(201)
    expect((mock.addCustomer.mock.calls[0][0] as Customer).healthNotes).toBe('')
    expect((await response.json()).customer.healthNotes).toBe('')
  })
})
