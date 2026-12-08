/**
 * 新規顧客の登録が途中で失敗しても、別の人に紐付けない（Issue #115）。
 * 実際の localStore（一時フォルダ）に保存し、台帳への追加を1回失敗させてから、別の登録を挟んで再試行する。
 * Sheets 保存方式も同じ API 経路を通る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { otherCustomer, reservationFor, taroCustomer, taroForm } from './identityFixtures'

vi.mock('@/lib/dataStore', async () => {
  const local = await import('@/lib/localStore')
  const errors = await import('@/lib/dataStoreErrors')
  // 台帳への追加を失敗させられるように、差し替え可能なオブジェクトにする
  return { store: { ...local }, USE_POSTGRES: false, DataStoreError: errors.DataStoreError }
})
vi.mock('@/lib/session', () => ({
  SESSION_COOKIE: 'odp_session',
  verifySessionToken: async (token: string) => token === 'staff-session' ? { email: 'staff@example.com' } : null,
}))

import { POST as submit } from '@/app/api/public/questionnaires/route'
import { PATCH as resolve } from '@/app/api/questionnaires/route'
import { POST as reassign } from '@/app/api/questionnaires/reassign/route'
import { store } from '@/lib/dataStore'
import * as local from '@/lib/localStore'

/** 太郎さんと連絡先が同じ家族（自動では紐付けず、本人確認になる） */
const family = { firstName: '花子', firstNameKana: 'ハナコ', birthDate: '2015-04-04' }
const hanako = { ...family, email: 'hanako@example.com', phone: '070-1111-1111' }
const ichiro = {
  lastName: '佐藤', firstName: '一郎', lastNameKana: 'サトウ', firstNameKana: 'イチロウ',
  birthDate: '1980-08-08', email: 'ichiro@example.com', phone: '070-2222-2222',
}
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

let directory: string

async function seed(customers: unknown[]) {
  await fs.writeFile(path.join(directory, 'customers.json'), JSON.stringify(customers))
  await fs.writeFile(path.join(directory, 'reservations.json'), JSON.stringify([reservationFor({ guestCount: 5 })]))
  await fs.writeFile(path.join(directory, 'questionnaires.json'), '[]')
}

const post = (url: string, method: string, body: Record<string, unknown>) =>
  new NextRequest(`http://localhost${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', cookie: 'odp_session=staff-session' },
    body: JSON.stringify(body),
  })

const submission = (overrides: Record<string, unknown>, id: number) =>
  submit(post('/api/public/questionnaires', 'POST', {
    ...taroForm, ...overrides, accessToken: 'input-token-with-at-least-128-bits', submissionId: uuid(id),
  }))
const staffResolve = (body: Record<string, unknown>) => resolve(post('/api/questionnaires', 'PATCH', body))
const failAddCustomerOnce = () =>
  vi.spyOn(store, 'addCustomer').mockRejectedValueOnce(new Error('injected failure'))

const questionnaireOf = async (firstName: string) =>
  (await local.getQuestionnaires()).find((item) => item.firstName === firstName)!
const customerById = async (id: string | undefined) =>
  (await local.getCustomers()).find((item) => item.id === id)

beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odp-pending-id-'))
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

describe('途中で失敗したあとに、別の新規登録が挟まる', () => {
  it('公開問診：保留中の番号は使い回さず、再送した人は自分の顧客に紐付く', async () => {
    await seed([])
    failAddCustomerOnce()
    expect((await submission(hanako, 1)).status).toBe(500)
    expect((await submission(ichiro, 2)).status).toBe(200)
    expect((await submission(hanako, 1)).status).toBe(200)

    const a = await questionnaireOf('花子')
    const b = await questionnaireOf('一郎')
    expect(a.customerId).not.toBe(b.customerId)
    expect(await customerById(a.customerId)).toMatchObject({ firstName: '花子' })
    expect(await customerById(b.customerId)).toMatchObject({ firstName: '一郎' })
  })

  it('本人確認の「新規顧客として登録」：もう一度押すと、自分の顧客ができる', async () => {
    await seed([taroCustomer()])
    await submission(family, 1)
    const id = (await questionnaireOf('花子')).id
    failAddCustomerOnce()
    expect((await staffResolve({ questionnaireId: id, createCustomer: true })).status).toBe(500)
    expect((await submission(ichiro, 2)).status).toBe(200)
    expect((await staffResolve({ questionnaireId: id, createCustomer: true })).status).toBe(200)

    const a = await questionnaireOf('花子')
    const b = await questionnaireOf('一郎')
    expect(a.customerId).not.toBe(b.customerId)
    expect(await customerById(a.customerId)).toMatchObject({ firstName: '花子' })
  })

  it('付け替えで新規顧客を作るときも、保留中の番号は使わない', async () => {
    await seed([taroCustomer()])
    await submission({}, 1)
    failAddCustomerOnce()
    expect((await submission(ichiro, 2)).status).toBe(500)
    const pending = (await questionnaireOf('一郎')).customerId

    const taro = await questionnaireOf('太郎')
    const response = await reassign(post('/api/questionnaires/reassign', 'POST', { questionnaireId: taro.id, createCustomer: true }))
    expect(response.status).toBe(200)
    expect((await response.json()).newCustomerId).not.toBe(pending)
  })
})

describe('保留中の番号が、すでに別の人の行になっている', () => {
  const stranger = (id: string) => otherCustomer({ id, healthNotes: '元の記録' })

  it('公開問診の再送：別の人の台帳は変えず、本人確認へ回す', async () => {
    await seed([])
    failAddCustomerOnce()
    await submission(hanako, 1)
    const reserved = (await questionnaireOf('花子')).customerId!
    await local.addCustomer(stranger(reserved))

    expect((await submission(hanako, 1)).status).toBe(200)

    expect(await customerById(reserved)).toMatchObject({ firstName: '次郎', healthNotes: '元の記録' })
    const a = await questionnaireOf('花子')
    expect(a.customerId).toBeFalsy()
    expect(a.staffReviewStatus).toBe('要対応')
  })

  async function pendingAt(row: unknown) {
    await seed([taroCustomer(), row])
    await submission(family, 1)
    const id = (await questionnaireOf('花子')).id
    await local.updateQuestionnaire(id, {
      customerId: 'C-0050',
      staffReviewNotes: '新規顧客として登録中（C-0050）。完了していない場合はもう一度「新規顧客として登録」を押してください。',
    })
    return id
  }

  it('「新規顧客として登録」：番号を取り直して、別の人の行には触れない', async () => {
    const id = await pendingAt(stranger('C-0050'))
    expect((await staffResolve({ questionnaireId: id, createCustomer: true })).status).toBe(200)

    const a = await questionnaireOf('花子')
    expect(a.customerId).toBe('C-0051')
    expect(await customerById('C-0051')).toMatchObject({ firstName: '花子' })
    expect(await customerById('C-0050')).toMatchObject({ firstName: '次郎', healthNotes: '元の記録' })
  })

  it('既存顧客への反映にも切り替えられる', async () => {
    const id = await pendingAt(stranger('C-0050'))
    expect((await staffResolve({ questionnaireId: id, customerId: 'C-0001' })).status).toBe(200)
    expect((await questionnaireOf('花子')).customerId).toBe('C-0001')
  })
})
