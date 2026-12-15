import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Reservation, QuestionnaireData } from '@/types'

const memory = vi.hoisted(() => ({
  reservations: [] as Reservation[],
  qs: [] as QuestionnaireData[],
  getReservations: vi.fn(),
  getQuestionnaires: vi.fn(),
  submitPublicQuestionnaire: vi.fn(),
}))
vi.mock('@/lib/dataStore', () => ({ store: {
  getReservations: memory.getReservations,
  getQuestionnaires: memory.getQuestionnaires,
  updateReservation: async (id: string, delta: Partial<Reservation>) => Object.assign(memory.reservations.find(r => r.id === id)!, delta),
  submitPublicQuestionnaire: memory.submitPublicQuestionnaire,
}, USE_POSTGRES: true, DataStoreError: class DataStoreError extends Error {
  constructor(public readonly code: string) { super(code) }
} }))
vi.mock('@/lib/storeLock', () => ({ withStoreWriteLock: async (work: () => Promise<unknown>) => work(), StoreBusyError: class extends Error {} }))
vi.mock('@/lib/session', () => ({
  SESSION_COOKIE: 'odp_session',
  verifySessionToken: async (token: string) => token === 'staff-session' ? { email: 'staff@example.com' } : null,
}))
import { GET, POST } from '@/app/api/public/questionnaires/route'
import { GET as staffQuestionnaireGet } from '@/app/api/questionnaires/route'
import { POST as issue, DELETE as revoke } from '@/app/api/reservations/questionnaire-url/route'
import { proxy as middleware } from '@/proxy'
import { findReservationByQuestionnaireToken, getQuestionnaireExpiry, getQrError, getQuestionnaireScanError } from '../questionnaireToken'
import { MSG } from '../messages'
import { RateLimitedError } from '../withRetry'
import { DataStoreError } from '@/lib/dataStore'

