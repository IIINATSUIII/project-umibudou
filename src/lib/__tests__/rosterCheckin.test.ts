import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer, QuestionnaireData, Reservation, RosterEntry } from '@/types'

const memory = vi.hoisted(() => ({
  questionnaires: [] as QuestionnaireData[],
  reservations: [] as Reservation[],
  customers: [] as Customer[],
  roster: [] as RosterEntry[],
  getQuestionnaires: vi.fn(),
  getReservations: vi.fn(),
  getCustomers: vi.fn(),
  getRoster: vi.fn(),
  addRoster: vi.fn(),
  updateRoster: vi.fn(),
  updateQuestionnaire: vi.fn(),
  updateCustomer: vi.fn(),
}))

vi.mock('@/lib/dataStore', () => ({
  USE_POSTGRES: false,
  store: {
    getQuestionnaires: memory.getQuestionnaires,
    getReservations: memory.getReservations,
    getCustomers: memory.getCustomers,
    getRoster: memory.getRoster,
    addRoster: memory.addRoster,
    updateRoster: memory.updateRoster,
    updateQuestionnaire: memory.updateQuestionnaire,
    updateCustomer: memory.updateCustomer,
  },
}))

vi.mock('@/lib/storeLock', () => ({
  withStoreWriteLock: async (work: () => Promise<unknown>) => work(),
}))

vi.mock('@/lib/staffAuth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/staffAuth')>('@/lib/staffAuth')
  const authed = vi.fn().mockResolvedValue({
    ok: true,
    session: { email: 'staff@example.com' },
  })
  return {
    ...actual,
    requireStaffSession: authed,
    requirePermission: authed,
  }
})



import { POST } from '@/app/api/roster/route'
import { profileChangeNote } from '@/lib/customerMatching'

const qrToken = 'independent-reception-qr-token'

function request(method: 'QR読取' | '手動照合' = 'QR読取', source?: 'handoff') {
  return new NextRequest('http://localhost/api/roster', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ questionnaireId: 'Q-1', qrToken, method, source }),
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-06T00:00:00.000Z'))
  memory.questionnaires = [{
    id: 'Q-1',
    reservationId: 'R-1',
    customerId: 'C-1',
    lastName: '山田',
    firstName: '太郎',
    lastNameKana: 'ヤマダ',
    firstNameKana: 'タロウ',
    birthDate: '1990-10-07',
    gender: 'male',
    address: '沖縄県那覇市',
    phone: '090-1234-5678',
    emergencyName: '山田花子',
    emergencyRelation: '家族',
    emergencyPhone: '090-8765-4321',
    qrToken,
    qrExpiresAt: '2026-10-06T15:00:00.000Z',
    qrUsed: false,
    agreeRisk: true,
    agreeMedical: true,
  } as QuestionnaireData]
  memory.reservations = [{
    id: 'R-1', diveDate: '2026-10-06', status: 'STS-03', courseName: '体験ダイビング', staffName: 'スタッフ',
  } as Reservation]
  memory.customers = [{
    id: 'C-1', lastName: '山田', firstName: '太郎', phone: '090-1234-5678',
    visitCount: 2, lastVisit: '2026-09-01', countedReservationIds: '["R-0"]',
  } as Customer]
  memory.roster = []
  memory.getQuestionnaires.mockReset().mockImplementation(async () => memory.questionnaires)
  memory.getReservations.mockReset().mockImplementation(async () => memory.reservations)
  memory.getCustomers.mockReset().mockImplementation(async () => memory.customers)
  memory.getRoster.mockReset().mockImplementation(async () => memory.roster)
  memory.addRoster.mockReset().mockImplementation(async (entry: RosterEntry) => {
    memory.roster.push(entry)
    return entry
  })
  memory.updateRoster.mockReset().mockImplementation(async (id: string, delta: Pick<RosterEntry, 'customerId'>) => {
    Object.assign(memory.roster.find((item) => item.id === id)!, delta)
  })
  memory.updateCustomer.mockReset().mockImplementation(async (id: string, delta: Partial<Customer>) => {
    Object.assign(memory.customers.find((item) => item.id === id)!, delta)
  })
  memory.updateQuestionnaire.mockReset().mockImplementation(async (id: string, delta: Partial<QuestionnaireData>) => {
    const questionnaire = memory.questionnaires.find((item) => item.id === id)!
    Object.assign(questionnaire, delta)
    return questionnaire
  })
})

afterEach(() => {
  vi.useRealTimers()
})

