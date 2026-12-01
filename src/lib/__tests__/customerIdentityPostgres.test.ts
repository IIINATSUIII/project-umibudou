/**
 * 名寄せ・本人確認の通しテスト：PostgreSQL保存方式（Issue #95）。
 * postgresStore のトランザクション経路（submitPublicQuestionnaire / resolveQuestionnaireForCustomer /
 * registerQuestionnaireAsNewCustomer）を、発行されるSQLに応答するメモリ上のフェイクで実行する。
 * 候補の絞り込みSQLは全顧客を返す（上位集合）ものとし、最終判定は共通の照合ルールに任せる。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Customer, Reservation } from '@/types'
import { otherCustomer, reservationFor, taroCustomer, taroForm } from './identityFixtures'

type Row = Record<string, unknown>

const db = vi.hoisted(() => ({
  reservations: [] as Record<string, unknown>[],
  customers: [] as Record<string, unknown>[],
  questionnaires: [] as Record<string, unknown>[],
  counts: [] as { customer_id: string; reservation_id: string }[],
}))

function snake(field: string): string {
  return field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
}

function toRow(entity: object): Row {
  return Object.fromEntries(Object.entries(entity).map(([key, value]) => [snake(key), value]))
}

function customerRow(row: Row): Row {
  const counted = db.counts.filter((count) => count.customer_id === row.id).map((count) => count.reservation_id)
  return { ...row, counted_reservation_ids: JSON.stringify(counted) }
}

function applyAssignments(row: Row, sql: string, values: unknown[]) {
  const assignments = sql.match(/ SET ([\s\S]+?) WHERE /)![1]
  for (const assignment of assignments.split(/,\s*/)) {
    const match = assignment.trim().match(/^(\w+) = \$(\d+)$/)
    if (match) row[match[1]] = values[Number(match[2]) - 1]
    const literal = assignment.trim().match(/^(\w+) = '(.+)'$/)
    if (literal) row[literal[1]] = literal[2]
  }
}

