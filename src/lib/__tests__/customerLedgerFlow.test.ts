/**
 * 問診の送信 → 受付（名簿追加）→ 本人確認 の順序が入れ替わっても、台帳と名簿が正しいこと（Issue #116・#119・#120）。
 * 実際の API と localStore（一時フォルダ）を通す。Sheets 保存方式も同じ API 経路を通る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { reservationFor, taroCustomer, taroForm } from './identityFixtures'

vi.mock('@/lib/dataStore', async () => {
  const local = await import('@/lib/localStore')
  const errors = await import('@/lib/dataStoreErrors')
  return { store: local, USE_POSTGRES: false, DataStoreError: errors.DataStoreError }
})
vi.mock('@/lib/session', () => ({
  SESSION_COOKIE: 'odp_session',
  verifySessionToken: async (token: string) => token === 'staff-session' ? { email: 'staff@example.com' } : null,
}))

import { POST as submit } from '@/app/api/public/questionnaires/route'
import { PATCH as resolve } from '@/app/api/questionnaires/route'
import { POST as checkIn } from '@/app/api/roster/route'
import * as local from '@/lib/localStore'

const family = { firstName: '花子', firstNameKana: 'ハナコ', birthDate: '2015-04-04' }
const duplicatedLedger = () => [taroCustomer(), taroCustomer({ id: 'C-0009', countedReservationIds: '[]' })]
let directory: string
let sequence = 0

async function seed(customers: unknown[]) {
  await fs.writeFile(path.join(directory, 'customers.json'), JSON.stringify(customers))
  await fs.writeFile(path.join(directory, 'reservations.json'), JSON.stringify([reservationFor({ guestCount: 5 })]))
  await fs.writeFile(path.join(directory, 'questionnaires.json'), '[]')
}

const request = (url: string, method: string, body: Record<string, unknown>) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', cookie: 'odp_session=staff-session' },
    body: JSON.stringify(body),
  })

/** 時刻を進めて問診を送り、保存された問診票を返す */
async function submitAt(time: string, overrides: Record<string, unknown> = {}) {
  vi.setSystemTime(new Date(time))
  sequence += 1
  const response = await submit(request('/api/public/questionnaires', 'POST', {
    ...taroForm, ...overrides,
    accessToken: 'input-token-with-at-least-128-bits',
    submissionId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
  }))
  expect(response.status).toBe(200)
  const all = await local.getQuestionnaires()
  return all[all.length - 1]
}
const receive = async (questionnaireId: string) => {
  const response = await checkIn(request('/api/roster', 'POST', { questionnaireId, method: '手動照合' }))
  expect(response.status).toBe(200)
}
const staffResolve = async (body: Record<string, unknown>) =>
  expect((await resolve(request('/api/questionnaires', 'PATCH', body))).status).toBe(200)
const customer = async (id: string) => (await local.getCustomers()).find((item) => item.id === id)!
const rosterCustomer = async (questionnaireId: string) =>
  (await local.getRoster()).find((entry) => entry.questionnaireId === questionnaireId)!.customerId

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odp-ledger-flow-'))
  vi.stubEnv('LOCAL_DATA_DIR', directory)
  vi.stubEnv('SESSION_SECRET', 'test-only-secret')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await fs.rm(directory, { recursive: true, force: true })
})

describe('Issue #116：受付名簿の顧客IDは、本人確認で決まったものだけ', () => {
  it.each([
    ['既存顧客へ反映', { customerId: 'C-0001' }],
    ['新規顧客として登録', { createCustomer: true }],
  ])('本人確認の前に受付すると空欄で、そのあと「%s」すると名簿にも入る', async (_, decision) => {
    // 太郎さんと電話番号・メールが同じ家族（誰かは、まだ決まらない）
    await seed([taroCustomer()])
    const pending = await submitAt('2026-10-06T00:00:00Z', family)
    await receive(pending.id)
    expect(await rosterCustomer(pending.id)).toBeFalsy()

    await staffResolve({ questionnaireId: pending.id, ...decision })

    const decided = (await local.getQuestionnaires())[0].customerId
    expect(decided).toBeTruthy()
    expect(await rosterCustomer(pending.id)).toBe(decided)
  })
})

describe('Issue #119：同じ日の古い問診を後から本人確認しても、新しい申告を巻き戻さない', () => {
  it('新しい問診を先に反映し、古い問診を後から反映する', async () => {
    await seed(duplicatedLedger())
    const older = await submitAt('2026-10-06T00:00:00Z', { totalDives: 3, heartDisease: true })
    const newer = await submitAt('2026-10-06T01:00:00Z', { totalDives: 50, heartDisease: false, diabetes: true })

    await staffResolve({ questionnaireId: newer.id, customerId: 'C-0001' })
    const latest = await customer('C-0001')
    await staffResolve({ questionnaireId: older.id, customerId: 'C-0001' })

    expect(await customer('C-0001')).toMatchObject({ totalDives: 50, healthNotes: latest.healthNotes })
    expect(latest.healthNotes).toContain('糖尿')
  })
})

describe('Issue #120：受付済みの予約へ新しい問診が届いたら、申告は反映し、来店は1回のまま', () => {
  it('別の送信IDの問診で台帳が更新され、受付し直しても来店回数は増えない', async () => {
    await seed([taroCustomer({ countedReservationIds: '[]' })])
    const first = await submitAt('2026-10-06T00:00:00Z', { totalDives: 10 })
    await receive(first.id)
    const visits = (await customer('C-0001')).visitCount

    const second = await submitAt('2026-10-06T01:00:00Z', { totalDives: 11 })
    expect(await customer('C-0001')).toMatchObject({ totalDives: 11, visitCount: visits })

    await receive(second.id)
    expect((await customer('C-0001')).visitCount).toBe(visits)
  })
})
