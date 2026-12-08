import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'
import {
  appendPrivacyRequestLog,
  buildCustomerDataInventory,
  parsePrivacyRequestLogs,
} from '../privacyRequests'
import { buildMergedCustomerUpdate } from '../customerMerge'

const { storeMock, authMock } = vi.hoisted(() => ({
  storeMock: {
    getCustomers: vi.fn(),
    updateCustomer: vi.fn(),
    getQuestionnaires: vi.fn(),
    updateQuestionnaire: vi.fn(),
    getReservations: vi.fn(),
    getRoster: vi.fn(),
  },
  authMock: {
    requirePermission: vi.fn(),
  },
}))

vi.mock('@/lib/dataStore', () => ({
  DataStoreError: class DataStoreError extends Error {},
  DataStoreConflictError: class DataStoreConflictError extends Error {},
  USE_POSTGRES: false,
  store: storeMock,
}))

vi.mock('@/lib/staffAuth', () => ({
  requirePermission: authMock.requirePermission,
  staffJson: (body: unknown, init?: ResponseInit) => Response.json(body, init),
}))

import { GET as getCustomers, PATCH as patchCustomer } from '@/app/api/customers/route'
import { GET as getQuestionnaires } from '@/app/api/questionnaires/route'

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 'C-0001',
    lastName: '架空',
    firstName: '太郎',
    lastNameKana: 'カクウ',
    firstNameKana: 'タロウ',
    phone: '090-1234-5678',
    email: 'kaku-taro@example.test',
    lastVisit: '2026-11-01',
    visitCount: 1,
    hasCCard: false,
    cCardType: '',
    totalDives: 0,
    healthNotes: '',
    guideNotes: '',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('個人情報・健康情報の管理運用 (#124)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('権限のない利用者は顧客台帳・問診票の閲覧や更新ができない（403）', async () => {
    authMock.requirePermission.mockResolvedValue({
      ok: false,
      response: Response.json({ error: 'この操作を行う権限がありません' }, { status: 403 }),
    })

    const resCustomerGet = await getCustomers(new NextRequest('http://localhost/api/customers'))
    expect(resCustomerGet.status).toBe(403)
    expect(storeMock.getCustomers).not.toHaveBeenCalled()

    const resCustomerPatch = await patchCustomer(
      new NextRequest('http://localhost/api/customers', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'C-0001', guideNotes: '無権限更新' }),
      }),
    )
    expect(resCustomerPatch.status).toBe(403)
    expect(storeMock.updateCustomer).not.toHaveBeenCalled()

    const resQGet = await getQuestionnaires(new NextRequest('http://localhost/api/questionnaires?id=Q-1'))
    expect(resQGet.status).toBe(403)
  })

  it('架空顧客の訂正・対応記録を保存しても別顧客や問診・同意記録へ波及しない', async () => {
    authMock.requirePermission.mockResolvedValue({
      ok: true,
      session: { email: 'admin@example.test', role: 'owner', permissions: ['customers.write'] },
    })
    const customerA = makeCustomer({ id: 'C-0001', lastName: '架空', firstName: '太郎' })
    const customerB = makeCustomer({ id: 'C-0002', lastName: '別人', firstName: '花子', phone: '090-9999-8888' })
    storeMock.getCustomers.mockResolvedValue([customerA, customerB])
    storeMock.updateCustomer.mockResolvedValue(undefined)

    const req = new NextRequest('http://localhost/api/customers', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'C-0001',
        expectedUpdatedAt: customerA.updatedAt,
        privacyRequest: {
          requestType: 'correction',
          status: 'completed',
          verificationMethod: '登録電話番号への折り返し＋生年月日確認',
          targetScopes: ['customer_ledger', 'sheets_sync'],
          summary: '住所表記の訂正を実施しメールで完了回答済み',
        },
      }),
    })

    const res = await patchCustomer(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    const logs = parsePrivacyRequestLogs(body.customer.privacyRequestLogs)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      recordedBy: 'admin@example.test',
      requestType: 'correction',
      status: 'completed',
      targetScopes: ['customer_ledger', 'sheets_sync'],
    })

    // 更新対象は C-0001 のみ。別顧客や問診・同意記録には一切触れない
    expect(storeMock.updateCustomer).toHaveBeenCalledTimes(1)
    expect(storeMock.updateCustomer.mock.calls[0][0]).toBe('C-0001')
    expect(storeMock.updateQuestionnaire).not.toHaveBeenCalled()
    expect(customerB.privacyRequestLogs).toBeUndefined()
  })

  it('削除依頼の受理時に、対象顧客の関連記録と複製・バックアップ追跡範囲を他顧客と混同せず抽出できる', () => {
    const reservations: Pick<Reservation, 'id' | 'customerId'>[] = [
      { id: 'R-A1', customerId: 'C-0001' },
      { id: 'R-B1', customerId: 'C-0002' },
    ]
    const questionnaires: Pick<QuestionnaireData, 'id' | 'customerId'>[] = [
      { id: 'Q-A1', customerId: 'C-0001' },
      { id: 'Q-A2', customerId: 'C-0001' },
      { id: 'Q-B1', customerId: 'C-0002' },
    ]
    const roster: Pick<RosterEntry, 'id' | 'customerId'>[] = [
      { id: 'RST-A1', customerId: 'C-0001' },
      { id: 'RST-B1', customerId: 'C-0002' },
    ]

    const inventory = buildCustomerDataInventory(
      'C-0001',
      {
        reservations,
        questionnaires: [
          ...questionnaires,
          { id: 'Q-unlinked', customerId: '', lastName: '架空', firstName: '太郎', phone: '090-1234-5678' },
        ],
        roster: [
          ...roster,
          { id: 'RST-unlinked', customerId: '', name: '架空 太郎', phone: '090-1234-5678' },
        ],
      },
      { lastName: '架空', firstName: '太郎', phone: '090-1234-5678' },
    )
    expect(inventory).toEqual({
      customerId: 'C-0001',
      reservationIds: ['R-A1'],
      questionnaireIds: ['Q-A1', 'Q-A2'],
      rosterIds: ['RST-A1'],
      unlinkedQuestionnaireIds: ['Q-unlinked'],
      unlinkedRosterIds: ['RST-unlinked'],
      replicaScopes: ['sheets_sync', 'backups'],
    })
  })

  it('顧客統合時に統合元の訂正・削除対応記録が時刻順で統合先へ引き継がれる', () => {
    const targetLog = appendPrivacyRequestLog(
      undefined,
      {
        requestType: 'correction',
        status: 'completed',
        verificationMethod: '電話確認',
        targetScopes: ['customer_ledger'],
        summary: '住所訂正',
      },
      'staff-a',
      '2026-12-01T10:00:00.000Z',
    ).serialized
    const sourceLog = appendPrivacyRequestLog(
      undefined,
      {
        requestType: 'deletion',
        status: 'in_progress',
        verificationMethod: '本人確認書類',
        targetScopes: ['customer_ledger', 'sheets_sync', 'backups'],
        summary: '削除依頼対応中',
      },
      'staff-b',
      '2026-12-05T10:00:00.000Z',
    ).serialized

    const target = makeCustomer({ id: 'C-0001', privacyRequestLogs: targetLog })
    const source = makeCustomer({ id: 'C-0002', privacyRequestLogs: sourceLog })

    const { delta } = buildMergedCustomerUpdate(target, source, [])
    const merged = parsePrivacyRequestLogs(delta.privacyRequestLogs)
    expect(merged).toHaveLength(2)
    expect(merged.map((entry) => entry.requestType)).toEqual(['correction', 'deletion'])
    expect(merged[1].status).toBe('in_progress')
  })

  it('対応記録が50件上限に達している場合は古い記録を消さず 409 で拒否する', async () => {
    authMock.requirePermission.mockResolvedValue({
      ok: true,
      session: { email: 'admin@example.test', role: 'owner', permissions: ['customers.write'] },
    })
    let raw: string | undefined
    for (let i = 0; i < 50; i += 1) {
      raw = appendPrivacyRequestLog(
        raw,
        {
          requestType: 'correction',
          status: 'completed',
          verificationMethod: '電話確認',
          targetScopes: ['customer_ledger'],
          summary: `記録 ${i + 1}`,
        },
        'admin@example.test',
        `2026-12-01T10:${String(i).padStart(2, '0')}:00.000Z`,
      ).serialized
    }
    storeMock.getCustomers.mockResolvedValue([makeCustomer({ id: 'C-0001', privacyRequestLogs: raw })])

    const req = new NextRequest('http://localhost/api/customers', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'C-0001',
        expectedUpdatedAt: '2026-12-01T00:00:00.000Z',
        privacyRequest: {
          requestType: 'deletion',
          status: 'received',
          verificationMethod: '電話確認',
          targetScopes: ['customer_ledger'],
          summary: '51件目',
        },
      }),
    })
    const res = await patchCustomer(req)
    expect(res.status).toBe(409)
    expect(storeMock.updateCustomer).not.toHaveBeenCalled()
  })

  it('本人確認方法や対象範囲が欠けた対応記録は 400 で拒否する', async () => {
    authMock.requirePermission.mockResolvedValue({
      ok: true,
      session: { email: 'admin@example.test', role: 'owner', permissions: ['customers.write'] },
    })
    storeMock.getCustomers.mockResolvedValue([makeCustomer({ id: 'C-0001' })])

    const req = new NextRequest('http://localhost/api/customers', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'C-0001',
        expectedUpdatedAt: '2026-12-01T00:00:00.000Z',
        privacyRequest: {
          requestType: 'deletion',
          status: 'received',
          verificationMethod: '',
          targetScopes: [],
          summary: '削除希望',
        },
      }),
    })
    const res = await patchCustomer(req)
    expect(res.status).toBe(400)
    expect(storeMock.updateCustomer).not.toHaveBeenCalled()
  })
})