async function fakeQuery(sql: string, values: unknown[] = []): Promise<{ rows: Row[]; rowCount: number }> {
  const result = (rows: Row[]) => ({ rows, rowCount: rows.length })
  const text = sql.replace(/\s+/g, ' ').trim()

  if (text.startsWith('SELECT pg_advisory_xact_lock')) return result([])
  if (text.startsWith('SELECT * FROM questionnaires WHERE submission_id = $1')) {
    return result(db.questionnaires.filter((row) => row.submission_id === values[0]))
  }
  if (text.startsWith('SELECT * FROM questionnaires WHERE id = $1')) {
    return result(db.questionnaires.filter((row) => row.id === values[0]))
  }
  if (text.startsWith('SELECT COUNT(*) AS count FROM questionnaires')) {
    return result([{ count: db.questionnaires.filter((row) => row.reservation_id === values[0]).length }])
  }
  if (text.startsWith('SELECT id FROM questionnaires WHERE reservation_id')) {
    return result(db.questionnaires.filter((row) => row.reservation_id === values[0]).map((row) => ({ id: row.id })))
  }
  if (text === 'SELECT id FROM questionnaires') return result(db.questionnaires.map((row) => ({ id: row.id })))
  if (text === 'SELECT id FROM customers') return result(db.customers.map((row) => ({ id: row.id })))
  if (text.startsWith('SELECT * FROM reservations WHERE id = $1')) {
    return result(db.reservations.filter((row) => row.id === values[0]))
  }
  if (text.startsWith('SELECT customers.*') && text.includes('WHERE id = $1')) {
    return result(db.customers.filter((row) => row.id === values[0]).map(customerRow))
  }
  if (text.startsWith('SELECT customers.*') && text.includes('birth_date = $3')) {
    if (!text.includes('FOR UPDATE')) throw new Error('candidate customers must be row-locked')
    return result(db.customers.map(customerRow))
  }
  const insert = text.match(/^INSERT INTO (customers|questionnaires) \(([^)]+)\) VALUES/)
  if (insert) {
    const columns = insert[2].split(', ')
    const row = Object.fromEntries(columns.map((column, index) => [column, values[index]]))
    ;(insert[1] === 'customers' ? db.customers : db.questionnaires).push(row)
    return result([])
  }
  if (text.startsWith('INSERT INTO customer_reservation_counts')) {
    const [customerId, reservationId] = values as string[]
    if (db.counts.some((count) => count.customer_id === customerId && count.reservation_id === reservationId)) return result([])
    db.counts.push({ customer_id: customerId, reservation_id: reservationId })
    return result([{ reservation_id: reservationId }])
  }
  if (text.startsWith('UPDATE customers SET')) {
    const row = db.customers.find((item) => item.id === values[values.length - 1])
    if (!row) return result([])
    applyAssignments(row, text, values)
    return result([{ id: row.id }])
  }
  if (text.startsWith('UPDATE reservations SET questionnaire_id')) {
    const row = db.reservations.find((item) => item.id === values[2])!
    Object.assign(row, { questionnaire_id: values[0], questionnaire_ids: values[1], questionnaire_completed: true })
    return result([])
  }
  if (text.startsWith('UPDATE reservations SET customer_id')) {
    const row = db.reservations.find((item) => item.id === values[1] && !item.customer_id)
    if (row) row.customer_id = values[0]
    return result(row ? [row] : [])
  }
  if (text.startsWith('UPDATE questionnaires SET customer_id')) {
    const [customerId, notes, id] = values as string[]
    const row = db.questionnaires.find((item) =>
      item.id === id && item.staff_review_status === '要対応' &&
      (!item.customer_id || (!text.includes('customer_id IS NULL RETURNING') && item.customer_id === customerId)))
    if (!row) return result([])
    Object.assign(row, { customer_id: customerId, staff_review_status: '確認済', staff_review_notes: notes })
    return result([row])
  }
  throw new Error(`Unexpected query: ${text}`)
}

vi.mock('../db', () => ({
  query: (sql: string, values?: unknown[]) => fakeQuery(sql, values),
  withTransaction: async <T>(operation: (client: { query: typeof fakeQuery }) => Promise<T>) =>
    operation({ query: fakeQuery }),
}))

import {
  registerQuestionnaireAsNewCustomer,
  resolveQuestionnaireForCustomer,
  submitPublicQuestionnaire,
} from '../postgresStore'

let sequence = 0
function submitted(overrides: Record<string, unknown> = {}) {
  sequence += 1
  return submitPublicQuestionnaire({
    reservationId: 'R-1',
    reservationToken: 'input-token-with-at-least-128-bits',
    submissionId: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
    formData: { ...taroForm, ...overrides } as never,
  })
}

function seed(customers: Customer[], reservation: Reservation = reservationFor()) {
  db.customers = customers.map(({ countedReservationIds, countedQuestionnaireIds: _legacy, ...customer }) => {
    for (const reservationId of JSON.parse(countedReservationIds ?? '[]') as string[]) {
      db.counts.push({ customer_id: customer.id, reservation_id: reservationId })
    }
    return toRow(customer)
  })
  db.reservations = [toRow(reservation)]
}

const customer = (id: string) => db.customers.find((row) => row.id === id)!

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-06T00:00:00Z'))
  db.reservations = []
  db.customers = []
  db.questionnaires = []
  db.counts = []
  return () => vi.useRealTimers()
})

