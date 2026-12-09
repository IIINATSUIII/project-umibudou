import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { QuestionnaireData, Reservation } from '@/types'
import {
  completedQuestionnairesForReservation,
  hasAllGuestQuestionnaires,
  hasQuestionnaireGuestSlot,
} from '../questionnaireCompletion'
import { buildReservationProgress } from '../reservationProgress'

const { storeMock, authMock } = vi.hoisted(() => ({
  storeMock: {
    getQuestionnaireById: vi.fn(),
    getQuestionnaires: vi.fn(),
    getReservations: vi.fn(),
    getRoster: vi.fn(),
    searchQuestionnaires: vi.fn(),
    updateQuestionnaire: vi.fn(),
    addRoster: vi.fn(),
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

import { PATCH } from '@/app/api/questionnaires/route'
import { GET as getCheckin, POST as postCheckin } from '@/app/api/questionnaires/checkin/route'
import { POST as postRoster } from '@/app/api/roster/route'
import { POST as postPublicCheckinQr } from '@/app/api/public/checkin-qr/route'

function makeReservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 'R-20261210-GRP',
    diveDate: '2026-12-10',
    timeSlot: 'morning',
    courseName: '体験ダイビング',
    guestName: '代表 太郎',
    guestPhone: '090-0000-0000',
    guestCount: 2,
    channel: 'hp',
    status: 'STS-02',
    ...overrides,
  }
}

function makeQuestionnaire(overrides: Partial<QuestionnaireData> = {}): QuestionnaireData {
  return {
    id: 'Q-1',
    reservationId: 'R-20261210-GRP',
    submittedAt: '2026-12-09T10:00:00.000Z',
    lastName: '参加',
    firstName: '一郎',
    lastNameKana: 'サンカ',
    firstNameKana: 'イチロウ',
    birthDate: '1990-01-01',
    gender: 'male',
    address: '沖縄県那覇市',
    phone: '090-1111-1111',
    emergencyName: '緊急 連絡',
    emergencyRelation: '家族',
    emergencyPhone: '090-2222-2222',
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
    consentAt: '2026-12-09T10:00:00.000Z',
    submissionState: 'complete',
    qrUsed: false,
    ...overrides,
  }
}

describe('複数人予約の参加者交代・一部キャンセル (#122)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authMock.requirePermission.mockResolvedValue({
      ok: true,
      session: { email: 'staff@example.com', role: 'owner', permissions: ['questionnaires.write', 'reservations.write'] },
    })
  })

  it('全員提出後に1名を replaced（参加者交代）にすると元の同意記録を保ったまま交代者の提出枠が空く', () => {
    const reservation = makeReservation({ guestCount: 2 })
    const q1 = makeQuestionnaire({ id: 'Q-1', lastName: '参加', firstName: '一郎' })
    const q2 = makeQuestionnaire({ id: 'Q-2', lastName: '参加', firstName: '二郎' })

    // 交代前は2/2で枠がいっぱい
    expect(hasQuestionnaireGuestSlot(reservation, [q1, q2])).toBe(false)
    expect(hasAllGuestQuestionnaires(reservation, [q1, q2])).toBe(true)

    // Q-2を交代扱いにする（記録自体は残る）
    const q2Replaced: QuestionnaireData = {
      ...q2,
      participantStatus: 'replaced',
      participantStatusNote: '参加者が三郎様へ交代',
    }
    expect(hasQuestionnaireGuestSlot(reservation, [q1, q2Replaced])).toBe(true)
    expect(hasAllGuestQuestionnaires(reservation, [q1, q2Replaced])).toBe(false)
    expect(completedQuestionnairesForReservation(reservation, [q1, q2Replaced]).map((q) => q.id)).toEqual(['Q-1'])

    // 交代者が同じ予約人数のまま提出できる
    const q3 = makeQuestionnaire({ id: 'Q-3', lastName: '交代', firstName: '三郎' })
    expect(hasAllGuestQuestionnaires(reservation, [q1, q2Replaced, q3])).toBe(true)
    expect(hasQuestionnaireGuestSlot(reservation, [q1, q2Replaced, q3])).toBe(false)
    // 元の問診・同意記録は保持されている
    expect(q2Replaced.agreeRisk).toBe(true)
    expect(q2Replaced.consentAt).toBe('2026-12-09T10:00:00.000Z')
  })

  it('1名だけ一部キャンセルしても残る参加者の進捗と受付状況が維持される', () => {
    const reservation = makeReservation({ guestCount: 2 })
    const q1 = makeQuestionnaire({ id: 'Q-1', qrUsed: true })
    const q2Cancelled = makeQuestionnaire({ id: 'Q-2', participantStatus: 'cancelled' })

    const progress = buildReservationProgress(
      [reservation],
      [q1, q2Cancelled],
      [{ id: 'RST-1', reservationId: reservation.id, questionnaireId: 'Q-1' }],
    )
    expect(progress.get(reservation.id)).toEqual({
      guestCount: 2,
      questionnaires: 1,
      checkedIn: 1,
    })
  })

  it('代表者が参加しない予約でも参加者の問診が有効に数えられる', () => {
    const reservation = makeReservation({ guestName: '申込 代表', guestCount: 1 })
    const participantQ = makeQuestionnaire({ id: 'Q-p1', lastName: '実際', firstName: '参加者' })
    expect(hasAllGuestQuestionnaires(reservation, [participantQ])).toBe(true)
  })

  it('PATCH /api/questionnaires で未受付の問診を replaced に更新できる', async () => {
    const existing = makeQuestionnaire({ id: 'Q-1', qrUsed: false })
    storeMock.getQuestionnaireById.mockResolvedValue(existing)
    storeMock.getReservations.mockResolvedValue([makeReservation()])
    storeMock.getRoster.mockResolvedValue([])
    storeMock.updateQuestionnaire.mockImplementation(async (_id, delta) => ({ ...existing, ...delta }))

    const req = new NextRequest('http://localhost/api/questionnaires', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'Q-1',
        participantStatus: 'replaced',
        participantStatusNote: '別の方へ交代',
      }),
    })
    const res = await PATCH(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.questionnaire.participantStatus).toBe('replaced')
    expect(body.questionnaire.participantStatusNote).toBe('別の方へ交代')
    expect(body.questionnaire.participantStatusUpdatedAt).toBeTruthy()
  })

  it('PATCH /api/questionnaires は受付済み（qrUsed: true）の問診の枠除外を 409 で拒否する', async () => {
    storeMock.getQuestionnaireById.mockResolvedValue(makeQuestionnaire({ id: 'Q-used', qrUsed: true }))

    const req = new NextRequest('http://localhost/api/questionnaires', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'Q-used', participantStatus: 'cancelled' }),
    })
    const res = await PATCH(req)
    expect(res.status).toBe(409)
    expect(storeMock.updateQuestionnaire).not.toHaveBeenCalled()
  })

  it('PATCH /api/questionnaires は不正な participantStatus を 400 で拒否する', async () => {
    const req = new NextRequest('http://localhost/api/questionnaires', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'Q-1', participantStatus: 'invalid' }),
    })
    const res = await PATCH(req)
    expect(res.status).toBe(400)
  })

  it('枠がいっぱい（2/2）の予約で枠外問診を active に戻そうとすると 409 で拒否される', async () => {
    const reservation = makeReservation({ guestCount: 2 })
    const q1 = makeQuestionnaire({ id: 'Q-1' })
    const q2Replaced = makeQuestionnaire({ id: 'Q-2', participantStatus: 'replaced' })
    const q3 = makeQuestionnaire({ id: 'Q-3' })
    storeMock.getQuestionnaireById.mockResolvedValue(q2Replaced)
    storeMock.getReservations.mockResolvedValue([reservation])
    storeMock.getQuestionnaires.mockResolvedValue([q1, q2Replaced, q3])

    const req = new NextRequest('http://localhost/api/questionnaires', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'Q-2', participantStatus: 'active' }),
    })
    const res = await PATCH(req)
    expect(res.status).toBe(409)
    expect(storeMock.updateQuestionnaire).not.toHaveBeenCalled()
  })

  it('枠外（cancelled / replaced）にした参加者の QR は checkin・名簿追加で 409 拒否され、公開QR一覧からも除外される', async () => {
    const token = 'qr-token-excluded-participant-0001'
    const resToken = 'reservation-token-for-group-swap-0001'
    const reservation = makeReservation({
      guestCount: 2,
      status: 'STS-03',
      questionnaireToken: resToken,
      questionnaireTokenExpiresAt: '2099-12-31T00:00:00.000Z',
    })
    const qActive = makeQuestionnaire({
      id: 'Q-1',
      qrToken: 'qr-token-active-participant-0001',
      qrExpiresAt: '2099-12-31T00:00:00.000Z',
    })
    const qCancelled = makeQuestionnaire({
      id: 'Q-2',
      lastName: '除外',
      firstName: '二郎',
      participantStatus: 'cancelled',
      qrToken: token,
      qrExpiresAt: '2099-12-31T00:00:00.000Z',
    })

    storeMock.searchQuestionnaires.mockResolvedValue([qCancelled])
    storeMock.getReservations.mockResolvedValue([reservation])
    storeMock.getQuestionnaires.mockResolvedValue([qActive, qCancelled])
    storeMock.getRoster.mockResolvedValue([])

    const checkinGet = await getCheckin(
      new NextRequest(`http://localhost/api/questionnaires/checkin?token=${token}`),
    )
    expect(checkinGet.status).toBe(409)

    storeMock.getReservations.mockClear()
    const checkinPost = await postCheckin(
      new NextRequest('http://localhost/api/questionnaires/checkin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      }),
    )
    expect(checkinPost.status).toBe(409)
    expect(storeMock.getReservations).not.toHaveBeenCalled()

    const rosterPost = await postRoster(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: 'Q-2', method: '手動照合' }),
      }),
    )
    expect(rosterPost.status).toBe(409)
    expect(storeMock.addRoster).not.toHaveBeenCalled()

    const publicQrRes = await postPublicCheckinQr(
      new NextRequest('http://localhost/api/public/checkin-qr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reservationId: reservation.id, reservationToken: resToken }),
      }),
    )
    expect(publicQrRes.status).toBe(200)
    const publicQrBody = await publicQrRes.json()
    expect(publicQrBody.participants).toHaveLength(1)
    expect(publicQrBody.participants[0].name).toBe('参加 一郎')
    expect(publicQrBody.incompleteCount).toBe(1)
  })
})
