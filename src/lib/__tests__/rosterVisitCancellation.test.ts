import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'
import {
  buildVisitRevertUpdate,
  cancelRosterVisitInLock,
  recordCheckinVisitInLock,
  type VisitCountStore,
} from '@/lib/visitCount'
import { buildVisitCountReview } from '@/lib/visitCountReview'
import { buildVisitHistory } from '@/lib/visitHistory'
import { buildReservationProgress } from '@/lib/reservationProgress'
import { buildPendingHealthChecks } from '@/lib/pendingHealthChecks'
import { DataStoreConflictError } from '@/lib/dataStoreErrors'

const mock = vi.hoisted(() => ({
  getRoster: vi.fn(),
  getCustomers: vi.fn(),
  getQuestionnaires: vi.fn(),
  getReservations: vi.fn(),
  updateRoster: vi.fn(),
  updateCustomer: vi.fn(),
  getStaffUserById: vi.fn(),
}))

vi.mock('@/lib/dataStore', () => ({
  store: {
    getRoster: mock.getRoster,
    getCustomers: mock.getCustomers,
    getQuestionnaires: mock.getQuestionnaires,
    getReservations: mock.getReservations,
    updateRoster: mock.updateRoster,
    updateCustomer: mock.updateCustomer,
  },
  USE_POSTGRES: false,
  USES_SHEETS_STORE: false,
}))
vi.mock('@/lib/session', () => ({
  SESSION_COOKIE: 'odp_session',
  verifySessionToken: async (token: string) => {
    if (token === 'staff-session') return { email: 'staff@example.com' }
    if (token === 'readonly-session') {
      return { email: 'readonly@example.com', userId: 'U-RO', sessionVersion: 1 }
    }
    return null
  },
}))
vi.mock('@/lib/staffAccounts', () => ({
  getStaffUserById: mock.getStaffUserById,
}))
vi.mock('@/lib/storeLock', () => ({
  StoreBusyError: class StoreBusyError extends Error {},
  withStoreWriteLock: async <T,>(work: () => Promise<T>) => work(),
}))

import { PATCH, POST } from '@/app/api/roster/route'

function makeRoster(overrides: Partial<RosterEntry> = {}): RosterEntry {
  return {
    id: 'ROST-2',
    diveDate: '2026-08-20',
    reservationId: 'R-2',
    questionnaireId: 'Q-2',
    customerId: 'C-1',
    name: '山田 太郎',
    nameKana: 'ヤマダ タロウ',
    birthDate: '1990-01-01',
    age: 36,
    gender: 'male',
    address: '沖縄県那覇市',
    phone: '090-1111-2222',
    emergencyContact: '山田 花子',
    emergencyPhone: '090-3333-4444',
    course: 'ファンダイビング',
    staffName: '担当A',
    checkedInAt: '2026-08-20T08:00:00.000Z',
    checkInMethod: 'QR読取',
    ...overrides,
  }
}

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 'C-1',
    lastName: '山田',
    firstName: '太郎',
    lastNameKana: 'ヤマダ',
    firstNameKana: 'タロウ',
    phone: '090-1111-2222',
    email: 'taro@example.com',
    lastVisit: '2026-08-20',
    visitCount: 2,
    countedReservationIds: JSON.stringify(['R-1', 'R-2']),
    hasCCard: true,
    cCardType: 'AOW',
    totalDives: 30,
    healthNotes: '',
    guideNotes: '',
    registeredAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-08-20T08:00:00.000Z',
    ...overrides,
  }
}

