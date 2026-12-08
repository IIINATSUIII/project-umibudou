import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'

const memory = vi.hoisted(() => ({
  questionnaires: [] as QuestionnaireData[],
  customers: [] as Customer[],
  reservations: [] as Reservation[],
  roster: [] as RosterEntry[],
  lockDepth: 0,
  lockCalls: 0,
  failCustomerUpdateAfterWrite: false,
  failVisitUpdate: false,
}))

vi.mock('@/lib/dataStore', () => ({
  USE_POSTGRES: false,
  store: {
    getQuestionnaires: async () => {
      if (!memory.lockDepth) throw new Error('questionnaire read escaped the shared write lock')
      return structuredClone(memory.questionnaires)
    },
    getReservations: async () => {
      if (!memory.lockDepth) throw new Error('reservation read escaped the shared write lock')
      return structuredClone(memory.reservations)
    },
    updateReservation: async () => {
      if (!memory.lockDepth) throw new Error('reservation update escaped the shared write lock')
    },
    getCustomers: async () => {
      if (!memory.lockDepth) throw new Error('customer read escaped the shared write lock')
      return structuredClone(memory.customers)
    },
    getRoster: async () => structuredClone(memory.roster),
    updateRoster: async (id: string, delta: Pick<RosterEntry, 'customerId'>) => {
      if (!memory.lockDepth) throw new Error('roster update escaped the shared write lock')
      Object.assign(memory.roster.find((item) => item.id === id)!, delta)
    },
    updateQuestionnaire: async (id: string, delta: Partial<QuestionnaireData>) => {
      if (!memory.lockDepth) throw new Error('questionnaire update escaped the shared write lock')
      const questionnaire = memory.questionnaires.find((item) => item.id === id)!
      Object.assign(questionnaire, delta)
      return structuredClone(questionnaire)
    },
    updateCustomer: async (id: string, delta: Partial<Customer>) => {
      if (!memory.lockDepth) throw new Error('customer update escaped the shared write lock')
      if (memory.failVisitUpdate && delta.visitCount !== undefined) {
        memory.failVisitUpdate = false
        throw new Error('visit count update failed')
      }
      const customer = memory.customers.find((item) => item.id === id)!
      Object.assign(customer, delta)
      if (memory.failCustomerUpdateAfterWrite) {
        memory.failCustomerUpdateAfterWrite = false
        throw new Error('response lost after customer update')
      }
    },
  },
}))

vi.mock('@/lib/storeLock', () => ({
  withStoreWriteLock: async <T>(work: () => Promise<T>) => {
    memory.lockCalls += 1
    memory.lockDepth += 1
    try {
      return await work()
    } finally {
      memory.lockDepth -= 1
    }
  },
  StoreBusyError: class StoreBusyError extends Error {},
}))

vi.mock('@/lib/session', () => ({
  SESSION_COOKIE: 'odp_session',
  verifySessionToken: async (token: string) => {
    if (token === 'staff-session') return { email: 'staff@example.com' }
    if (token === 'instructor-session') return { email: 'instructor@example.com', userId: 'STU-instructor', sessionVersion: 0 }
    return null
  },
}))

// インストラクター（問診の更新はできるが、顧客の編集権限はない）のDBセッション
vi.mock('@/lib/staffAccounts', () => ({
  getStaffUserById: async (id: string) => id === 'STU-instructor'
    ? {
        id, email: 'instructor@example.com', displayName: 'インストラクター', role: 'staff',
        roleId: 'role_instructor', status: 'active', sessionVersion: 0,
        permissions: ['customers.read', 'questionnaires.read', 'questionnaires.write'],
      }
    : null,
}))

import { PATCH } from '@/app/api/questionnaires/route'

const questionnaire = () => ({
  id: 'Q-1', reservationId: 'R-1', submittedAt: '2026-10-01T00:00:00.000Z',
  lastName: '山田', firstName: '太郎', lastNameKana: 'ヤマダ', firstNameKana: 'タロウ',
  birthDate: '1990-01-01', gender: 'male', postalCode: '9000001', address: '沖縄県那覇市',
  phone: '09012345678', email: 'taro@example.com', emergencyName: '山田花子',
  emergencyRelation: '家族', emergencyPhone: '09087654321', heartDisease: true,
  medication: false, medicationName: '', hasCCard: false, cCardType: '未取得',
  cCardOrg: '', totalDives: 3, lastDiveDate: '初めて', staffReviewStatus: '要対応',
} as QuestionnaireData)

const customer = (id: string) => ({
  id, lastName: '旧姓', firstName: '旧名', lastNameKana: 'キュウセイ', firstNameKana: 'キュウメイ',
  phone: '08000000000', email: 'old@example.com', lastVisit: '', visitCount: 0,
  hasCCard: false, cCardType: '', totalDives: 0, healthNotes: '', guideNotes: '',
  countedReservationIds: '[]',
} as Customer)

const patch = (body: Record<string, unknown>, session = 'staff-session') =>
  PATCH(new NextRequest('http://localhost/api/questionnaires', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie: `odp_session=${session}` },
    body: JSON.stringify(body),
  }))

