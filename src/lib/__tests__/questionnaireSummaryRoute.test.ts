import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createSessionToken, SESSION_COOKIE } from '../session'
import type { QuestionnaireData, Reservation } from '@/types'

const reads = vi.hoisted(() => ({
  questionnaires: vi.fn(),
  reservations: vi.fn(),
}))
vi.mock('@/lib/listReads', () => ({
  getQuestionnairesForList: reads.questionnaires,
  getReservationsForList: reads.reservations,
}))

import { GET } from '@/app/api/questionnaires/summary/route'

const questionnaires = [
  {
    id: 'M-0001', reservationId: 'R-1', submittedAt: '2026-12-01T00:00:00.000Z',
    lastName: '海野', firstName: '太郎', lastNameKana: 'ウミノ', firstNameKana: 'タロウ',
    phone: '090-1234-5678', address: '沖縄県那覇市1-1', emergencyName: '海野花子',
    heartDisease: true, medication: true, medicationName: '降圧剤', qrToken: 'secret-token',
    staffReviewStatus: '要対応', customerId: 'C-0001', submissionState: 'complete',
  },
  {
    id: 'M-0002', reservationId: 'R-2', submittedAt: '2026-12-02T00:00:00.000Z',
    lastName: '山田', firstName: '花子', lastNameKana: 'ヤマダ', firstNameKana: 'ハナコ',
    phone: '080-9999-0000', submissionState: 'complete',
  },
] as unknown as QuestionnaireData[]

const reservations = [
  { id: 'R-1', diveDate: '2026-12-10', courseName: 'ファンダイブ', status: 'STS-03' },
  { id: 'R-2', diveDate: '2026-12-11', courseName: '体験ダイビング', status: 'STS-03' },
] as Reservation[]

async function get(query = '') {
  const token = await createSessionToken('staff@example.com')
  return GET(new NextRequest(`http://localhost/api/questionnaires/summary${query}`, {
    headers: { cookie: `${SESSION_COOKIE}=${token}` },
  }))
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', 'questionnaire-summary-test-secret')
  reads.questionnaires.mockResolvedValue(questionnaires)
  reads.reservations.mockResolvedValue(reservations)
})
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks() })

it('returns list rows joined with the reservation without health details or contact data', async () => {
  const response = await get()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const body = await response.json()
  expect(body).toHaveLength(2)
  expect(body[0]).toMatchObject({
    id: 'M-0001', diveDate: '2026-12-10', courseName: 'ファンダイブ',
    healthAlertCount: 2, staffReviewStatus: '要対応',
  })
  const text = JSON.stringify(body)
  for (const secret of ['降圧剤', '沖縄県那覇市', '海野花子', 'secret-token', 'heartDisease']) {
    expect(text).not.toContain(secret)
  }
})

it('narrows to one questionnaire when an id is given', async () => {
  const body = await (await get('?id=M-0002')).json()
  expect(body.map((row: { id: string }) => row.id)).toEqual(['M-0002'])
})

it('reads the latest data when fresh=1 is given', async () => {
  await get('?fresh=1')
  expect(reads.questionnaires).toHaveBeenCalledWith({ fresh: true })
  expect(reads.reservations).toHaveBeenCalledWith({ fresh: true })
})

it('rejects an overly long id before reading data', async () => {
  const response = await get(`?id=${'x'.repeat(201)}`)
  expect(response.status).toBe(400)
  expect(reads.questionnaires).not.toHaveBeenCalled()
})