const token = 'input-token-with-at-least-128-bits'
const submissionId = '00000000-0000-4000-8000-000000000001'
const validForm = {
  submissionId,
  lastName: '山田',
  firstName: '太郎',
  lastNameKana: 'ヤマダ',
  firstNameKana: 'タロウ',
  birthDate: '1990-01-01',
  gender: 'unanswered',
  postalCode: '100-0001',
  address: '沖縄県那覇市',
  phone: '090-1234-5678',
  email: 'taro@example.com',
  emergencyName: '山田 花子',
  emergencyRelation: '家族',
  emergencyPhone: '090-9876-5432',
  heartDisease: false,
  hypertension: false,
  respiratoryDisease: false,
  earDisease: false,
  epilepsy: false,
  diabetes: false,
  pregnant: false,
  panicDisorder: false,
  medication: false,
  medicationName: '',
  medicalCertificate: false,
  latexAllergy: false,
  sleepCategory: '6時間以上',
  alcoholLastNight: false,
  alcoholToday: false,
  condition: 'good',
  conditionDetails: '',
  flightWithin48h: false,
  hasCCard: false,
  cCardType: '未取得',
  cCardOrg: '',
  lastDivePeriod: '初めて',
  totalDives: null,
  agreeRisk: true,
  agreeMedical: true,
  agreePhoto: false,
}
const request = (body: unknown) => new NextRequest('http://localhost/api/public/questionnaires', {
  method: 'POST',
  body: JSON.stringify({ ...validForm, ...(body as Record<string, unknown>) }),
  headers: { 'Content-Type': 'application/json' },
})
/** 状態確認GET。送信IDは端末と同じくヘッダーで送る（カンマ区切り・新しい順）。 */
const read = (value: string, ownSubmissionIds?: string) => GET(new NextRequest(
  'http://localhost/api/public/questionnaires?accessToken=' + encodeURIComponent(value),
  ownSubmissionIds === undefined ? undefined : { headers: { 'x-submission-ids': ownSubmissionIds } },
))
const staffRequest = (body: unknown) => new NextRequest('http://localhost/api/reservations/questionnaire-url', {
  method: 'POST', body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json', cookie: 'odp_session=staff-session' },
})
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
  vi.stubEnv('SESSION_SECRET', 'test-only-secret')
  memory.reservations = [{ id: 'R-1', diveDate: '2026-10-06', status: 'STS-03', questionnaireToken: token, questionnaireTokenExpiresAt: '2026-10-06T15:00:00.000Z' } as Reservation]
  memory.qs = [{ id: 'M-1', reservationId: 'R-1', qrToken: 'independent-reception-token', qrExpiresAt: '2026-10-06T15:00:00.000Z', qrUsed: false, submissionState: 'complete' } as QuestionnaireData]
  memory.getReservations.mockReset().mockResolvedValue(memory.reservations)
  memory.getQuestionnaires.mockReset().mockResolvedValue(memory.qs)
  memory.submitPublicQuestionnaire.mockReset().mockImplementation(async () => ({
    questionnaire: memory.qs[0],
    hasNextParticipant: false,
  }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

it.each([{ reservationId: 'R-1' }, { reservationToken: token }, { token }, { accessToken: 'R-1' }, { accessToken: 'independent-reception-token' }, { accessToken: { token } }])('rejects non-input credentials %j before saving', async body => {
  expect((await POST(request(body))).status).toBe(404)
  expect(memory.submitPublicQuestionnaire).not.toHaveBeenCalled()
})
it('resolves the reservation from accessToken even when a different reservationId is supplied', async () => {
  memory.reservations[0].guestCount = 2
  memory.submitPublicQuestionnaire.mockResolvedValueOnce({ questionnaire: memory.qs[0], hasNextParticipant: true })
  const response = await POST(request({ accessToken: token, reservationId: 'attacker-selected' }))
  expect(response.status).toBe(200)
  expect(memory.submitPublicQuestionnaire).toHaveBeenCalledWith(expect.objectContaining({
    reservationId: 'R-1',
    reservationToken: token,
    submissionId,
  }))
  expect(await response.json()).toMatchObject({
    questionnaireId: 'M-1',
    qrToken: 'independent-reception-token',
    hasNextParticipant: true,
  })
})
it('rejects incomplete public submissions before calling the persistence adapter', async () => {
  const response = await POST(request({ accessToken: token, firstName: '' }))

  expect(response.status).toBe(400)
  expect(await response.json()).toMatchObject({ errors: { firstName: expect.any(String) } })
  expect(memory.submitPublicQuestionnaire).not.toHaveBeenCalled()
})
it.each([
  ['questionnaire_replay_unavailable', 410, 'この問診票の受付QRは利用できません'],
  ['questionnaire_replay_incomplete', 409, '問診票の提出が完了していません。受付スタッフにお問い合わせください。'],
] as const)('returns no QR for a shared URL replay rejected as %s in PostgreSQL', async (code, status, error) => {
  memory.qs[0].submissionId = submissionId
  memory.submitPublicQuestionnaire.mockRejectedValueOnce(new DataStoreError(code))

  const response = await POST(request({ accessToken: token }))

  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({ error })
  expect(memory.submitPublicQuestionnaire).toHaveBeenCalledTimes(1)
})
it('rejects a new guest submission after all reservation slots are taken', async () => {
  memory.submitPublicQuestionnaire.mockRejectedValueOnce(new DataStoreError('reservation_guest_limit'))
  const response = await POST(request({ accessToken: token }))

  expect(response.status).toBe(409)
  expect(await response.json()).toMatchObject({ error: expect.stringContaining('予約人数分') })
  expect(memory.submitPublicQuestionnaire).toHaveBeenCalled()
})
it.each(['R-1', 'independent-reception-token', ''])('rejects GET using %s', async value => {
  expect((await read(value)).status).toBe(404)
})
it('returns only customer and reservation links for a customer history lookup', async () => {
  memory.qs = [
    { ...memory.qs[0], customerId: 'C-1', lastName: '表示しない' },
    { ...memory.qs[0], id: 'M-2', reservationId: 'R-2', customerId: 'C-2' },
  ]
  memory.getQuestionnaires.mockResolvedValue(memory.qs)

  const response = await staffQuestionnaireGet(new NextRequest(
    'http://localhost/api/questionnaires?customerId=C-1',
    { headers: { cookie: 'odp_session=staff-session' } },
  ))

  expect(response.status).toBe(200)
  expect(await response.json()).toEqual([{ customerId: 'C-1', reservationId: 'R-1' }])
})
it('returns MSG-17 with no-store when public questionnaire status GET is rate limited', async () => {
  memory.getReservations.mockRejectedValueOnce(new RateLimitedError('Sheets API rate limited'))

  const response = await read(token)

  expect(response.status).toBe(503)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({ error: MSG.RATE_LIMITED })
})
it.each(['STS-04', 'STS-06', 'cancelled'])('rejects cancelled or unavailable reservation %s for all guest access', async status => {
  memory.reservations[0].status = status
  expect((await read(token)).status).toBe(404)
  expect((await POST(request({ accessToken: token }))).status).toBe(404)
  expect((await issue(staffRequest({ id: 'R-1' }))).status).toBe(404)
})
it.each(['', 'invalid', '2026-10-06T00:00:00Z'])('rejects absent, malformed or boundary expiry %s', async expiry => {
  memory.reservations[0].questionnaireTokenExpiresAt = expiry
  expect((await read(token)).status).toBe(404)
  expect((await POST(request({ accessToken: token }))).status).toBe(410)
})
it('checks the current dive date and fails closed for invalid dates', () => {
  for (const diveDate of ['2026-10-05', '2026-02-30', 'invalid']) {
    expect(findReservationByQuestionnaireToken([{ ...memory.reservations[0], diveDate }], token)).toBeUndefined()
  }
  expect(getQuestionnaireExpiry('2026-12-31')).toBe('2026-12-31T15:00:00.000Z')
})
it('maps missing, expired, and used QR scans to their documented messages', () => {
  expect(getQuestionnaireScanError(undefined, 'unknown', 'QR読取')).toContain('MSG-11')
  expect(getQuestionnaireScanError({ ...memory.qs[0], submissionState: 'pending' }, memory.qs[0].id, '手動照合'))
    .toContain('再提出')
  expect(getQuestionnaireScanError({ ...memory.qs[0], qrUsed: true }, memory.qs[0].qrToken!, 'QR読取')).toContain('MSG-22')
  expect(getQuestionnaireScanError({ ...memory.qs[0], qrExpiresAt: '2026-10-05T15:00:00.000Z' }, memory.qs[0].qrToken!, 'QR読取')).toContain('MSG-10')
  expect(getQuestionnaireScanError({ ...memory.qs[0], qrExpiresAt: '2026-10-05T15:00:00.000Z' }, memory.qs[0].id, '手動照合')).toBeNull()
})
it.each([{ qrUsed: true }, { qrExpiresAt: '2026-10-06T00:00:00Z' }, { qrExpiresAt: 'invalid' }, { qrToken: '' }])('does not return unusable QR from GET or POST %j', async delta => {
  Object.assign(memory.qs[0], delta)
  memory.qs[0].submissionId = submissionId
  expect(getQrError(memory.qs[0])).not.toBeNull()
  expect((await read(token, submissionId)).status).toBe(410)
  expect((await POST(request({ accessToken: token }))).status).toBe(410)
  expect(memory.submitPublicQuestionnaire).not.toHaveBeenCalled()
})
it('retries a partially saved submission with the same ID after input-token expiry', async () => {
  memory.reservations[0].questionnaireTokenExpiresAt = '2026-10-05T00:00:00.000Z'
  memory.qs = [{ ...memory.qs[0], submissionId, submissionState: 'pending' }]
  memory.getQuestionnaires.mockResolvedValue(memory.qs)

  const response = await POST(request({ accessToken: token }))

  expect(response.status).toBe(200)
  expect(memory.submitPublicQuestionnaire).toHaveBeenCalledWith(expect.objectContaining({
    reservationId: 'R-1',
    reservationToken: token,
    submissionId,
  }))
})
it('restores completed QR only through input token and own submission ID, and does not expose pending submission', async () => {
  memory.qs[0].submissionId = submissionId
  const response = await read(token, submissionId)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toMatchObject({
    submitted: true,
    qrToken: 'independent-reception-token',
    hasNextParticipant: false,
  })
  memory.qs[0].submissionState = 'pending'
  expect(await (await read(token, submissionId)).json()).toEqual({ submitted: false })
})

describe('status GET with a group-shared questionnaire URL (Issue #111)', () => {
  const aliceId = '00000000-0000-4000-8000-00000000a11c'
  const bobId = '00000000-0000-4000-8000-000000000b0b'
  const complete = (id: string, ownSubmissionId: string, name: string, submittedAt: string) => ({
    id, reservationId: 'R-1', submissionId: ownSubmissionId, submissionState: 'complete',
    lastName: name, firstName: '太郎', lastNameKana: 'カナ', firstNameKana: 'タロウ', submittedAt,
    qrToken: `qr-${id}`, qrExpiresAt: '2026-10-06T15:00:00.000Z', qrUsed: false,
  } as QuestionnaireData)

  beforeEach(() => {
    memory.reservations[0].guestCount = 2
    memory.qs = [
      complete('M-1', aliceId, '安里', '2026-10-05T10:00:00.000Z'),
      complete('M-2', bobId, '比嘉', '2026-10-05T11:00:00.000Z'),
    ]
    memory.getQuestionnaires.mockResolvedValue(memory.qs)
  })

  it('returns only the submitted status to anyone holding the shared URL', async () => {
    const response = await read(token)

    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ submitted: true })
  })

  it('returns only the submitted status even when the latest QR is already used', async () => {
    memory.qs[1].qrUsed = true

    const response = await read(token)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ submitted: true })
  })

  it.each([
    [aliceId, 'M-1', '安里'],
    [bobId, 'M-2', '比嘉'],
  ])('returns the reception QR and name only for the submitter %s', async (ownId, questionnaireId, lastName) => {
    const body = await (await read(token, ownId)).json()

    expect(body).toMatchObject({ ok: true, submitted: true, questionnaireId, qrToken: `qr-${questionnaireId}`, lastName })
    const other = memory.qs.find((questionnaire) => questionnaire.id !== questionnaireId)!
    expect(JSON.stringify(body)).not.toContain(other.qrToken)
    expect(JSON.stringify(body)).not.toContain(other.lastName)
  })

  it('returns the own QR before every guest has submitted', async () => {
    memory.qs.pop()

    expect(await (await read(token, aliceId)).json())
      .toMatchObject({ ok: true, submitted: false, questionnaireId: 'M-1', qrToken: 'qr-M-1' })
    expect(await (await read(token)).json()).toEqual({ submitted: false })
  })

  it.each([
    ['an unknown submission ID', '00000000-0000-4000-8000-0000000fffff'],
    ['a malformed submission ID', 'not-a-uuid'],
    ['an empty submission ID', ''],
    ['the reception QR token', 'qr-M-1'],
  ])('does not return a QR for %s', async (_label, value) => {
    expect(await (await read(token, value)).json()).toEqual({ submitted: true })
  })

  it('does not return a QR submitted under another reservation', async () => {
    memory.qs.push({ ...complete('M-3', '00000000-0000-4000-8000-000000000c0c', '他予約', '2026-10-05T12:00:00.000Z'), reservationId: 'R-2' })

    expect(await (await read(token, '00000000-0000-4000-8000-000000000c0c')).json()).toEqual({ submitted: true })
  })

  it('returns 410 only to the submitter whose own QR is used or expired', async () => {
    memory.qs[0].qrUsed = true

    const expired = await read(token, aliceId)
    expect(expired.status).toBe(410)
    // 端末が使えなくなった送信IDだけを消せるよう、送られてきた送信IDを返す
    expect(await expired.json()).toMatchObject({ submissionId: aliceId })
    expect(await (await read(token, bobId)).json()).toMatchObject({ qrToken: 'qr-M-2' })
  })

  it('echoes the matched submission ID so the device can forget it for the next participant', async () => {
    expect(await (await read(token, aliceId)).json()).toMatchObject({ submissionId: aliceId, questionnaireId: 'M-1' })
  })

  it('does not accept the submission ID from the URL, keeping it out of access logs', async () => {
    const response = await GET(new NextRequest(
      'http://localhost/api/public/questionnaires?accessToken=' + encodeURIComponent(token) + '&submissionId=' + aliceId,
    ))

    expect(await response.json()).toEqual({ submitted: true })
  })

  it('matches the first own ID in device order and skips IDs of other reservations', async () => {
    const otherReservationId = '00000000-0000-4000-8000-000000000c0c'
    memory.qs.push({ ...complete('M-3', otherReservationId, '他予約', '2026-10-05T12:00:00.000Z'), reservationId: 'R-2' })

    expect(await (await read(token, `${otherReservationId}, not-a-uuid ,${bobId},${aliceId}`)).json())
      .toMatchObject({ questionnaireId: 'M-2', qrToken: 'qr-M-2' })
  })

  it('considers at most five submission IDs', async () => {
    const unknown = Array.from({ length: 5 }, (_, n) => `00000000-0000-4000-8000-0000000ff${String(n).padStart(3, '0')}`)

    expect(await (await read(token, [...unknown, aliceId].join(','))).json()).toEqual({ submitted: true })
    expect(await (await read(token, [...unknown.slice(0, 4), aliceId].join(','))).json()).toMatchObject({ qrToken: 'qr-M-1' })
  })

  it('restores the own QR through a reissued questionnaire URL', async () => {
    const result = await (await issue(staffRequest({ id: 'R-1', reissue: true }))).json()

    expect((await read(token, aliceId)).status).toBe(404)
    expect(await (await read(result.questionnaireToken, aliceId)).json()).toMatchObject({ questionnaireId: 'M-1', qrToken: 'qr-M-1' })
  })
})
it('reissue and revocation invalidate the old input credential without mutating consent or reception QR', async () => {
  const original = structuredClone(memory.qs)
  const result = await (await issue(staffRequest({ id: 'R-1', reissue: true }))).json()
  expect(result.questionnaireToken).not.toBe(token)
  expect(result.questionnaireToken).not.toBe(memory.qs[0].qrToken)
  expect(Buffer.from(result.questionnaireToken, 'base64url').length).toBe(32)
  expect((await read(token)).status).toBe(404)
  expect((await read(result.questionnaireToken)).status).toBe(200)
  expect((await revoke(staffRequest({ id: 'R-1' }))).status).toBe(200)
  expect((await read(result.questionnaireToken)).status).toBe(404)
  expect(memory.qs).toEqual(original)
})
it('protects staff scan and issuance endpoints while leaving token pages public', async () => {
  // 問診票管理画面（Issue #126）は複数形のパスで、公開の /questionnaire/[id] とは別にスタッフ保護する
  for (const path of ['/questionnaire/scan', '/questionnaire/scan/', '/questionnaires', '/questionnaires/M-0001', '/questionnaires/' + token]) {
    expect((await middleware(new NextRequest('http://localhost' + path))).status).toBe(307)
  }
  for (const path of ['/api/reservations/questionnaire-url', '/api/questionnaires', '/api/questionnaires/checkin', '/api/questionnaires/summary']) {
    expect((await middleware(new NextRequest('http://localhost' + path))).status).toBe(401)
  }
  expect((await middleware(new NextRequest('http://localhost/questionnaire/' + token))).status).toBe(200)
})