it('saves a roster entry from the opaque QR token and marks the QR as used', async () => {
  const response = await POST(request())

  expect(response.status).toBe(200)
  expect(memory.roster).toHaveLength(1)
  expect(memory.roster[0]).toMatchObject({
    reservationId: 'R-1',
    questionnaireId: 'Q-1',
    customerId: 'C-1',
    name: '山田 太郎',
    course: '体験ダイビング',
    checkInMethod: 'QR読取',
  })
  expect(memory.questionnaires[0].qrUsed).toBe(true)
  expect(memory.updateQuestionnaire).toHaveBeenCalledWith('Q-1', { qrUsed: true })
})

it.each([
  { qrUsed: true, expected: 'MSG-22' },
  { qrExpiresAt: '2026-10-05T15:00:00.000Z', expected: 'MSG-10' },
])('rejects an unusable QR without creating a roster entry: $expected', async ({ expected, ...delta }) => {
  Object.assign(memory.questionnaires[0], delta)

  const response = await POST(request())
  const body = await response.json()

  expect(response.ok).toBe(false)
  expect(body.error).toContain(expected)
  expect(memory.roster).toHaveLength(0)
  expect(memory.addRoster).not.toHaveBeenCalled()
})

it('rejects a QR token that does not match the questionnaire', async () => {
  const invalidRequest = new NextRequest('http://localhost/api/roster', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ questionnaireId: 'Q-1', qrToken: 'wrong-token', method: 'QR読取' }),
  })

  const response = await POST(invalidRequest)

  expect(response.status).toBe(400)
  expect(memory.roster).toHaveLength(0)
  expect(memory.addRoster).not.toHaveBeenCalled()
})

it('rejects roster entry for an unsubmitted questionnaire', async () => {
  memory.questionnaires[0].submissionState = 'pending'
  const response = await POST(request())
  expect(response.status).toBe(409)
  expect(memory.addRoster).not.toHaveBeenCalled()
  expect(memory.updateQuestionnaire).not.toHaveBeenCalled()
})

it('rechecks the current reservation status before saving a used QR from the handoff inbox', async () => {
  memory.questionnaires[0].qrUsed = true
  memory.reservations[0].status = 'STS-02'

  const response = await POST(request('手動照合', 'handoff'))
  expect(response.status).toBe(409)
  expect(memory.addRoster).not.toHaveBeenCalled()

  memory.reservations[0].status = 'STS-03'
  expect((await POST(request('手動照合', 'handoff'))).status).toBe(200)
  expect(memory.roster).toHaveLength(1)
})

it('rejects a manual check-in outside the handoff inbox when the reservation is not confirmed (#189)', async () => {
  memory.reservations[0].status = 'STS-02'
  const response = await POST(request('手動照合'))
  expect(response.status).toBe(409)
  expect(memory.roster).toHaveLength(0)
})