describe('PostgreSQL保存方式：公開問診の名寄せ', () => {
  it('未一致：同じトランザクションで新規顧客を作り、代表者として予約に紐付ける', async () => {
    seed([otherCustomer()])
    const { questionnaire, requiresStaffReview } = await submitted()

    expect(requiresStaffReview).toBe(false)
    expect(db.customers).toHaveLength(2)
    expect(customer(questionnaire.customerId!)).toMatchObject({ last_name: '山田', visit_count: 1, health_notes: '心臓疾患' })
    expect(db.reservations[0].customer_id).toBe(questionnaire.customerId)
  })

  it('3点一致：既存顧客へ自動紐付けし、連絡先・ガイドメモは上書きしない', async () => {
    seed([taroCustomer(), otherCustomer()])
    const { questionnaire, requiresStaffReview } = await submitted({ email: 'taro@EXAMPLE.com' })

    expect(requiresStaffReview).toBe(false)
    expect(questionnaire.customerId).toBe('C-0001')
    expect(db.customers).toHaveLength(2)
    expect(customer('C-0001')).toMatchObject({
      phone: '09012345678', email: 'Taro@Example.com', guide_notes: '耳抜きが苦手。ゆっくり潜降。',
      visit_count: 4, health_notes: '心臓疾患', c_card_type: 'OW',
    })
    expect(db.counts.filter((count) => count.customer_id === 'C-0001').map((count) => count.reservation_id)).toEqual(['R-OLD', 'R-1'])
  })

  it('3点一致で住所が変わっていた：紐付けたうえで要対応、本人確認後に台帳へ反映（来店は二重加算しない）', async () => {
    seed([taroCustomer()])
    const { questionnaire, requiresStaffReview } = await submitted({ address: '沖縄県恩納村' })

    expect(requiresStaffReview).toBe(true)
    expect(questionnaire).toMatchObject({ customerId: 'C-0001', staffReviewStatus: '要対応' })
    expect(customer('C-0001')).toMatchObject({ address: '沖縄県那覇市1-2-3', visit_count: 4 })

    const resolved = await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0001')
    expect(resolved.status).toBe('resolved')
    expect(customer('C-0001')).toMatchObject({ address: '沖縄県恩納村', visit_count: 4 })
  })

  it('曖昧な一致（共有連絡先）：顧客ID空欄の要対応、スタッフが新規顧客として登録できる', async () => {
    seed([taroCustomer()])
    const { questionnaire, requiresStaffReview } = await submitted({
      firstName: '花子', firstNameKana: 'ハナコ', birthDate: '2015-04-04',
    })

    expect(requiresStaffReview).toBe(true)
    expect(questionnaire.customerId).toBeUndefined()
    expect(questionnaire.staffReviewNotes).toContain('家族の共有連絡先の可能性')
    expect(db.customers).toHaveLength(1)
    expect(customer('C-0001').visit_count).toBe(3)

    const registered = await registerQuestionnaireAsNewCustomer(questionnaire.id)
    expect(registered.status).toBe('resolved')
    expect(db.customers).toHaveLength(2)
    const hanako = db.customers.find((row) => row.first_name === '花子')!
    expect(hanako).toMatchObject({ email: 'taro@example.com', visit_count: 1 })
    expect(db.questionnaires[0]).toMatchObject({ customer_id: hanako.id, staff_review_status: '確認済' })
    expect(db.reservations[0].customer_id).toBeUndefined()

    expect((await registerQuestionnaireAsNewCustomer(questionnaire.id)).status).toBe('not_pending')
    expect(db.customers).toHaveLength(2)
  })

  it('複数候補（台帳の重複）：自動では選ばず、選んだ顧客へだけ反映する', async () => {
    seed([taroCustomer(), taroCustomer({ id: 'C-0009', visitCount: 1, countedReservationIds: '[]' })])
    const { questionnaire } = await submitted()

    expect(questionnaire.customerId).toBeUndefined()
    expect(questionnaire.staffReviewNotes).toContain('C-0001')
    expect(questionnaire.staffReviewNotes).toContain('C-0009')

    expect((await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0009')).status).toBe('resolved')
    expect([customer('C-0001').visit_count, customer('C-0009').visit_count]).toEqual([3, 2])
    expect(db.reservations[0].customer_id).toBe('C-0009')
    expect((await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0001')).status).toBe('customer_conflict')
  })
})
