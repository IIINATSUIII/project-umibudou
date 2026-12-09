import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'
import { buildReservationProgress } from '../reservationProgress'
import { hasQuestionnaireGuestSlot, isReservedReplacementSlot } from '../questionnaireCompletion'
import { PENDING_SUBMISSION_IDS_HEADER, SUBMISSION_IDS_HEADER } from '../questionnaireCompletedSubmission'

const { memory, storeMock, authMock } = vi.hoisted(() => {
  const memory = {
    reservations: [] as Reservation[],
    questionnaires: [] as QuestionnaireData[],
    customers: [] as Customer[],
    roster: [] as RosterEntry[],
  }
  const storeMock = {
    getReservations: vi.fn(async () => memory.reservations),
    getQuestionnaires: vi.fn(async () => memory.questionnaires),
    getQuestionnaireById: vi.fn(async (id: string) => memory.questionnaires.find((q) => q.id === id)),
    getCustomers: vi.fn(async () => memory.customers),
    getRoster: vi.fn(async () => memory.roster),
    addQuestionnaire: vi.fn(async (data: Omit<QuestionnaireData, 'id'>) => {
      const created: QuestionnaireData = { ...data, id: `Q-NEW-${memory.questionnaires.length + 1}` }
      memory.questionnaires.push(created)
      return created
    }),
    addReplacementQuestionnaire: vi.fn(async (sourceId: string, data: Omit<QuestionnaireData, 'id'>) => {
      const source = memory.questionnaires.find((q) => q.id === sourceId)
      if (!source) throw new Error('Replacement source is missing')
      const created = { ...data, id: `Q-NEW-${memory.questionnaires.length + 1}` }
      source.replacementUsedByQuestionnaireId = created.id
      memory.questionnaires.push(created)
      return created
    }),
    updateQuestionnaire: vi.fn(async (id: string, delta: Partial<QuestionnaireData>) => {
      const target = memory.questionnaires.find((q) => q.id === id)
      if (!target) throw new Error('not found')
      Object.assign(target, delta)
      return { ...target }
    }),
    updateReservation: vi.fn(async (id: string, delta: Partial<Reservation>) => {
      const target = memory.reservations.find((r) => r.id === id)
      if (target) Object.assign(target, delta)
    }),
    addCustomer: vi.fn(async (customer: Customer) => {
      memory.customers.push(customer)
    }),
    updateCustomer: vi.fn(async () => undefined),
  }
  const authMock = {
    requirePermission: vi.fn(),
  }
  return { memory, storeMock, authMock }
})

vi.mock('@/lib/dataStore', () => ({
  DataStoreError: class DataStoreError extends Error {},
  USE_POSTGRES: false,
  store: storeMock,
}))

vi.mock('@/lib/staffAuth', () => ({
  requirePermission: authMock.requirePermission,
  staffJson: (body: unknown, init?: ResponseInit) => Response.json(body, init),
}))

import { PATCH as patchQuestionnaire } from '@/app/api/questionnaires/route'
import { GET as getPublicQuestionnaire, POST as postPublicQuestionnaire } from '@/app/api/public/questionnaires/route'

const SHARED_TOKEN = 'shared-reservation-token-for-issue-160-test'

function makeReservation(): Reservation {
  return {
    id: 'R-20261220-160',
    diveDate: '2099-12-20',
    timeSlot: 'morning',
    courseName: '体験ダイビング',
    guestName: '代表 太郎',
    guestPhone: '090-0000-0000',
    guestCount: 2,
    channel: 'hp',
    status: 'STS-03',
    questionnaireToken: SHARED_TOKEN,
    questionnaireTokenExpiresAt: '2099-12-21T00:00:00.000Z',
  }
}

function makeQuestionnaire(overrides: Partial<QuestionnaireData> = {}): QuestionnaireData {
  return {
    id: 'Q-1',
    reservationId: 'R-20261220-160',
    submittedAt: '2026-12-08T01:00:00.000Z',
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
    consentAt: '2026-12-08T01:00:00.000Z',
    qrToken: 'qr-token-q1-00000000000001',
    qrExpiresAt: '2099-12-21T00:00:00.000Z',
    qrUsed: false,
    submissionState: 'complete',
    ...overrides,
  }
}

function replacementSubmissionPayload(accessToken: string, submissionId: string) {
  return {
    accessToken,
    submissionId,
    lastName: '交代',
    firstName: '三郎',
    lastNameKana: 'コウタイ',
    firstNameKana: 'サブロウ',
    birthDate: '1995-05-05',
    gender: 'male',
    postalCode: '900-0001',
    address: '沖縄県那覇市牧志1-1-1',
    phone: '090-7777-8888',
    email: 'saburo@example.test',
    emergencyName: '緊急 太郎',
    emergencyRelation: '家族',
    emergencyPhone: '090-9999-0000',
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
    agreePhoto: true,
  }
}

