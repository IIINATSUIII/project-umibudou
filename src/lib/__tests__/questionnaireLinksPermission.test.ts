/**
 * 顧客詳細のダイブ履歴で使う「顧客と予約のつながり」は、顧客台帳の権限でも読める（Issue #236）。
 * 問診の一覧・1件の取得は、従来どおり問診・健康情報の閲覧権限が必要。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createSessionToken, SESSION_COOKIE } from '../session'
import type { PermissionKey } from '../permissions'

const deps = vi.hoisted(() => ({
  permissions: [] as string[],
  getQuestionnaires: vi.fn(),
  getQuestionnaireById: vi.fn(),
}))

vi.mock('@/lib/dataStore', () => ({
  store: { getQuestionnaires: deps.getQuestionnaires, getQuestionnaireById: deps.getQuestionnaireById },
  USE_POSTGRES: false,
  DataStoreError: class DataStoreError extends Error {},
}))
vi.mock('@/lib/staffAccounts', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/staffAccounts')>(),
  getStaffUserById: vi.fn(async (id: string) => ({
    id, email: 'staff@example.com', displayName: 'スタッフ', role: 'staff', roleId: 'role_custom',
    roleName: '受付', roleColor: '#0284c7', permissions: deps.permissions, requestedRoleId: null,
    requestedRoleName: null, requestedRoleColor: null, status: 'active', sessionVersion: 0, lastLoginAt: null,
  })),
}))

import { GET } from '@/app/api/questionnaires/route'

async function get(query: string, permissions: PermissionKey[]) {
  deps.permissions = permissions
  const token = await createSessionToken('staff@example.com', { userId: 'STU-1', role: 'staff', sessionVersion: 0 })
  return GET(new NextRequest(`http://localhost/api/questionnaires${query}`, { headers: { cookie: `${SESSION_COOKIE}=${token}` } }))
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'questionnaire-links-permission-test-secret-0123456789')
  deps.getQuestionnaires.mockResolvedValue([
    { id: 'Q-1', customerId: 'C-1', reservationId: 'R-1', heartDisease: true, medicationName: '降圧剤' },
    { id: 'Q-2', customerId: 'C-2', reservationId: 'R-2' },
  ])
  deps.getQuestionnaireById.mockResolvedValue({ id: 'Q-1', heartDisease: true })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('GET /api/questionnaires の権限', () => {
  it('顧客台帳の閲覧権限だけでも、顧客と予約のつながり（健康情報なし）は読める', async () => {
    const response = await get('?customerId=C-1', ['customers.read'])
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([{ customerId: 'C-1', reservationId: 'R-1' }])
  })

  it('顧客台帳の閲覧権限だけでは、問診の1件取得・一覧はできない', async () => {
    expect((await get('?id=Q-1', ['customers.read'])).status).toBe(403)
    expect((await get('?id=Q-1&customerId=C-1', ['customers.read'])).status).toBe(403)
    expect((await get('', ['customers.read'])).status).toBe(403)
    expect(deps.getQuestionnaireById).not.toHaveBeenCalled()
  })

  it('どちらの権限もなければ、つながりも読めない', async () => {
    expect((await get('?customerId=C-1', ['reservations.read'])).status).toBe(403)
  })

  it('問診の閲覧権限があれば、従来どおりつながりも1件取得も読める', async () => {
    expect((await get('?customerId=C-1', ['questionnaires.read'])).status).toBe(200)
    expect((await get('?id=Q-1', ['questionnaires.read'])).status).toBe(200)
  })
})
