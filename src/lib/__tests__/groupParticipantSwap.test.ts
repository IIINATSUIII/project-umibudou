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
    updateQuestionnaire: vi.fn(),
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
      session: { email: 'staff@example.com', role: 'owner', permissions: ['questionnaires.write'] },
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
})