describe('海況中止時の来店回数取り消し・冪等性（#177）', () => {
  it('最新の来店を取り消すと来店回数が1減り、最終来店日が直前の有効名簿の日付へ戻る', () => {
    const older = makeRoster({ id: 'ROST-1', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: '2026-07-10' })
    const latest = makeRoster({ id: 'ROST-2', reservationId: 'R-2', questionnaireId: 'Q-2', diveDate: '2026-08-20' })
    const customer = makeCustomer({ visitCount: 2, lastVisit: '2026-08-20', countedReservationIds: '["R-1","R-2"]' })

    const update = buildVisitRevertUpdate(
      customer,
      latest,
      [older],
      [],
      [
        { id: 'R-1', diveDate: '2026-07-10' },
        { id: 'R-2', diveDate: '2026-08-20' },
      ],
    )

    expect(update).toMatchObject({
      visitCount: 1,
      countedReservationIds: '["R-1"]',
      lastVisit: '2026-07-10',
    })
  })

  it('唯一の来店を取り消すと来店回数0・最終来店日が空文字になる', () => {
    const only = makeRoster({ id: 'ROST-1', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: '2026-08-20' })
    const customer = makeCustomer({ visitCount: 1, lastVisit: '2026-08-20', countedReservationIds: '["R-1"]' })

    const update = buildVisitRevertUpdate(customer, only, [], [], [{ id: 'R-1', diveDate: '2026-08-20' }])
    expect(update).toMatchObject({
      visitCount: 0,
      countedReservationIds: '[]',
      lastVisit: '',
    })
  })

  it('過去日の来店を取り消した場合、より新しい最終来店日は保持される', () => {
    const older = makeRoster({ id: 'ROST-1', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: '2026-07-10' })
    const latest = makeRoster({ id: 'ROST-2', reservationId: 'R-2', questionnaireId: 'Q-2', diveDate: '2026-08-20' })
    const customer = makeCustomer({ visitCount: 2, lastVisit: '2026-08-20', countedReservationIds: '["R-1","R-2"]' })

    const update = buildVisitRevertUpdate(
      customer,
      older,
      [latest],
      [],
      [
        { id: 'R-1', diveDate: '2026-07-10' },
        { id: 'R-2', diveDate: '2026-08-20' },
      ],
    )
    expect(update).toMatchObject({
      visitCount: 1,
      countedReservationIds: '["R-2"]',
      lastVisit: '2026-08-20',
    })
  })

  it('cancelRosterVisitInLock は2回呼んでも冪等で、中止済み名簿では再加算も起きない', async () => {
    const roster: RosterEntry[] = [
      makeRoster({ id: 'ROST-1', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: '2026-08-20' }),
    ]
    const customers: Customer[] = [
      makeCustomer({ visitCount: 1, lastVisit: '2026-08-20', countedReservationIds: '["R-1"]' }),
    ]
    const questionnaires = [
      { id: 'Q-1', reservationId: 'R-1', customerId: 'C-1' } as QuestionnaireData,
    ]
    const reservations = [{ id: 'R-1', diveDate: '2026-08-20' } as Reservation]

    const memStore: VisitCountStore = {
      getRoster: async () => roster,
      getCustomers: async () => customers,
      getQuestionnaires: async () => questionnaires,
      getReservations: async () => reservations,
      updateRoster: async (id, data) => {
        const idx = roster.findIndex((r) => r.id === id)
        if (idx >= 0) roster[idx] = { ...roster[idx], ...data }
      },
      updateCustomer: async (id, data) => {
        const idx = customers.findIndex((c) => c.id === id)
        if (idx >= 0) customers[idx] = { ...customers[idx], ...data }
      },
    }

    const first = await cancelRosterVisitInLock(memStore, 'ROST-1', '台風中止')
    expect(first.status).toBe('cancelled')
    expect(first.status === 'cancelled' && first.visitReverted).toBe(true)
    expect(customers[0].visitCount).toBe(0)
    expect(customers[0].lastVisit).toBe('')
    expect(roster[0].visitCancelled).toBe(true)
    expect(roster[0].visitCancelReason).toBe('台風中止')

    // 2回目の実行は冪等（マイナスにならない）
    const second = await cancelRosterVisitInLock(memStore, 'ROST-1', '台風中止')
    expect(second.status).toBe('already_cancelled')
    expect(customers[0].visitCount).toBe(0)

    // 中止済み名簿に対して加算処理が走っても再加算されない
    const recheck = await recordCheckinVisitInLock(memStore, 'Q-1')
    expect(recheck).toBe('not_checked_in')
    expect(customers[0].visitCount).toBe(0)
  })

  it('updateCustomer が途中で失敗しても、再試行で来店回数の取り消しを収束できる', async () => {
    const roster: RosterEntry[] = [
      makeRoster({ id: 'ROST-1', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: '2026-08-20' }),
    ]
    const customers: Customer[] = [
      makeCustomer({ visitCount: 1, lastVisit: '2026-08-20', countedReservationIds: '["R-1"]' }),
    ]
    const questionnaires = [{ id: 'Q-1', reservationId: 'R-1', customerId: 'C-1' } as QuestionnaireData]
    const reservations = [{ id: 'R-1', diveDate: '2026-08-20' } as Reservation]
    let failOnce = true

    const memStore: VisitCountStore = {
      getRoster: async () => roster,
      getCustomers: async () => customers,
      getQuestionnaires: async () => questionnaires,
      getReservations: async () => reservations,
      updateRoster: async (id, data) => {
        const idx = roster.findIndex((r) => r.id === id)
        if (idx >= 0) roster[idx] = { ...roster[idx], ...data }
      },
      updateCustomer: async (id, data) => {
        if (failOnce) {
          failOnce = false
          throw new Error('Sheets 429 rate limit')
        }
        const idx = customers.findIndex((c) => c.id === id)
        if (idx >= 0) customers[idx] = { ...customers[idx], ...data }
      },
    }

    await expect(cancelRosterVisitInLock(memStore, 'ROST-1', '台風中止')).rejects.toThrow('Sheets 429')
    expect(roster[0].visitCancelled).toBe(true)
    expect(customers[0].visitCount).toBe(1)

    const retried = await cancelRosterVisitInLock(memStore, 'ROST-1', '台風中止')
    expect(retried.status).toBe('cancelled')
    expect(retried.status === 'cancelled' && retried.visitReverted).toBe(true)
    expect(customers[0].visitCount).toBe(0)
    expect(customers[0].lastVisit).toBe('')
  })

  it('同一問診に中止済み行と有効行が並んでいる場合、recordCheckinVisitInLock は有効行で加算する', async () => {
    const roster: RosterEntry[] = [
      makeRoster({ id: 'ROST-OLD', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: '2026-08-20', visitCancelled: true }),
      makeRoster({ id: 'ROST-NEW', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: '2026-08-20', visitCancelled: false }),
    ]
    const customers: Customer[] = [
      makeCustomer({ visitCount: 0, lastVisit: '', countedReservationIds: '[]' }),
    ]
    const questionnaires = [{ id: 'Q-1', reservationId: 'R-1', customerId: 'C-1', staffReviewStatus: '確認済' } as QuestionnaireData]
    const reservations = [{ id: 'R-1', diveDate: '2026-08-20' } as Reservation]
    const memStore: VisitCountStore = {
      getRoster: async () => roster,
      getCustomers: async () => customers,
      getQuestionnaires: async () => questionnaires,
      getReservations: async () => reservations,
      updateRoster: async () => undefined,
      updateCustomer: async (id, data) => {
        const idx = customers.findIndex((c) => c.id === id)
        if (idx >= 0) customers[idx] = { ...customers[idx], ...data }
      },
    }

    const result = await recordCheckinVisitInLock(memStore, 'Q-1')
    expect(result).toBe('counted')
    expect(customers[0].visitCount).toBe(1)
  })
})

