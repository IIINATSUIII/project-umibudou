import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'

const { storeMock, authMock } = vi.hoisted(() => ({
  storeMock: {
    getQuestionnaires: vi.fn(),
    getReservations: vi.fn(),
    getRoster: vi.fn(),
    getCustomers: vi.fn(),
    addRoster: vi.fn(),
    updateRoster: vi.fn(),
    updateQuestionnaire: vi.fn(),
    updateCustomer: vi.fn(),
  },
  authMock: {
    requirePermission: vi.fn(),
  },
}))

vi.mock('@/lib/dataStore', () => ({
  DataStoreError: class DataStoreError extends Error {},
  USE_POSTGRES: false,
  store: storeMock,
}))

vi.mock('@/lib/staffAuth', () => ({
  requirePermission: authMock.requirePermission,
  staffJson: (body: unknown, init?: ResponseInit) => Response.json(body, init),
}))

import { POST as postRoster } from '@/app/api/roster/route'
import { PATCH as patchQuestionnaire } from '@/app/api/questionnaires/route'

function todayInTokyo(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
}

function shiftDate(baseYmd: string, days: number): string {
  const date = new Date(`${baseYmd}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function makeReservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 'R-TODAY-1',
    diveDate: todayInTokyo(),
    timeSlot: 'morning',
    courseName: '体験ダイビング',
    guestName: '山田 太郎',
    guestPhone: '090-1111-2222',
    guestCount: 1,
    channel: 'hp',
    status: 'STS-02',
    ...overrides,
  }
}

function makeQuestionnaire(overrides: Partial<QuestionnaireData> = {}): QuestionnaireData {
  return {
    id: 'Q-1',
    reservationId: 'R-TODAY-1',
    customerId: 'C-001',
    submittedAt: '2026-12-08T00:00:00.000Z',
    lastName: '山田',
    firstName: '太郎',
    lastNameKana: 'ヤマダ',
    firstNameKana: 'タロウ',
    birthDate: '1990-01-01',
    gender: 'male',
    address: '沖縄県那覇市',
    phone: '090-1111-2222',
    emergencyName: '山田 花子',
    emergencyRelation: '家族',
    emergencyPhone: '090-3333-4444',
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
    hasCCard: false,
    cCardType: '未取得',
    cCardOrg: '',
    lastDiveDate: '初めて',
    totalDives: 0,
    agreeRisk: true,
    agreeMedical: true,
    agreePhoto: true,
    qrToken: 'qr-token-1',
    qrExpiresAt: '2099-12-31T00:00:00.000Z',
    qrUsed: false,
    staffReviewStatus: '確認済',
    ...overrides,
  }
}

function makeCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 'C-001',
    lastName: '山田',
    firstName: '太郎',
    lastNameKana: 'ヤマダ',
    firstNameKana: 'タロウ',
    phone: '090-1111-2222',
    email: 'taro@example.test',
    lastVisit: '',
    visitCount: 0,
    hasCCard: false,
    cCardType: '',
    totalDives: 0,
    healthNotes: '',
    guideNotes: '',
    countedReservationIds: '[]',
    ...overrides,
  }
}

describe('問診・QRを利用できない場合の代替受付・保留・復旧整合 (#125)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authMock.requirePermission.mockResolvedValue({
      ok: true,
      session: { email: 'staff@example.test', role: 'owner', permissions: ['roster.write', 'questionnaires.write'] },
    })
  })

  it('同意（リスク説明または健康申告）が未確認の問診は名簿追加を 409 でブロックする', async () => {
    storeMock.getQuestionnaires.mockResolvedValue([makeQuestionnaire({ agreeMedical: false })])
    storeMock.getReservations.mockResolvedValue([makeReservation()])
    storeMock.getRoster.mockResolvedValue([])

    const res = await postRoster(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: 'Q-1', method: '手動照合' }),
      }),
    )
    expect(res.status).toBe(409)
    expect(storeMock.addRoster).not.toHaveBeenCalled()
  })

  it('受付保留中（checkinHoldReason あり）の問診は名簿追加を 409 でブロックする', async () => {
    storeMock.getQuestionnaires.mockResolvedValue([
      makeQuestionnaire({ checkinHoldReason: '医師許可書を確認待ち' }),
    ])
    storeMock.getReservations.mockResolvedValue([makeReservation()])
    storeMock.getRoster.mockResolvedValue([])

    const res = await postRoster(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: 'Q-1', method: '手動照合' }),
      }),
    )
    expect(res.status).toBe(409)
    expect(storeMock.addRoster).not.toHaveBeenCalled()
  })

  it('PATCH /api/questionnaires で保留理由の設定と解除ができる', async () => {
    storeMock.updateQuestionnaire.mockImplementation(async (id, delta) => ({
      ...makeQuestionnaire({ id }),
      ...delta,
    }))

    const holdRes = await patchQuestionnaire(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'Q-1', checkinHoldReason: '保護者同意確認待ち' }),
      }),
    )
    expect(holdRes.status).toBe(200)
    const held = await holdRes.json()
    expect(held.questionnaire.checkinHoldReason).toBe('保護者同意確認待ち')
    expect(held.questionnaire.checkinHeldAt).toBeTruthy()

    const releaseRes = await patchQuestionnaire(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'Q-1', checkinHoldReason: '' }),
      }),
    )
    expect(releaseRes.status).toBe(200)
    const released = await releaseRes.json()
    expect(released.questionnaire.checkinHoldReason).toBe('')
    expect(released.questionnaire.checkinHeldAt).toBe('')
  })

  it('通信断後の再操作でも名簿・来店回数が重複せず、qrUsed=true へ整合する', async () => {
    const existingEntry: RosterEntry = {
      id: 'L-existing',
      diveDate: todayInTokyo(),
      reservationId: 'R-TODAY-1',
      questionnaireId: 'Q-1',
      customerId: 'C-001',
      name: '山田 太郎',
      nameKana: 'ヤマダ タロウ',
      birthDate: '1990-01-01',
      age: 36,
      gender: 'male',
      address: '沖縄県那覇市',
      phone: '090-1111-2222',
      emergencyContact: '山田 花子（家族）',
      emergencyPhone: '090-3333-4444',
      course: '体験ダイビング',
      staffName: '',
      checkedInAt: '2026-12-08T01:00:00.000Z',
      checkInMethod: '手動照合',
    }
    // 名簿には入ったが qrUsed 更新と来店加算の前で応答が途切れた状態を再現
    storeMock.getQuestionnaires.mockResolvedValue([makeQuestionnaire({ qrUsed: false })])
    storeMock.getReservations.mockResolvedValue([makeReservation()])
    storeMock.getRoster.mockResolvedValue([existingEntry])
    storeMock.getCustomers.mockResolvedValue([makeCustomer({ visitCount: 0, countedReservationIds: '[]' })])
    storeMock.updateQuestionnaire.mockResolvedValue(makeQuestionnaire({ qrUsed: true }))
    storeMock.updateCustomer.mockResolvedValue(undefined)

    const res = await postRoster(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: 'Q-1', method: '手動照合' }),
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.alreadyExists).toBe(true)
    expect(body.visit).toBe('counted')
    // 名簿は二重追加されない
    expect(storeMock.addRoster).not.toHaveBeenCalled()
    // QR使用済み状態が true に収束する
    expect(storeMock.updateQuestionnaire).toHaveBeenCalledWith('Q-1', { qrUsed: true })
    // 来店回数は1回だけ加算される
    expect(storeMock.updateCustomer).toHaveBeenCalledTimes(1)
    expect(storeMock.updateCustomer.mock.calls[0][1].visitCount).toBe(1)
  })

  it('日付をまたぐ過去日の復旧受付は recovery: true + 手動照合で許可され、未来日やキャンセル済みは拒否される', async () => {
    const yesterday = shiftDate(todayInTokyo(), -1)
    const tomorrow = shiftDate(todayInTokyo(), 1)

    // 1. 通常の手動照合では昨日分は 409
    storeMock.getQuestionnaires.mockResolvedValue([makeQuestionnaire({ id: 'Q-y', reservationId: 'R-Y' })])
    storeMock.getReservations.mockResolvedValue([makeReservation({ id: 'R-Y', diveDate: yesterday })])
    storeMock.getRoster.mockResolvedValue([])
    const normalRes = await postRoster(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: 'Q-y', method: '手動照合' }),
      }),
    )
    expect(normalRes.status).toBe(409)

    // 2. recovery: true + 手動照合なら過去日の復旧受付が成功する
    storeMock.addRoster.mockImplementation(async (entry) => entry)
    storeMock.updateQuestionnaire.mockResolvedValue(makeQuestionnaire({ id: 'Q-y', qrUsed: true }))
    storeMock.getCustomers.mockResolvedValue([makeCustomer()])
    const recoveryRes = await postRoster(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: 'Q-y', method: '手動照合', recovery: true }),
      }),
    )
    expect(recoveryRes.status).toBe(200)
    const recoveryBody = await recoveryRes.json()
    expect(recoveryBody.recovered).toBe(true)
    expect(storeMock.addRoster).toHaveBeenCalledTimes(1)

    // 3. 未来日は recovery: true でも 409 で拒否
    storeMock.getReservations.mockResolvedValue([makeReservation({ id: 'R-Y', diveDate: tomorrow })])
    const futureRes = await postRoster(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: 'Q-y', method: '手動照合', recovery: true }),
      }),
    )
    expect(futureRes.status).toBe(409)

    // 4. キャンセル済み予約は recovery: true でも拒否
    storeMock.getReservations.mockResolvedValue([makeReservation({ id: 'R-Y', diveDate: yesterday, status: 'STS-04' })])
    const cancelledRes = await postRoster(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: 'Q-y', method: '手動照合', recovery: true }),
      }),
    )
    expect(cancelledRes.status).toBe(404)
  })

  it('同姓同名の候補が2名いても指定した questionnaireId だけが受付・QR使用済みになる', async () => {
    const qA = makeQuestionnaire({ id: 'Q-same-A', reservationId: 'R-A', customerId: 'C-A' })
    const qB = makeQuestionnaire({ id: 'Q-same-B', reservationId: 'R-B', customerId: 'C-B' })
    storeMock.getQuestionnaires.mockResolvedValue([qA, qB])
    storeMock.getReservations.mockResolvedValue([
      makeReservation({ id: 'R-A' }),
      makeReservation({ id: 'R-B' }),
    ])
    storeMock.getRoster.mockResolvedValue([])
    storeMock.getCustomers.mockResolvedValue([
      makeCustomer({ id: 'C-A' }),
      makeCustomer({ id: 'C-B' }),
    ])
    storeMock.addRoster.mockImplementation(async (entry) => entry)
    storeMock.updateQuestionnaire.mockResolvedValue({ ...qA, qrUsed: true })
    storeMock.updateCustomer.mockResolvedValue(undefined)

    const res = await postRoster(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: 'Q-same-A', method: '手動照合' }),
      }),
    )
    expect(res.status).toBe(200)
    expect(storeMock.addRoster).toHaveBeenCalledTimes(1)
    expect(storeMock.addRoster.mock.calls[0][0].questionnaireId).toBe('Q-same-A')
    expect(storeMock.updateQuestionnaire).toHaveBeenCalledTimes(1)
    expect(storeMock.updateQuestionnaire).toHaveBeenCalledWith('Q-same-A', { qrUsed: true })
    expect(storeMock.updateCustomer).toHaveBeenCalledTimes(1)
    expect(storeMock.updateCustomer.mock.calls[0][0]).toBe('C-A')
  })
})
