import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createSessionToken, SESSION_COOKIE } from '../session'
import { matchCustomer } from '../customerMatching'
import { buildDiveHistory } from '../diveHistory'
import { buildMergedCustomerUpdate, mergeGuideNotes } from '../customerMerge'
import type { Customer, QuestionnaireData, Reservation } from '@/types'

const store = await import('../localStore')

vi.mock('@/lib/dataStore', () => ({
  store,
  USE_POSTGRES: false,
  USES_SHEETS_STORE: false,
  DataStoreError: class extends Error {},
}))

const mergeRoute = await import('@/app/api/customers/merge/route')
const customersRoute = await import('@/app/api/customers/route')
const rosterRoute = await import('@/app/api/roster/route')

const secret = 'test-secret-for-issue-106'

async function staffToken() {
  return createSessionToken('staff@example.com', { role: 'admin' })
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
    countedReservationIds: JSON.stringify(['R-20260601-001']),
    hasCCard: false,
    cCardType: '',
    totalDives: 0,
    healthNotes: '',
    guideNotes: '残す側のメモ',
    ...overrides,
  }
}

function makeQuestionnaire(overrides: Partial<QuestionnaireData> = {}): Omit<QuestionnaireData, 'id'> {
  return {
    reservationId: 'R-20260701-001',
    submittedAt: '2026-07-01T09:00:00.000Z',
    customerId: 'C-0002',
    lastName: '山田',
    firstName: '太郎',
    lastNameKana: 'ヤマダ',
    firstNameKana: 'タロウ',
    birthDate: '1990-01-01',
    gender: 'male',
    address: '沖縄県那覇市1-1',
    phone: '090-1111-2222',
    email: 'taro@example.com',
    emergencyName: '山田 花子',
    emergencyRelation: '配偶者',
    emergencyPhone: '090-9999-8888',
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
    cCardType: 'AOW',
    cCardOrg: 'PADI',
    lastDiveDate: '2026-06-01',
    totalDives: 30,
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
    createdAt: '2026-06-15T00:00:00.000Z',
    updatedAt: '2026-06-15T00:00:00.000Z',
    customerId: 'C-0002',
    guestName: '山田 太郎',
    guestPhone: '090-1111-2222',
    guestEmail: 'taro@example.com',
    diveDate: '2026-07-01',
    timeSlot: 'morning',
    courseName: 'ファンダイビング',
    guestCount: 1,
    status: 'STS-03',
    channel: 'hp',
    ...overrides,
  }
}

describe('customerMerge 純粋ロジック', () => {
  it('ガイドメモは両方の内容を残して結合する', () => {
    expect(mergeGuideNotes('メモA', 'メモB', 'C-0002')).toContain('メモA')
    expect(mergeGuideNotes('メモA', 'メモB', 'C-0002')).toContain('メモB')
    expect(mergeGuideNotes('', 'メモB', 'C-0002')).toBe('メモB')
    expect(mergeGuideNotes('メモA', '', 'C-0002')).toBe('メモA')
  })

  it('重複する処理済み予約IDを1回として来店回数・最終来店日を再計算する', () => {
    const target = makeCustomer({
      id: 'C-0001',
      visitCount: 2,
      lastVisit: '2026-06-01',
      countedReservationIds: JSON.stringify(['R-1', 'R-2']),
    })
    const source = makeCustomer({
      id: 'C-0002',
      visitCount: 2,
      lastVisit: '2026-08-10',
      countedReservationIds: JSON.stringify(['R-2', 'R-3']),
      guideNotes: '統合元のメモ',
      hasCCard: true,
      cCardType: 'AOW',
    })
    const { delta, mergedReservationIds } = buildMergedCustomerUpdate(target, source, [
      { reservationId: 'R-1', diveDate: '2026-05-01' },
      { reservationId: 'R-3', diveDate: '2026-08-10' },
      { reservationId: 'R-CANCELLED', diveDate: '2026-09-01', visitCancelled: true },
    ])
    expect(mergedReservationIds.sort()).toEqual(['R-1', 'R-2', 'R-3'])
    expect(delta.visitCount).toBe(3)
    expect(delta.lastVisit).toBe('2026-08-10')
    expect(delta.guideNotes).toContain('残す側のメモ')
    expect(delta.guideNotes).toContain('統合元のメモ')
    expect(delta.hasCCard).toBe(true)
    expect(delta.cCardType).toBe('AOW')
  })

  it('受付済みの名簿がない場合は既存の加算済み履歴・最終来店日をそのまま維持する（#188）', () => {
    const target = makeCustomer({
      id: 'C-9001',
      visitCount: 1,
      lastVisit: '2026-11-15',
      countedReservationIds: JSON.stringify(['R-PAST-1']),
    })
    const source = makeCustomer({
      id: 'C-9005',
      visitCount: 0,
      lastVisit: '',
      countedReservationIds: JSON.stringify([]),
    })

    const { delta, mergedReservationIds } = buildMergedCustomerUpdate(target, source, [])
    expect(mergedReservationIds).toEqual(['R-PAST-1'])
    expect(delta.visitCount).toBe(1)
    expect(delta.lastVisit).toBe('2026-11-15')
  })
})

