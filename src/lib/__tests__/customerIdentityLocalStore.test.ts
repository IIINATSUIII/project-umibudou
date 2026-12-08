/**
 * 名寄せ・本人確認の通しテスト：JSON保存方式（Issue #95）。
 * 実際の localStore（LOCAL_DATA_DIR の一時フォルダ）に保存し、公開問診→本人確認→台帳反映までを確認する。
 * Sheets 保存方式も同じ API 経路（store インターフェース経由）を通る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import type { Customer, QuestionnaireData, Reservation } from '@/types'
import { otherCustomer, reservationFor, taroCustomer, taroForm } from './identityFixtures'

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

function submission(overrides: Record<string, unknown> = {}, submissionId?: string) {
  sequence += 1
  const id = submissionId ?? `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`
  return submit(new NextRequest('http://localhost/api/public/questionnaires', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...taroForm, ...overrides, accessToken: 'input-token-with-at-least-128-bits', submissionId: id }),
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
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odp-identity-'))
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

describe('JSON保存方式：公開問診の名寄せ', () => {
  it('未一致：新規顧客を登録し、代表者として予約に紐付ける', async () => {
    await seed([otherCustomer()])
    expect((await submission()).status).toBe(200)

    const questionnaire = await latestQuestionnaire()
    const customers = await local.getCustomers()
    expect(customers).toHaveLength(2)
    const created = customers.find((customer) => customer.id === questionnaire.customerId)!
    // 来店回数は受付（名簿追加）で加算する（Issue #96）
    expect(created).toMatchObject({ lastName: '山田', email: 'taro@example.com', visitCount: 0, lastVisit: '', healthNotes: '心臓疾患' })
    expect(questionnaire.staffReviewStatus).toBe('未確認')
    expect((await local.getReservations())[0].customerId).toBe(created.id)
  })

  it('3点一致：既存顧客へ自動紐付けし、台帳の表記・ガイドメモを保ったまま申告を更新する（来店は受付時に加算）', async () => {
    await seed([taroCustomer(), otherCustomer()])
    expect((await submission({ email: 'ＴＡＲＯ@example.com' })).status).toBe(200)
    // 同じ送信IDの再送でも台帳は変わらない
    const questionnaire = await latestQuestionnaire()
    expect((await submission({}, questionnaire.submissionId)).status).toBe(200)

    const [taro] = await local.getCustomers()
    expect(questionnaire).toMatchObject({ customerId: 'C-0001', staffReviewStatus: '未確認' })
    expect(taro).toMatchObject({
      phone: '09012345678', email: 'Taro@Example.com', guideNotes: '耳抜きが苦手。ゆっくり潜降。',
      healthNotes: '心臓疾患', cCardType: 'OW', totalDives: 12, visitCount: 3, lastVisit: '2026-05-01',
    })
    expect(await local.getCustomers()).toHaveLength(2)
  })

  it('3点一致で連絡先が変わっていた：紐付けたうえで要対応にし、本人確認後にだけ台帳を更新する', async () => {
    await seed([taroCustomer()])
    await submission({ phone: '070-0000-1111', address: '沖縄県恩納村' })

    const questionnaire = await latestQuestionnaire()
    expect(questionnaire.customerId).toBe('C-0001')
    expect(questionnaire.staffReviewStatus).toBe('要対応')
    expect(questionnaire.staffReviewNotes).toContain('電話番号・住所が台帳と異なります')
    expect((await local.getCustomers())[0]).toMatchObject({ phone: '09012345678', visitCount: 3 })

    expect((await staffResolve({ questionnaireId: questionnaire.id, customerId: 'C-0001' })).status).toBe(200)
    expect((await local.getCustomers())[0]).toMatchObject({
      phone: '070-0000-1111', address: '沖縄県恩納村', visitCount: 3, guideNotes: '耳抜きが苦手。ゆっくり潜降。',
    })
    expect((await latestQuestionnaire()).staffReviewStatus).toBe('確認済')
  })

  it('曖昧な一致（家族の共有メール）：顧客ID空欄の要対応にし、スタッフが新規顧客として登録できる', async () => {
    await seed([taroCustomer()], [reservationFor()])
    await submission({ firstName: '花子', firstNameKana: 'ハナコ', birthDate: '2015-04-04', gender: 'female' })

    const pending = await latestQuestionnaire()
    expect(pending.customerId).toBeFalsy()
    expect(pending.staffReviewStatus).toBe('要対応')
    expect(pending.staffReviewNotes).toContain('家族の共有連絡先の可能性')
    expect(pending.staffReviewNotes).toContain('C-0001')
    expect(await local.getCustomers()).toEqual([expect.objectContaining({ id: 'C-0001', visitCount: 3 })])

    const response = await staffResolve({ questionnaireId: pending.id, createCustomer: true })
    expect(response.status).toBe(200)
    const customers = await local.getCustomers()
    expect(customers).toHaveLength(2)
    const hanako = customers.find((customer) => customer.firstName === '花子')!
    expect(hanako).toMatchObject({ email: 'taro@example.com', visitCount: 0, birthDate: '2015-04-04' })
    expect(await latestQuestionnaire()).toMatchObject({ customerId: hanako.id, staffReviewStatus: '確認済' })
    // 花子さんは予約の代表者ではないので、予約の顧客IDにはしない
    expect((await local.getReservations())[0].customerId).toBeFalsy()

    // 再操作しても顧客を二重登録しない（登録済みとして同じ結果を返す）
    expect((await staffResolve({ questionnaireId: pending.id, createCustomer: true })).status).toBe(200)
    expect(await local.getCustomers()).toHaveLength(2)
  })

  it('複数候補（台帳の重複）：自動では選ばず、候補をすべてメモに残す', async () => {
    await seed([taroCustomer(), taroCustomer({ id: 'C-0009', visitCount: 1 })])
    await submission()

    const questionnaire = await latestQuestionnaire()
    expect(questionnaire.customerId).toBeFalsy()
    expect(questionnaire.staffReviewNotes).toContain('台帳に複数あります')
    expect(questionnaire.staffReviewNotes).toContain('C-0001')
    expect(questionnaire.staffReviewNotes).toContain('C-0009')
    expect((await local.getCustomers()).map((customer) => customer.visitCount)).toEqual([3, 1])

    expect((await staffResolve({ questionnaireId: questionnaire.id, customerId: 'C-0009' })).status).toBe(200)
    // 本人確認では来店回数を加算しない（受付時に加算。Issue #96）
    expect((await local.getCustomers()).map((customer) => customer.visitCount)).toEqual([3, 1])
    expect((await local.getReservations())[0].customerId).toBe('C-0009')
  })

  it('メール変更（氏名＋生年月日のみ一致）：本人確認後に新しいメールを台帳へ反映する', async () => {
    await seed([taroCustomer()], [reservationFor({ guestEmail: 'taro.new@example.com' })])
    await submission({ email: 'taro.new@example.com' })

    const questionnaire = await latestQuestionnaire()
    expect(questionnaire.customerId).toBeFalsy()
    expect(questionnaire.staffReviewNotes).toContain('メールアドレスが異なります')

    await staffResolve({ questionnaireId: questionnaire.id, customerId: 'C-0001' })
    expect((await local.getCustomers())[0]).toMatchObject({ email: 'taro.new@example.com', visitCount: 3 })
  })

  it('受付（名簿追加）が先なら、新規顧客として登録した時点で来店を1回だけ加算する（Issue #96）', async () => {
    await seed([taroCustomer()], [reservationFor()])
    await submission({ firstName: '花子', firstNameKana: 'ハナコ', birthDate: '2015-04-04', gender: 'female' })
    const pending = await latestQuestionnaire()
    await fs.writeFile(path.join(directory, 'roster.json'), JSON.stringify([
      { id: 'L-1', questionnaireId: pending.id, reservationId: pending.reservationId, customerId: '' },
    ]))

    expect((await staffResolve({ questionnaireId: pending.id, createCustomer: true })).status).toBe(200)
    expect((await staffResolve({ questionnaireId: pending.id, createCustomer: true })).status).toBe(200)

    const hanako = (await local.getCustomers()).find((customer) => customer.firstName === '花子')!
    const diveDate = (await local.getReservations())[0].diveDate
    expect(hanako).toMatchObject({ visitCount: 1, lastVisit: diveDate })
  })

  it('健康確認の状態には本人確認の「要対応」を流用しない', async () => {
    await seed([taroCustomer()])
    await submission({ phone: '070-0000-1111' })
    const questionnaire = await latestQuestionnaire()
    expect(questionnaire.staffReviewStatus).toBe('要対応')
    expect(questionnaire.staffCheckStatus).toBe('未確認')
    expect(questionnaire.staffCheckNote).toBe('')
  })
})

describe('JSON保存方式：新規顧客登録が途中で止まった問診の復帰', () => {
  async function seedPending(customers: Customer[]) {
    await seed(customers)
    await submission({ firstName: '花子', firstNameKana: 'ハナコ', birthDate: '2015-04-04' })
    const pending = await latestQuestionnaire()
    // 仮の顧客IDを問診へ記録した直後に台帳への追加が失敗した状態
    await local.updateQuestionnaire(pending.id, {
      customerId: 'C-0050',
      staffReviewNotes: '新規顧客として登録中（C-0050）。完了していない場合はもう一度「新規顧客として登録」を押してください。',
    })
    return pending.id
  }

  it('もう一度「新規顧客として登録」を押すと、記録済みの仮IDで登録を完了する', async () => {
    const id = await seedPending([taroCustomer()])
    expect((await staffResolve({ questionnaireId: id, createCustomer: true })).status).toBe(200)
    expect((await local.getCustomers()).map((customer) => customer.id)).toEqual(['C-0001', 'C-0050'])
    expect(await latestQuestionnaire()).toMatchObject({ customerId: 'C-0050', staffReviewStatus: '確認済' })
  })

  it('台帳に顧客ができていなければ、既存顧客への反映に切り替えられる', async () => {
    const id = await seedPending([taroCustomer()])
    expect((await staffResolve({ questionnaireId: id, customerId: 'C-0001' })).status).toBe(200)
    expect(await local.getCustomers()).toHaveLength(1)
    expect(await latestQuestionnaire()).toMatchObject({ customerId: 'C-0001', staffReviewStatus: '確認済' })
  })

  it('仮IDの顧客がこの問診の人として台帳にできていれば、別顧客への付け替えは拒否する', async () => {
    const created = otherCustomer({
      id: 'C-0050', lastName: '山田', firstName: '花子', lastNameKana: 'ヤマダ', firstNameKana: 'ハナコ', birthDate: '2015-04-04',
    })
    const id = await seedPending([taroCustomer(), created])
    const response = await staffResolve({ questionnaireId: id, customerId: 'C-0001' })
    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain('顧客 C-0050 に紐付け済み')
  })
})