describe('来店回数（Issue #96：受付＝名簿追加で1回だけ加算）', () => {
  it('名簿追加で来店回数を加算し、最終来店日をダイビング日にする', async () => {
    const response = await POST(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ visit: 'counted' })
    expect(memory.customers[0]).toMatchObject({ visitCount: 3, lastVisit: '2026-10-06' })
    expect(JSON.parse(memory.customers[0].countedReservationIds!)).toEqual(['R-0', 'R-1'])
  })

  it('同じ問診で再度受付しても二重に加算しない', async () => {
    await POST(request())
    const again = await POST(request('手動照合'))

    expect(again.status).toBe(200)
    expect(await again.json()).toMatchObject({ alreadyExists: true, visit: 'already_counted' })
    expect(memory.roster).toHaveLength(1)
    expect(memory.customers[0].visitCount).toBe(3)
  })

  it('加算が途中で失敗しても、再操作で1回だけ加算して収束する', async () => {
    memory.updateCustomer.mockRejectedValueOnce(new Error('injected failure'))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)

    expect((await POST(request())).status).toBe(500)
    expect(memory.roster).toHaveLength(1)
    expect(memory.customers[0].visitCount).toBe(2)

    // スタッフ画面は同じ受付方法（QR読取）で再送する。使用済みQRでも名簿追加済みなら加算まで進む。
    const retry = await POST(request())
    expect(retry.status).toBe(200)
    expect(await retry.json()).toMatchObject({ alreadyExists: true, visit: 'counted' })
    expect(memory.customers[0].visitCount).toBe(3)
  })

  it('名簿に追加されていない使用済みQRは、これまでどおり受付済みとして拒否する', async () => {
    memory.questionnaires[0].qrUsed = true

    const response = await POST(request())

    expect(response.status).toBe(409)
    expect(memory.roster).toHaveLength(0)
    expect(memory.updateCustomer).not.toHaveBeenCalled()
  })

  it('受付1件でのシート読み取りは、問診・予約・名簿・顧客を1回ずつに抑える', async () => {
    await POST(request())

    expect(memory.getQuestionnaires).toHaveBeenCalledTimes(1)
    expect(memory.getReservations).toHaveBeenCalledTimes(1)
    expect(memory.getRoster).toHaveBeenCalledTimes(1)
    expect(memory.getCustomers).toHaveBeenCalledTimes(1)
    expect(memory.customers[0].visitCount).toBe(3)
  })

  it('旧版で問診送信時に加算済みの予約は、受付時に重ねて加算しない', async () => {
    memory.customers[0].countedReservationIds = '["R-0","R-1"]'

    await POST(request())

    expect(memory.customers[0].visitCount).toBe(2)
    expect(memory.updateCustomer).not.toHaveBeenCalled()
  })

  it('手入力の最終来店日（2026/11/1）もそろえて比べ、より新しければ巻き戻さない', async () => {
    memory.customers[0].lastVisit = '2026/11/1'

    await POST(request())

    expect(memory.customers[0]).toMatchObject({ visitCount: 3, lastVisit: '2026-11-01' })
  })

  it('3点一致で自動紐付けし、連絡先の違いだけで要対応の問診は、受付時に加算する', async () => {
    Object.assign(memory.questionnaires[0], {
      staffReviewStatus: '要対応',
      staffReviewNotes: profileChangeNote('C-1', ['phone']),
    })

    const response = await POST(request())

    expect(await response.json()).toMatchObject({ visit: 'counted' })
    expect(memory.roster[0].customerId).toBe('C-1')
    expect(memory.customers[0].visitCount).toBe(3)
  })

  it('顧客IDが付いていても、反映先が決まっていない要対応（新規登録の途中など）は加算しない', async () => {
    Object.assign(memory.questionnaires[0], {
      staffReviewStatus: '要対応',
      staffReviewNotes: '新規顧客として登録中（C-1）。完了していない場合はもう一度「新規顧客として登録」を押してください。',
    })

    expect(await (await POST(request())).json()).toMatchObject({ visit: 'unconfirmed' })
    expect(memory.roster[0].customerId).toBe('')
    expect(memory.customers[0].visitCount).toBe(2)
  })

  it('本人確認が要対応の問診は受付できるが、来店回数は加算しない', async () => {
    Object.assign(memory.questionnaires[0], { customerId: undefined, staffReviewStatus: '要対応' })

    const response = await POST(request())

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ visit: 'unconfirmed' })
    expect(memory.roster[0].customerId).toBe('')
    expect(memory.customers[0].visitCount).toBe(2)
  })

  it('旧版で別の顧客に付けた名簿は、再操作で問診票の顧客IDに直す（加算済みでも）', async () => {
    memory.customers[0].countedReservationIds = '["R-0","R-1"]'
    memory.roster = [{ id: 'L-1', questionnaireId: 'Q-1', reservationId: 'R-1', customerId: 'C-OTHER' } as RosterEntry]

    expect(await (await POST(request('手動照合'))).json()).toMatchObject({ alreadyExists: true, visit: 'already_counted' })
    expect(memory.roster[0].customerId).toBe('C-1')
    expect(memory.customers[0].visitCount).toBe(2)
  })

  it('氏名や電話番号が同じだけの顧客には名簿を紐付けない', async () => {
    memory.questionnaires[0].customerId = undefined

    await POST(request())

    expect(memory.roster[0].customerId).toBe('')
    expect(memory.updateCustomer).not.toHaveBeenCalled()
  })

  it.each(['STS-01', 'STS-02', 'pending'])(
    '未確定の予約（%s）は手動照合でも名簿へ追加できず 409 を返す（#189）',
    async (status) => {
      memory.reservations[0].status = status

      const response = await POST(request('手動照合'))

      expect(response.status).toBe(409)
      expect(await response.json()).toEqual({
        error: '予約が確定していないため受付できません。予約管理で確定してください。',
      })
      expect(memory.addRoster).not.toHaveBeenCalled()
      expect(memory.updateCustomer).not.toHaveBeenCalled()
    },
  )

  it.each(['STS-03', 'confirmed'])(
    '確定済みの予約（%s）は手動照合で名簿へ追加できる（#189）',
    async (status) => {
      memory.reservations[0].status = status

      const response = await POST(request('手動照合'))

      expect(response.status).toBe(200)
      expect(memory.addRoster).toHaveBeenCalledTimes(1)
    },
  )
})