describe('Issue #106: 重複顧客の統合（JSON / Sheets 経路）', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'umibudou-106-'))
    vi.stubEnv('LOCAL_DATA_DIR', dir)
    vi.stubEnv('SESSION_SECRET', secret)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  it('統合後に問診・予約・履歴が移行され、統合元が一覧と照合候補から外れる', async () => {
    const target = makeCustomer({
      id: 'C-0001',
      visitCount: 1,
      lastVisit: '2026-06-01',
      countedReservationIds: JSON.stringify(['R-20260601-001']),
      guideNotes: '耳抜きゆっくり',
    })
    const source = makeCustomer({
      id: 'C-0002',
      visitCount: 1,
      lastVisit: '2026-07-01',
      countedReservationIds: JSON.stringify(['R-20260701-001']),
      guideNotes: 'レンタルサイズM',
    })
    await store.addCustomer(target)
    await store.addCustomer(source)
    await store.addReservation(makeReservation({ id: 'R-20260601-001', customerId: 'C-0001', diveDate: '2026-06-01' }))
    await store.addReservation(makeReservation({ id: 'R-20260701-001', customerId: 'C-0002', diveDate: '2026-07-01' }))
    const qSource = await store.addQuestionnaire(makeQuestionnaire({ reservationId: 'R-20260701-001', customerId: 'C-0002' }))

    // 統合前は重複により duplicateLedger になる
    const beforeMatch = matchCustomer(await store.getCustomers(), makeQuestionnaire())
    expect(beforeMatch.kind).toBe('review')
    if (beforeMatch.kind === 'review') expect(beforeMatch.reason).toBe('duplicateLedger')

    const token = await staffToken()
    const res = await mergeRoute.POST(
      new NextRequest('http://localhost/api/customers/merge', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
        body: JSON.stringify({ targetCustomerId: 'C-0001', sourceCustomerId: 'C-0002' }),
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.movedQuestionnaires).toBe(1)
    expect(body.movedReservations).toBe(1)
    expect(body.target.visitCount).toBe(2)
    expect(body.target.lastVisit).toBe('2026-07-01')
    expect(body.target.guideNotes).toContain('耳抜きゆっくり')
    expect(body.target.guideNotes).toContain('レンタルサイズM')
    expect(body.source.mergedIntoCustomerId).toBe('C-0001')
    expect(body.source.mergedBy).toBe('staff@example.com')
    expect(body.source.mergedAt).toBeTruthy()

    // 問診・予約が残す顧客へ付け替わっている
    expect((await store.getQuestionnaireById(qSource.id))?.customerId).toBe('C-0001')
    const reservations = await store.getReservations()
    expect(reservations.find((r) => r.id === 'R-20260701-001')?.customerId).toBe('C-0001')

    // ダイブ履歴に両方の予約が出る
    const history = buildDiveHistory('C-0001', reservations, await store.getQuestionnaires())
    expect(history.map((h) => h.reservationId)).toEqual(['R-20260701-001', 'R-20260601-001'])

    // 統合後は照合が1人に自動一致する
    const afterMatch = matchCustomer(await store.getCustomers(), makeQuestionnaire())
    expect(afterMatch.kind).toBe('auto')
    if (afterMatch.kind === 'auto') expect(afterMatch.customer.id).toBe('C-0001')

    // GET /api/customers の既定一覧からは除外され、includeMerged=1 では取得できる
    const listRes = await customersRoute.GET(
      new NextRequest('http://localhost/api/customers', {
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      }),
    )
    const activeList = (await listRes.json()) as Customer[]
    expect(activeList.some((c) => c.id === 'C-0001')).toBe(true)
    expect(activeList.some((c) => c.id === 'C-0002')).toBe(false)

    const allRes = await customersRoute.GET(
      new NextRequest('http://localhost/api/customers?includeMerged=1', {
        headers: { cookie: `${SESSION_COOKIE}=${token}` },
      }),
    )
    const allList = (await allRes.json()) as Customer[]
    expect(allList.some((c) => c.id === 'C-0002')).toBe(true)

    // 統合済み顧客の編集・再統合は409で拒否される
    const editRes = await customersRoute.PATCH(
      new NextRequest('http://localhost/api/customers', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
        body: JSON.stringify({ id: 'C-0002', guideNotes: '更新不可' }),
      }),
    )
    expect(editRes.status).toBe(409)

    const reMergeRes = await mergeRoute.POST(
      new NextRequest('http://localhost/api/customers/merge', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
        body: JSON.stringify({ targetCustomerId: 'C-0001', sourceCustomerId: 'C-0002' }),
      }),
    )
    expect(reMergeRes.status).toBe(409)
  })

  it('未受付の予約に紐付いた問診がある状態で統合しても加算済みにせず、その後の受付で1回加算される（#188）', async () => {
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
    const pastDate = '2026-05-01'
    const target = makeCustomer({
      id: 'C-9001',
      visitCount: 1,
      lastVisit: pastDate,
      countedReservationIds: JSON.stringify(['R-PAST-1']),
    })
    const source = makeCustomer({
      id: 'C-9005',
      visitCount: 0,
      lastVisit: '',
      countedReservationIds: JSON.stringify([]),
    })
    await store.addCustomer(target)
    await store.addCustomer(source)
    await store.addReservation(
      makeReservation({ id: 'R-TEST-A', customerId: 'C-9001', diveDate: today, status: 'STS-03' }),
    )
    const unCheckedInQ = await store.addQuestionnaire(
      makeQuestionnaire({
        reservationId: 'R-TEST-A',
        customerId: 'C-9001',
        submittedAt: `${today}T08:00:00.000Z`,
        staffReviewStatus: '確認済',
      }),
    )

    const token = await staffToken()
    const mergeRes = await mergeRoute.POST(
      new NextRequest('http://localhost/api/customers/merge', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
        body: JSON.stringify({ targetCustomerId: 'C-9001', sourceCustomerId: 'C-9005' }),
      }),
    )
    expect(mergeRes.status).toBe(200)
    const mergeBody = await mergeRes.json()
    expect(mergeBody.target.visitCount).toBe(1)
    expect(mergeBody.target.lastVisit).toBe(pastDate)
    expect(JSON.parse(mergeBody.target.countedReservationIds)).toEqual(['R-PAST-1'])

    // 統合後に当日受付（名簿追加）を行うと、来店回数が 1 回加算されて 2 になり最終来店日が当日になる
    const checkinRes = await rosterRoute.POST(
      new NextRequest('http://localhost/api/roster', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${token}` },
        body: JSON.stringify({ questionnaireId: unCheckedInQ.id, method: '手動照合' }),
      }),
    )
    expect(checkinRes.status).toBe(200)
    const checkinBody = await checkinRes.json()
    expect(checkinBody.visit).toBe('counted')

    const updatedCustomer = (await store.getCustomers()).find((c) => c.id === 'C-9001')
    expect(updatedCustomer?.visitCount).toBe(2)
    expect(updatedCustomer?.lastVisit).toBe(today)
    expect(JSON.parse(updatedCustomer?.countedReservationIds ?? '[]').sort()).toEqual(['R-PAST-1', 'R-TEST-A'])
  })
})