describe('専用交代枠と1回限りの提出資格 (#160)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    memory.reservations = [makeReservation()]
    memory.questionnaires = [
      makeQuestionnaire({ id: 'Q-1', qrUsed: true }),
      makeQuestionnaire({ id: 'Q-2', lastName: '交代前', firstName: '二郎', qrUsed: false }),
    ]
    memory.customers = []
    memory.roster = [
      {
        id: 'L-1',
        diveDate: '2099-12-20',
        reservationId: 'R-20261220-160',
        questionnaireId: 'Q-1',
        customerId: '',
        name: '参加 一郎',
        nameKana: 'サンカ イチロウ',
        birthDate: '1990-01-01',
        age: 36,
        gender: 'male',
        address: '沖縄県那覇市',
        phone: '090-1111-1111',
        emergencyContact: '緊急 連絡（家族）',
        emergencyPhone: '090-2222-2222',
        course: '体験ダイビング',
        staffName: '',
        checkedInAt: '2026-12-08T01:00:00.000Z',
        checkInMethod: 'QR読取',
      },
    ]
    authMock.requirePermission.mockResolvedValue({
      ok: true,
      session: { email: 'staff@example.test', role: 'owner', permissions: ['questionnaires.write', 'reservations.write'] },
    })
  })

  it('2人提出済・1人受付済の予約で未受付の1人だけ交代でき、共有URL流出・再利用・重複送信を防ぎつつ進捗 2/2→1/2→2/2・受付 1/2 を維持する', async () => {
    // 初期進捗: 2/2, 受付 1/2
    expect(buildReservationProgress(memory.reservations, memory.questionnaires, memory.roster).get('R-20261220-160'))
      .toEqual({ guestCount: 2, questionnaires: 2, checkedIn: 1 })

    // 1. 未受付の Q-2 を交代登録して1回限りの専用トークンを発行
    const replaceRes = await patchQuestionnaire(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'Q-2', participantStatus: 'replaced', participantStatusNote: '三郎様へ交代' }),
      }),
    )
    expect(replaceRes.status).toBe(200)
    const replaceBody = await replaceRes.json()
    const replacementToken = replaceBody.replacementToken as string
    expect(replacementToken).toBeTruthy()
    expect(isReservedReplacementSlot(memory.questionnaires[1])).toBe(true)

    // 進捗: 1/2, 受付 1/2。旧問診・同意はそのまま保全されている
    expect(buildReservationProgress(memory.reservations, memory.questionnaires, memory.roster).get('R-20261220-160'))
      .toEqual({ guestCount: 2, questionnaires: 1, checkedIn: 1 })
    expect(memory.questionnaires[1].agreeRisk).toBe(true)
    expect(memory.questionnaires[1].consentAt).toBe('2026-12-08T01:00:00.000Z')

    // 2. 共有URLからは交代専用枠を消費できない（hasQuestionnaireGuestSlot=false, POST=409）
    expect(hasQuestionnaireGuestSlot(memory.reservations[0], memory.questionnaires)).toBe(false)
    const sharedPost = await postPublicQuestionnaire(
      new NextRequest('http://localhost/api/public/questionnaires', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          replacementSubmissionPayload(SHARED_TOKEN, '00000000-0000-4000-8000-000000000099'),
        ),
      }),
    )
    expect(sharedPost.status).toBe(409)

    // 3. 交代専用トークンでの GET は submitted: false, isReplacement: true を返す
    const repGet = await getPublicQuestionnaire(
      new NextRequest(`http://localhost/api/public/questionnaires?accessToken=${encodeURIComponent(replacementToken)}`),
    )
    expect(repGet.status).toBe(200)
    expect(await repGet.json()).toEqual({ submitted: false, isReplacement: true })

    // 4. 交代専用トークンで交代者が提出成功 → 進捗 2/2, 受付 1/2
    const subId = '00000000-0000-4000-8000-000000000160'
    const repPost = await postPublicQuestionnaire(
      new NextRequest('http://localhost/api/public/questionnaires', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(replacementSubmissionPayload(replacementToken, subId)),
      }),
    )
    expect(repPost.status).toBe(200)
    const repPostBody = await repPost.json()
    expect(repPostBody.ok).toBe(true)
    expect(memory.questionnaires[1].replacementUsedByQuestionnaireId).toBe(repPostBody.questionnaireId)
    expect(buildReservationProgress(memory.reservations, memory.questionnaires, memory.roster).get('R-20261220-160'))
      .toEqual({ guestCount: 2, questionnaires: 2, checkedIn: 1 })

    // 5. 同じ submissionId の再送は重複作成せず冪等に成功する
    const replayPost = await postPublicQuestionnaire(
      new NextRequest('http://localhost/api/public/questionnaires', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(replacementSubmissionPayload(replacementToken, subId)),
      }),
    )
    expect(replayPost.status).toBe(200)
    expect(memory.questionnaires).toHaveLength(3)

    // 6. 別の submissionId で交代資格を再利用しようとすると 410 で拒否される
    const reusePost = await postPublicQuestionnaire(
      new NextRequest('http://localhost/api/public/questionnaires', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          replacementSubmissionPayload(replacementToken, '00000000-0000-4000-8000-000000000161'),
        ),
      }),
    )
    expect(reusePost.status).toBe(410)
    expect(memory.questionnaires).toHaveLength(3)
  })

  it('予約変更権限なし（403）・名簿追加済み（409）・既交代登録済み（409）では書き込みを行わない', async () => {
    // 1. reservations.write 権限なし → 403
    authMock.requirePermission.mockResolvedValueOnce({
      ok: true,
      session: { email: 'limited@example.test', role: 'staff', permissions: ['questionnaires.write'] },
    })
    const forbiddenRes = await patchQuestionnaire(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'Q-2', participantStatus: 'replaced' }),
      }),
    )
    expect(forbiddenRes.status).toBe(403)
    expect(storeMock.updateQuestionnaire).not.toHaveBeenCalled()

    // 2. 名簿追加済み（qrUsed が false でも roster にある）→ 409
    memory.questionnaires[0].qrUsed = false
    const checkedInRes = await patchQuestionnaire(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'Q-1', participantStatus: 'replaced' }),
      }),
    )
    expect(checkedInRes.status).toBe(409)
    expect(storeMock.updateQuestionnaire).not.toHaveBeenCalled()

    // 3. 既に交代登録済み → 409
    memory.questionnaires[1].participantStatus = 'replaced'
    const alreadyReplacedRes = await patchQuestionnaire(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'Q-2', participantStatus: 'replaced' }),
      }),
    )
    expect(alreadyReplacedRes.status).toBe(409)
    expect(storeMock.updateQuestionnaire).not.toHaveBeenCalled()

    // 4. cancelled → replaced も定員超過を防ぐため 409 で拒否
    memory.questionnaires[1].participantStatus = 'cancelled'
    const cancelledToReplacedRes = await patchQuestionnaire(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'Q-2', participantStatus: 'replaced' }),
      }),
    )
    expect(cancelledToReplacedRes.status).toBe(409)
    expect(storeMock.updateQuestionnaire).not.toHaveBeenCalled()
  })

  it('交代票の保存後に結果が不明でも、同じ送信だけが再開できる', async () => {
    const token = 'replacement-test-token'
    const source = memory.questionnaires[1]
    source.participantStatus = 'replaced'
    source.replacementToken = token
    source.replacementTokenExpiresAt = '2099-12-21T00:00:00.000Z'
    const submissionId = '00000000-0000-4000-8000-000000000160'
    const send = (id: string, lastName?: string) => postPublicQuestionnaire(new NextRequest('http://localhost/api/public/questionnaires', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...replacementSubmissionPayload(token, id), ...(lastName ? { lastName } : {}) }),
    }))

    const atomicSave = storeMock.addReplacementQuestionnaire.getMockImplementation()!
    storeMock.addReplacementQuestionnaire.mockImplementationOnce(async (sourceId, data) => {
      await atomicSave(sourceId, data)
      throw new Error('Simulated storage response interruption')
    })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await send(submissionId)).status).toBe(500)
      const saved = memory.questionnaires[2]
      expect(source.replacementUsedByQuestionnaireId).toBe(saved.id)
      expect(saved.submissionState).toBe('pending')
      expect(storeMock.addQuestionnaire).not.toHaveBeenCalled()

      const url = `http://localhost/api/public/questionnaires?accessToken=${token}`
      expect((await getPublicQuestionnaire(new NextRequest(url))).status).toBe(410)
      const recoveryRequest = (id: string) => getPublicQuestionnaire(new NextRequest(url, {
        headers: { [PENDING_SUBMISSION_IDS_HEADER]: id },
      }))
      const unrelatedId = '00000000-0000-4000-8000-000000000161'
      expect((await recoveryRequest(unrelatedId)).status).toBe(410)
      const recovery = await recoveryRequest(submissionId)
      expect(await recovery.json()).toEqual({ submitted: false, isReplacement: true, resumeSubmissionId: submissionId })
      const resume = await getPublicQuestionnaire(new NextRequest(url, {
        headers: { 'X-Submission-Ids': submissionId },
      }))
      expect(await resume.json()).toEqual({ submitted: false, isReplacement: true })
      expect((await send(unrelatedId)).status).toBe(410)
      const retried = await send(submissionId, '再入力')
      expect(retried.status).toBe(200)
      expect(await retried.json()).toMatchObject({ questionnaireId: saved.id, lastName: saved.lastName })
      // 提出まで成功して応答だけ失った場合も、保留中IDで受付QRや氏名を返さない。
      const responseLost = await recoveryRequest(submissionId)
      expect(await responseLost.json()).toEqual({ submitted: false, isReplacement: true, resumeSubmissionId: submissionId })
      expect(memory.questionnaires).toHaveLength(3)
      expect(storeMock.addReplacementQuestionnaire).toHaveBeenCalledTimes(1)
    } finally {
      log.mockRestore()
    }
  })

  it.each<[string, Partial<QuestionnaireData>]>([
    ['受付済み', { qrUsed: true }],
    ['QR期限切れ', { qrExpiresAt: '2000-01-01T00:00:00.000Z' }],
    ['一部キャンセル', { participantStatus: 'cancelled' }],
    ['再交代', { participantStatus: 'replaced', submissionState: 'pending' }],
  ])('交代先が%sの場合は、どの送信IDのヘッダーでも再開案内や受付QRを返さない', async (_, invalidated) => {
    const token = 'replacement-test-token'
    const submissionId = '00000000-0000-4000-8000-000000000160'
    Object.assign(memory.questionnaires[1], {
      participantStatus: 'replaced',
      replacementToken: token,
      replacementTokenExpiresAt: '2099-12-21T00:00:00.000Z',
      replacementUsedByQuestionnaireId: 'Q-3',
    })
    memory.questionnaires.push(makeQuestionnaire({ id: 'Q-3', submissionId, ...invalidated }))

    const url = `http://localhost/api/public/questionnaires?accessToken=${token}`
    for (const header of [PENDING_SUBMISSION_IDS_HEADER, SUBMISSION_IDS_HEADER]) {
      const result = await getPublicQuestionnaire(new NextRequest(url, { headers: { [header]: submissionId } }))
      expect(result.status).toBe(410)
      expect(result.headers.get('Cache-Control')).toBe('no-store')
      expect(Object.keys(await result.json()).filter((key) => key !== 'submissionId')).toEqual(['error'])
    }
    const retry = await postPublicQuestionnaire(new NextRequest('http://localhost/api/public/questionnaires', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(replacementSubmissionPayload(token, submissionId)),
    }))
    expect(retry.status).toBe(410)
    expect(Object.keys(await retry.json())).toEqual(['error'])
  })

  it('共有端末で別参加者の X-Submission-Ids が送られても未使用の交代URLは誤照合せず、別参加者の submissionId POST で交代枠を消費しない', async () => {
    const q1SubId = '00000000-0000-4000-8000-000000000001'
    memory.questionnaires[0].submissionId = q1SubId

    const replaceRes = await patchQuestionnaire(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'Q-2', participantStatus: 'replaced' }),
      }),
    )
    const { replacementToken } = (await replaceRes.json()) as { replacementToken: string }

    // 1. 参加者1の送信IDヘッダー付きで未使用の交代URLへ GET → 誤照合せず submitted: false
    const repGet = await getPublicQuestionnaire(
      new NextRequest(
        `http://localhost/api/public/questionnaires?accessToken=${encodeURIComponent(replacementToken)}`,
        { headers: { 'x-submission-ids': q1SubId } },
      ),
    )
    expect(repGet.status).toBe(200)
    expect(await repGet.json()).toEqual({ submitted: false, isReplacement: true })

    // 2. 参加者1の submissionId を未使用の交代URLへ POST → 409 拒否、交代枠は未消費のまま
    const hijackPost = await postPublicQuestionnaire(
      new NextRequest('http://localhost/api/public/questionnaires', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(replacementSubmissionPayload(replacementToken, q1SubId)),
      }),
    )
    expect(hijackPost.status).toBe(409)
    expect(memory.questionnaires[1].replacementUsedByQuestionnaireId).toBe('')

    // 3. replaced → cancelled に変更すると交代トークンがクリアされ、レスポンスに replacementUrl が含まれない
    const cancelRes = await patchQuestionnaire(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: 'Q-2', participantStatus: 'cancelled' }),
      }),
    )
    expect(cancelRes.status).toBe(200)
    const cancelBody = await cancelRes.json()
    expect(cancelBody.replacementUrl).toBeUndefined()
    expect(memory.questionnaires[1].replacementToken).toBe('')
  })
})
