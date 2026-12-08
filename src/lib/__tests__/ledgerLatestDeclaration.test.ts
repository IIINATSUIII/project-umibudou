/**
 * 顧客台帳の「最新の申告」：JSON保存方式の通しテスト（Issue #119 / #120）。
 * 実際の localStore（LOCAL_DATA_DIR の一時フォルダ）に保存して確認する。
 * Sheets 保存方式も同じ API 経路（store インターフェース経由）を通る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import type { Customer, QuestionnaireData, Reservation } from '@/types'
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
import * as local from '@/lib/localStore'

let directory: string
let sequence = 0

async function seed(customers: Customer[], reservations: Reservation[] = [reservationFor()]) {
  await fs.writeFile(path.join(directory, 'customers.json'), JSON.stringify(customers))
  await fs.writeFile(path.join(directory, 'reservations.json'), JSON.stringify(reservations))
  await fs.writeFile(path.join(directory, 'questionnaires.json'), '[]')
}

function submission(overrides: Record<string, unknown> = {}) {
  sequence += 1
  return submit(new NextRequest('http://localhost/api/public/questionnaires', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...taroForm,
      ...overrides,
      accessToken: 'input-token-with-at-least-128-bits',
      submissionId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    }),
  }))
}

function staffResolve(body: Record<string, unknown>) {
  return resolve(new NextRequest('http://localhost/api/questionnaires', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', cookie: 'odp_session=staff-session' },
    body: JSON.stringify(body),
  }))
}

async function latestQuestionnaire(): Promise<QuestionnaireData> {
  const all = await local.getQuestionnaires()
  return all[all.length - 1]
}

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odp-declaration-'))
  vi.stubEnv('LOCAL_DATA_DIR', directory)
  vi.stubEnv('SESSION_SECRET', 'test-only-secret')
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await fs.rm(directory, { recursive: true, force: true })
})

describe('JSON保存方式：同じ日の問診を逆順に処理しても最新の申告を保つ（Issue #119）', () => {
  it('同じ日の朝の問診を、昼の問診の反映後に本人確認しても、昼の健康・経験情報を巻き戻さない', async () => {
    await seed([taroCustomer()])

    // 9:00 メールを変えて送信（氏名＋生年月日だけ一致）→ 本人確認待ち。心臓疾患あり・12本。
    vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
    expect((await submission({ email: 'taro.new@example.com' })).status).toBe(200)
    const morning = await latestQuestionnaire()
    expect(morning).toMatchObject({ staffReviewStatus: '要対応' })
    expect(morning.customerId).toBeFalsy()

    // 13:00 同じ日に台帳どおりの連絡先で送信 → 自動紐付けで申告を反映。持病なし・20本。
    vi.setSystemTime(new Date('2026-10-06T04:00:00Z'))
    expect((await submission({ heartDisease: false, totalDives: 20, cCardType: 'AOW' })).status).toBe(200)
    expect(await latestQuestionnaire()).toMatchObject({ customerId: 'C-0001' })
    expect((await local.getCustomers())[0]).toMatchObject({ healthNotes: '特記なし', totalDives: 20, cCardType: 'AOW' })

    // 15:00 朝の問診をスタッフが本人確認して反映する。
    vi.setSystemTime(new Date('2026-10-06T06:00:00Z'))
    expect((await staffResolve({ questionnaireId: morning.id, customerId: 'C-0001' })).status).toBe(200)

    const [taro] = await local.getCustomers()
    // 本人確認なので連絡先は朝の問診で更新するが、申告は同じ日でも後に送信された昼の内容のまま。
    expect(taro).toMatchObject({ email: 'taro.new@example.com', healthNotes: '特記なし', totalDives: 20, cCardType: 'AOW' })
  })

  it('同じ日の後の時刻に送信された問診を本人確認したときは、その申告を反映する', async () => {
    await seed([taroCustomer()])

    vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
    expect((await submission()).status).toBe(200)
    expect((await local.getCustomers())[0]).toMatchObject({ healthNotes: '心臓疾患', totalDives: 12 })

    vi.setSystemTime(new Date('2026-10-06T04:00:00Z'))
    expect((await submission({ email: 'taro.new@example.com', heartDisease: false, totalDives: 20 })).status).toBe(200)
    const afternoon = await latestQuestionnaire()
    expect(afternoon.customerId).toBeFalsy()

    vi.setSystemTime(new Date('2026-10-06T06:00:00Z'))
    expect((await staffResolve({ questionnaireId: afternoon.id, customerId: 'C-0001' })).status).toBe(200)
    expect((await local.getCustomers())[0]).toMatchObject({ healthNotes: '特記なし', totalDives: 20 })
  })
})

describe('JSON保存方式：同じ予約への新しい問診も台帳に反映する（Issue #120）', () => {
  it('予約の来店を加算済みでも、別の送信IDの新しい問診で最新の健康・経験情報を反映し、来店回数は増やさない', async () => {
    // R-1 の来店は加算済み（受付済み）。
    await seed([taroCustomer({ countedReservationIds: '["R-OLD","R-1"]', visitCount: 3, lastVisit: '2026-10-06' })])
    vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))

    expect((await submission({ heartDisease: false, medication: true, medicationName: '降圧剤', totalDives: 30 })).status).toBe(200)

    expect(await latestQuestionnaire()).toMatchObject({ customerId: 'C-0001', reservationId: 'R-1' })
    const [taro] = await local.getCustomers()
    expect(taro).toMatchObject({ healthNotes: '服薬：降圧剤', totalDives: 30, visitCount: 3, lastVisit: '2026-10-06' })
    expect(JSON.parse(taro.countedReservationIds ?? '[]')).toEqual(['R-OLD', 'R-1'])
  })
})