describe('中止済み名簿の各種集計からの除外（#177）', () => {
  it('visitCountReview / visitHistory / reservationProgress から中止済み名簿を除外する', () => {
    const cancelledEntry = makeRoster({
      id: 'ROST-C',
      reservationId: 'R-1',
      questionnaireId: 'Q-1',
      diveDate: '2026-08-20',
      visitCancelled: true,
    })
    const customer = makeCustomer({ visitCount: 0, lastVisit: '', countedReservationIds: '[]' })
    const q = { id: 'Q-1', reservationId: 'R-1', customerId: 'C-1', qrUsed: true } as QuestionnaireData

    // 見直しリスト：台帳0回・有効名簿0件なので差分なし
    const review = buildVisitCountReview([customer], [cancelledEntry], [q])
    expect(review).toHaveLength(0)

    // 受付画面の前回ダイブ日：中止済み名簿は参照しない
    const history = buildVisitHistory(
      { reservationId: 'R-2', customerId: 'C-1' },
      { id: 'R-2', diveDate: '2026-09-01' },
      [makeCustomer({ visitCount: 1, lastVisit: '2026-07-10', countedReservationIds: '["R-0"]' })],
      [],
      [cancelledEntry],
    )
    expect(history).toEqual({ status: 'returning', pastVisits: 1, previousDiveDate: '2026-07-10' })

    // 予約進捗：中止済み名簿は checkedIn に数えない
    const progress = buildReservationProgress(
      [{ id: 'R-1', guestCount: 2 }],
      [q],
      [cancelledEntry],
    )
    expect(progress.get('R-1')?.checkedIn).toBe(0)

    // 当日の健康確認待ち：中止済み名簿は受付済み(checkedIn)として扱わない
    const pending = buildPendingHealthChecks({
      reservations: [{ id: 'R-1', diveDate: '2026-08-20', courseName: 'ファンダイビング', status: 'STS-03' }],
      questionnaires: [{
        ...q,
        lastName: '山田',
        firstName: '太郎',
        submittedAt: '2026-08-20T00:00:00.000Z',
        submissionState: 'complete',
        staffCheckStatus: '未確認',
      }],
      roster: [cancelledEntry],
      targetDate: '2026-08-20',
    })
    expect(pending).toHaveLength(1)
    expect(pending[0].checkedIn).toBe(false)
  })
})

