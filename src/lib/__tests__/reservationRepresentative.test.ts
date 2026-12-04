import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createSessionToken, SESSION_COOKIE } from '../session'
import { buildDiveHistory } from '../diveHistory'
import { taroForm } from './identityFixtures'
import type { Customer, Reservation } from '@/types'

const store = await import('../localStore')

vi.mock('@/lib/dataStore', () => ({
  store,
  USE_POSTGRES: false,
  USES_SHEETS_STORE: false,
  DataStoreError: class extends Error {},
}))

const reservationsRoute = await import('@/app/api/reservations/route')
const publicQuestionnairesRoute = await import('@/app/api/public/questionnaires/route')

const secret = 'test-secret-for-issue-108'

async function staffRequest(body: Record<string, unknown>) {
  const token = await createSessionToken('staff@example.com', { role: 'admin' })
  return new NextRequest('http://localhost/api/reservations', {
    method: 'PATCH',
    headers: {
      'content-type': 'application/json',
      cookie: `${SESSION_COOKIE}=${token}`,
    },
    body: JSON.stringify(body),
  })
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
    lastVisit: '2026-06-01',
    visitCount: 1,
    hasCCard: false,
    cCardType: '',
    totalDives: 0,
    healthNotes: '',
    guideNotes: '',
    ...overrides,
  }
}

describe('Issue #108: 予約編集での代表者顧客指定・解除', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'umibudou-108-'))
    vi.stubEnv('LOCAL_DATA_DIR', dir)
    vi.stubEnv('SESSION_SECRET', secret)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  it('代表者の顧客を指定・変更・解除でき、ダイブ履歴の表示に反映される', async () => {
    await store.addCustomer(makeCustomer({ id: 'C-0001' }))
    await store.addCustomer(makeCustomer({ id: 'C-0002', lastName: '佐藤', firstName: '花子', email: 'hanako@example.com' }))

    const reservation: Reservation = {
      id: 'R-20260701-001',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
      guestName: 'TARO YAMADA',
      guestPhone: '090-1111-2222',
      guestEmail: 'taro@example.com',
      diveDate: '2026-07-01',
      timeSlot: 'morning',
      courseName: '体験ダイビング',
      guestCount: 2,
      status: 'STS-03',
      channel: 'ota',
    }
    await store.addReservation(reservation)

    expect(buildDiveHistory('C-0001', await store.getReservations(), [])).toHaveLength(0)

    const res1 = await reservationsRoute.PATCH(
      await staffRequest({
        id: reservation.id,
        customerId: 'C-0001',
        expectedUpdatedAt: reservation.updatedAt,
      })
    )
    expect(res1.status).toBe(200)
    const body1 = await res1.json()
    const afterAssign = (await store.getReservations()).find((r) => r.id === reservation.id)!
    expect(afterAssign.customerId).toBe('C-0001')
    expect(afterAssign.customerIdManual).toBe(true)
    expect(buildDiveHistory('C-0001', [afterAssign], []).map((h) => h.reservationId)).toEqual([reservation.id])

    const res2 = await reservationsRoute.PATCH(
      await staffRequest({
        id: reservation.id,
        customerId: 'C-0002',
        expectedUpdatedAt: body1.updatedAt,
      })
    )
    expect(res2.status).toBe(200)
    const body2 = await res2.json()
    const afterChange = (await store.getReservations()).find((r) => r.id === reservation.id)!
    expect(afterChange.customerId).toBe('C-0002')
    expect(buildDiveHistory('C-0001', [afterChange], [])).toHaveLength(0)
    expect(buildDiveHistory('C-0002', [afterChange], []).map((h) => h.reservationId)).toEqual([reservation.id])

    const res3 = await reservationsRoute.PATCH(
      await staffRequest({
        id: reservation.id,
        customerId: '',
        expectedUpdatedAt: body2.updatedAt,
      })
    )
    expect(res3.status).toBe(200)
    const afterClear = (await store.getReservations()).find((r) => r.id === reservation.id)!
    expect(afterClear.customerId).toBeUndefined()
    expect(afterClear.customerIdManual).toBe(true)
    expect(buildDiveHistory('C-0002', [afterClear], [])).toHaveLength(0)
  })

  it('存在しない顧客の指定を404で拒否する', async () => {
    await store.addCustomer(makeCustomer({ id: 'C-0001' }))
    await store.addReservation({
      id: 'R-20260702-001',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
      guestName: '山田 太郎',
      guestPhone: '090-1111-2222',
      diveDate: '2026-07-02',
      timeSlot: 'morning',
      courseName: '体験ダイビング',
      guestCount: 1,
      status: 'STS-03',
      channel: 'hp',
    })

    const missing = await reservationsRoute.PATCH(
      await staffRequest({
        id: 'R-20260702-001',
        customerId: 'C-9999',
        expectedUpdatedAt: '2026-06-01T00:00:00.000Z',
      })
    )
    expect(missing.status).toBe(404)
  })

  it('手動解除した予約は、後から代表者本人の問診が提出されても自動で上書きされない', async () => {
    await store.addCustomer(makeCustomer({ id: 'C-0001' }))
    await store.addReservation({
      id: 'R-20260703-001',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
      guestName: '山田 太郎',
      guestPhone: '090-1111-2222',
      guestEmail: 'taro@example.com',
      diveDate: '2099-07-03',
      timeSlot: 'morning',
      courseName: '体験ダイビング',
      guestCount: 1,
      status: 'STS-03',
      channel: 'hp',
      questionnaireToken: 'tok-manual-clear-test-12345678901234567890',
      questionnaireTokenExpiresAt: '2099-07-04T00:00:00.000Z',
      customerIdManual: true,
    })

    const req = new NextRequest('http://localhost/api/public/questionnaires', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...taroForm,
        accessToken: 'tok-manual-clear-test-12345678901234567890',
        submissionId: '11111111-1111-4111-8111-111111111111',
        lastName: '山田',
        firstName: '太郎',
        lastNameKana: 'ヤマダ',
        firstNameKana: 'タロウ',
        birthDate: '1990-01-01',
        phone: '090-1111-2222',
        email: 'taro@example.com',
      }),
    })
    const res = await publicQuestionnairesRoute.POST(req)
    expect(res.status).toBe(200)

    const updated = (await store.getReservations()).find((r) => r.id === 'R-20260703-001')!
    expect(updated.customerId).toBeUndefined()
    expect(updated.customerIdManual).toBe(true)
  })
})
