import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createSessionToken, SESSION_COOKIE } from '../session'
import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'

const store = await import('../localStore')

vi.mock('@/lib/dataStore', () => ({
  store,
  USE_POSTGRES: false,
  USES_SHEETS_STORE: false,
  DataStoreError: class extends Error {},
}))

const reassignRoute = await import('@/app/api/questionnaires/reassign/route')

const secret = 'test-secret-for-issue-107'

async function postReassign(body: Record<string, unknown>) {
  const token = await createSessionToken('staff@example.com', { role: 'admin' })
  return reassignRoute.POST(
    new NextRequest('http://localhost/api/questionnaires/reassign', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify(body),
    }),
  )
}

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 'C-0001',
    lastName: '山田',
    firstName: '太郎',
    lastNameKana: 'ヤマダ',
    firstNameKana: 'タロウ',
    phone: '090-1111-2222',
    email: 'taro@example.com',
    birthDate: '1990-01-01',
    lastVisit: '2026-07-01',
    visitCount: 1,
    countedReservationIds: JSON.stringify(['R-20260701-001']),
    hasCCard: false,
    cCardType: '',
    totalDives: 0,
    healthNotes: '',
    guideNotes: '',
    ...overrides,
  }
}

function makeQuestionnaire(overrides: Partial<QuestionnaireData> = {}): Omit<QuestionnaireData, 'id'> {
  return {
    reservationId: 'R-20260701-001',
    submittedAt: '2026-07-01T08:00:00.000Z',
    customerId: 'C-0001',
    lastName: '佐藤',
    firstName: '花子',
    lastNameKana: 'サトウ',
    firstNameKana: 'ハナコ',
    birthDate: '1992-05-05',
    gender: 'female',
    address: '沖縄県那覇市1-1',
    phone: '090-3333-4444',
    email: 'hanako@example.com',
    emergencyName: '佐藤 一郎',
    emergencyRelation: '父',
    emergencyPhone: '090-5555-6666',
    heartDisease: false,
    respiratoryDisease: false,
    earDisease: false,
    epilepsy: false,
    diabetes: false,
    pregnant: false,
    panicDisorder: false,
    medication: false,
    medicationName: '',
    latexAllergy: false,
    sleepHours: 7,
    alcoholLastNight: false,
    alcoholToday: false,
    condition: 'good',
    flightWithin48h: false,
    hasCCard: true,
    cCardType: 'OW',
    cCardOrg: 'PADI',
    lastDiveDate: '2026-01-01',
    totalDives: 10,
    agreeRisk: true,
    agreeMedical: true,
    agreePhoto: true,
    staffReviewStatus: '確認済',
    ...overrides,
  }
}

function makeReservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 'R-20260701-001',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    customerId: 'C-0001',
    guestName: '佐藤 花子',
    guestPhone: '090-3333-4444',
    guestEmail: 'hanako@example.com',
    diveDate: '2026-07-01',
    timeSlot: 'morning',
    courseName: '体験ダイビング',
    guestCount: 2,
    status: 'STS-03',
    channel: 'hp',
    ...overrides,
  }
}

function makeRoster(questionnaireId: string, customerId: string): RosterEntry {
  return {
    id: `RST-${questionnaireId}`,
    diveDate: '2026-07-01',
    reservationId: 'R-20260701-001',
    questionnaireId,
    customerId,
    name: '佐藤 花子',
    nameKana: 'サトウ ハナコ',
    birthDate: '1992-05-05',
    age: 34,
    gender: 'female',
    address: '沖縄県那覇市1-1',
    phone: '090-3333-4444',
    emergencyContact: '佐藤 一郎',
    emergencyPhone: '090-5555-6666',
    course: '体験ダイビング',
    staffName: 'スタッフ',
    checkedInAt: '2026-07-01T08:30:00.000Z',
    checkInMethod: 'QR読取',
  }
}