describe('PATCH /api/roster（#177）', () => {
  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', 'test-only-session-secret')
    mock.getRoster.mockReset()
    mock.getCustomers.mockReset()
    mock.getQuestionnaires.mockReset()
    mock.getReservations.mockReset()
    mock.updateRoster.mockReset()
    mock.updateCustomer.mockReset()
    mock.getStaffUserById.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('正常リクエストで海況中止・来店取り消しを実行し no-store で返す', async () => {
    mock.getRoster.mockResolvedValue([makeRoster({ id: 'ROST-1', reservationId: 'R-1', diveDate: '2026-08-20' })])
    mock.getCustomers.mockResolvedValue([makeCustomer({ visitCount: 1, lastVisit: '2026-08-20', countedReservationIds: '["R-1"]' })])
    mock.getQuestionnaires.mockResolvedValue([])
    mock.getReservations.mockResolvedValue([{ id: 'R-1', diveDate: '2026-08-20' }])
    mock.updateRoster.mockResolvedValue(undefined)
    mock.updateCustomer.mockResolvedValue(undefined)

    const res = await PATCH(
      new NextRequest('http://localhost/api/roster', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: 'odp_session=staff-session' },
        body: JSON.stringify({ id: 'ROST-1', action: 'cancel_visit', reason: '台風中止' }),
      }),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.status).toBe('cancelled')
    expect(body.visitReverted).toBe(true)
    expect(mock.updateCustomer).toHaveBeenCalledWith(
      'C-1',
      expect.objectContaining({ visitCount: 0, lastVisit: '', countedReservationIds: '[]' }),
    )
  })

  it('不正な action は 400、権限不足は 403、未認証は 401 で拒否する', async () => {
    const bad = await PATCH(
      new NextRequest('http://localhost/api/roster', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: 'odp_session=staff-session' },
        body: JSON.stringify({ id: 'ROST-1', action: 'unknown' }),
      }),
    )
    expect(bad.status).toBe(400)

    mock.getStaffUserById.mockResolvedValue({
      id: 'U-RO',
      email: 'readonly@example.com',
      displayName: '閲覧のみ',
      role: 'staff',
      status: 'active',
      sessionVersion: 1,
      permissions: ['roster.read'],
    })
    const forbidden = await PATCH(
      new NextRequest('http://localhost/api/roster', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: 'odp_session=readonly-session' },
        body: JSON.stringify({ id: 'ROST-1', action: 'cancel_visit' }),
      }),
    )
    expect(forbidden.status).toBe(403)

    const unauth = await PATCH(
      new NextRequest('http://localhost/api/roster', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'ROST-1', action: 'cancel_visit' }),
      }),
    )
    expect(unauth.status).toBe(401)
  })

  it('ロック競合（DataStoreConflictError）時は 409 を返す', async () => {
    mock.getRoster.mockRejectedValueOnce(new DataStoreConflictError())

    const res = await PATCH(
      new NextRequest('http://localhost/api/roster', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: 'odp_session=staff-session' },
        body: JSON.stringify({ id: 'ROST-1', action: 'cancel_visit' }),
      }),
    )
    expect(res.status).toBe(409)
  })

  it('POST /api/roster で海況中止済みの問診票を再受付しようとすると 409 で拒否する', async () => {
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
    mock.getQuestionnaires.mockResolvedValue([{
      id: 'Q-1',
      reservationId: 'R-1',
      customerId: 'C-1',
      qrUsed: true,
      agreeRisk: true,
      agreeMedical: true,
      submissionState: 'complete',
    }])
    mock.getReservations.mockResolvedValue([{
      id: 'R-1',
      diveDate: today,
      courseName: 'ファンダイビング',
      status: 'STS-03',
    }])
    mock.getRoster.mockResolvedValue([
      makeRoster({ id: 'ROST-1', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: today, visitCancelled: true }),
    ])

    const res = await POST(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: 'odp_session=staff-session' },
        body: JSON.stringify({ questionnaireId: 'Q-1', method: '手動照合' }),
      }),
    )
    expect(res.status).toBe(409)
  })
})