const call = (customerId: string) => patch({ questionnaireId: 'Q-1', customerId })

beforeEach(() => {
  memory.questionnaires = [questionnaire()]
  memory.customers = [customer('C-1'), customer('C-2')]
  memory.reservations = [{
    id: 'R-1', diveDate: '2026-10-06', guestName: '山田 太郎', guestEmail: 'taro@example.com', guestPhone: '',
  } as Reservation]
  memory.roster = []
  memory.lockDepth = 0
  memory.lockCalls = 0
  memory.failCustomerUpdateAfterWrite = false
  memory.failVisitUpdate = false
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => vi.restoreAllMocks())

it('keeps questionnaire/customer reads and all resolution writes inside the shared lock', async () => {
  const [first, second] = await Promise.all([call('C-1'), call('C-2')])
  const statuses = [first.status, second.status].sort()

  expect(statuses).toEqual([200, 409])
  expect(memory.lockCalls).toBe(2)
  expect(memory.questionnaires[0].customerId).toBe('C-1')
  expect(memory.questionnaires[0].staffReviewStatus).toBe('確認済')
  // 本人確認だけでは来店回数を加算しない（受付＝名簿追加で加算する。Issue #96）
  expect(memory.customers.map((item) => item.visitCount)).toEqual([0, 0])
  expect(memory.customers[0].healthNotes).toBe('心臓疾患')
})

it('counts the visit once when the guest was already checked in before identity review', async () => {
  memory.roster = [{ id: 'L-1', questionnaireId: 'Q-1', reservationId: 'R-1', customerId: '' } as RosterEntry]

  expect((await call('C-1')).status).toBe(200)
  expect(memory.customers[0]).toMatchObject({ visitCount: 1, lastVisit: '2026-10-06' })
  expect(JSON.parse(memory.customers[0].countedReservationIds ?? '[]')).toEqual(['R-1'])
  // 受付時は空欄だった名簿の顧客IDも、本人確認した顧客で埋まる（来店回数＝名簿の該当顧客IDの件数）
  expect(memory.roster[0].customerId).toBe('C-1')
})

it('retries after a lost response without double-counting the reservation', async () => {
  memory.roster = [{ id: 'L-1', questionnaireId: 'Q-1', reservationId: 'R-1', customerId: '' } as RosterEntry]
  memory.failCustomerUpdateAfterWrite = true

  expect((await call('C-1')).status).toBe(500)
  expect((await call('C-1')).status).toBe(200)
  expect(memory.customers[0].visitCount).toBe(1)
  expect(JSON.parse(memory.customers[0].countedReservationIds ?? '[]')).toEqual(['R-1'])
  expect(memory.questionnaires[0].staffReviewStatus).toBe('確認済')
})

it.each([
  ['既存顧客への反映', { questionnaireId: 'Q-1', customerId: 'C-1' }],
  ['新規顧客として登録', { questionnaireId: 'Q-1', createCustomer: true }],
])('顧客の編集権限がなければ、本人確認（%s）は403で台帳を変えない', async (_label, body) => {
  const before = structuredClone(memory.customers)

  const response = await patch(body, 'instructor-session')

  expect(response.status).toBe(403)
  expect(await response.json()).toMatchObject({ requiredPermission: 'customers.write' })
  expect(memory.lockCalls).toBe(0)
  expect(memory.customers).toEqual(before)
  expect(memory.questionnaires[0].customerId).toBeUndefined()
})

it('顧客の編集権限がなくても、問診の確認状態の更新はできる', async () => {
  memory.lockDepth = 1 // 確認状態の更新は共有ロックを取らないため、フェイクのロック確認を外す
  const response = await patch({ id: 'Q-1', staffCheckStatus: '確認済' }, 'instructor-session')

  expect(response.status).toBe(200)
  expect(memory.questionnaires[0].staffCheckStatus).toBe('確認済')
})

it('retries count the visit when only the final visit update failed after the review was saved', async () => {
  memory.roster = [{ id: 'L-1', questionnaireId: 'Q-1', reservationId: 'R-1', customerId: '' } as RosterEntry]
  memory.failVisitUpdate = true

  expect((await call('C-1')).status).toBe(500)
  expect(memory.questionnaires[0].staffReviewStatus).toBe('確認済')
  expect(memory.customers[0].visitCount).toBe(0)

  expect((await call('C-1')).status).toBe(200)
  expect(memory.customers[0].visitCount).toBe(1)
  expect((await call('C-1')).status).toBe(200)
  expect(memory.customers[0].visitCount).toBe(1)
})

it('本人確認が済んだ問診を別の顧客へ反映しようとすると、PostgreSQL と同じく紐付け先の顧客IDを示す（Issue #112）', async () => {
  memory.questionnaires = [{ ...questionnaire(), customerId: 'C-1', staffReviewStatus: '確認済' } as QuestionnaireData]

  const response = await call('C-2')

  expect(response.status).toBe(409)
  expect((await response.json()).error).toContain('この問診票は顧客 C-1 に紐付け済みです')
  expect(memory.questionnaires[0].customerId).toBe('C-1')
})