describe('Issue #107: 問診票の顧客付け替え', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'umibudou-107-'))
    vi.stubEnv('LOCAL_DATA_DIR', dir)
    vi.stubEnv('SESSION_SECRET', secret)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  it('受付済みの確認済み問診票を別顧客へ付け替えると、元顧客の来店加算が取り消され名簿と新顧客へ反映される', async () => {
    await store.addCustomer(makeCustomer({ id: 'C-0001', visitCount: 1 }))
    await store.addCustomer(
      makeCustomer({
        id: 'C-0002',
        lastName: '佐藤',
        firstName: '花子',
        email: 'hanako@example.com',
        phone: '090-3333-4444',
        visitCount: 2,
        lastVisit: '2026-05-01',
        countedReservationIds: JSON.stringify(['R-20260401-001', 'R-20260501-001']),
      }),
    )
    await store.addReservation(makeReservation())
    const q = await store.addQuestionnaire(makeQuestionnaire())
    await store.addRoster(makeRoster(q.id, 'C-0001'))

    const res = await postReassign({ questionnaireId: q.id, customerId: 'C-0002' })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.previousCustomerId).toBe('C-0001')
    expect(body.newCustomerId).toBe('C-0002')
    expect(body.warning).toContain('C-0001')

    const customers = await store.getCustomers()
    const oldCustomer = customers.find((c) => c.id === 'C-0001')!
    const newCustomer = customers.find((c) => c.id === 'C-0002')!
    expect(oldCustomer.visitCount).toBe(0)
    expect(JSON.parse(oldCustomer.countedReservationIds || '[]')).toEqual([])
    expect(newCustomer.visitCount).toBe(3)
    expect(JSON.parse(newCustomer.countedReservationIds || '[]')).toContain('R-20260701-001')

    const updatedQ = await store.getQuestionnaireById(q.id)
    expect(updatedQ?.customerId).toBe('C-0002')
    expect(updatedQ?.staffReviewStatus).toBe('確認済')

    const roster = await store.getRoster()
    expect(roster.find((r) => r.questionnaireId === q.id)?.customerId).toBe('C-0002')

    const updatedR = (await store.getReservations()).find((r) => r.id === 'R-20260701-001')!
    expect(updatedR.customerId).toBe('C-0002')
  })

  it('同じ予約に元顧客の他の問診票が残っている場合は、元顧客の来店加算を残す', async () => {
    await store.addCustomer(makeCustomer({ id: 'C-0001', visitCount: 1 }))
    await store.addCustomer(makeCustomer({ id: 'C-0002', visitCount: 0, countedReservationIds: '[]', lastVisit: '' }))
    await store.addReservation(makeReservation())
    const q1 = await store.addQuestionnaire(makeQuestionnaire({ customerId: 'C-0001' }))
    await store.addQuestionnaire(makeQuestionnaire({ customerId: 'C-0001', lastName: '山田', firstName: '太郎' }))

    const res = await postReassign({ questionnaireId: q1.id, customerId: 'C-0002' })
    expect(res.status).toBe(200)

    const customers = await store.getCustomers()
    const oldCustomer = customers.find((c) => c.id === 'C-0001')!
    expect(oldCustomer.visitCount).toBe(1)
    expect(JSON.parse(oldCustomer.countedReservationIds || '[]')).toEqual(['R-20260701-001'])
  })

  it('新規顧客を作成して付け替えできる（受付済みなら新顧客へ1回加算される）', async () => {
    await store.addCustomer(makeCustomer({ id: 'C-0001', visitCount: 1 }))
    await store.addReservation(makeReservation())
    const q = await store.addQuestionnaire(makeQuestionnaire({ customerId: 'C-0001' }))
    await store.addRoster(makeRoster(q.id, 'C-0001'))

    const res = await postReassign({ questionnaireId: q.id, createCustomer: true })
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.newCustomerId).toMatch(/^C-\d{4}$/)
    expect(body.newCustomerId).not.toBe('C-0001')

    const customers = await store.getCustomers()
    const created = customers.find((c) => c.id === body.newCustomerId)!
    expect(created.lastName).toBe('佐藤')
    expect(created.visitCount).toBe(1)
    expect(customers.find((c) => c.id === 'C-0001')!.visitCount).toBe(0)
  })

  it('同一顧客・未紐付け問診票の付け替えを拒否する', async () => {
    await store.addCustomer(makeCustomer({ id: 'C-0001' }))
    await store.addReservation(makeReservation())
    const qLinked = await store.addQuestionnaire(makeQuestionnaire({ customerId: 'C-0001' }))
    const qUnlinked = await store.addQuestionnaire(makeQuestionnaire({ customerId: undefined }))

    expect((await postReassign({ questionnaireId: qLinked.id, customerId: 'C-0001' })).status).toBe(400)
    expect((await postReassign({ questionnaireId: qUnlinked.id, customerId: 'C-0001' })).status).toBe(409)
  })
})
