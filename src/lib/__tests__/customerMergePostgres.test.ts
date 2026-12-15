/**
 * PostgreSQL 保存方式での顧客統合（#106）テスト。
 * postgresStore のトランザクション経路をメモリ上のフェイクDBで検証する。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Customer, QuestionnaireData, QuestionnaireFormData, Reservation } from '@/types'
import { buildDiveHistory } from '../diveHistory'
import { reservationFor, taroCustomer, taroForm } from './identityFixtures'

type Row = Record<string, unknown>

const db = vi.hoisted(() => ({
  reservations: [] as Row[],
  customers: [] as Row[],
  questionnaires: [] as Row[],
  rosterEntries: [] as Row[],
  counts: [] as { customer_id: string; reservation_id: string; counted_at?: string }[],
  transaction: vi.fn(),
}))

function snake(field: string): string {
  return field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`).replace(/([a-z])(\d)/g, '$1_$2')
}

function toRow(entity: object): Row {
  return Object.fromEntries(Object.entries(entity).map(([key, value]) => [snake(key), value]))
}

function customerRow(row: Row): Row {
  const counted = db.counts.filter((c) => c.customer_id === row.id).map((c) => c.reservation_id)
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
    return result(db.questionnaires.filter((r) => r.submission_id === values[0]))
  }
  if (text.startsWith('SELECT * FROM questionnaires WHERE id = $1')) {
    return result(db.questionnaires.filter((r) => r.id === values[0]))
  }
  if (text.startsWith('SELECT * FROM questionnaires WHERE customer_id = $1')) {
    return result(db.questionnaires.filter((r) => r.customer_id === values[0]))
  }
  if (text.startsWith('SELECT reservation_id, dive_date, visit_cancelled FROM roster_entries WHERE customer_id = $1')) {
    return result(db.rosterEntries.filter((r) => r.customer_id === values[0]))
  }
  if (text.startsWith('SELECT COUNT(*) AS count FROM questionnaires')) {
    return result([{ count: db.questionnaires.filter((r) => r.reservation_id === values[0]).length }])
  }
  if (text.startsWith('SELECT id FROM questionnaires WHERE reservation_id')) {
    return result(db.questionnaires.filter((r) => r.reservation_id === values[0]).map((r) => ({ id: r.id })))
  }
  if (text === 'SELECT id FROM questionnaires UNION ALL SELECT id FROM legacy_questionnaire_exclusions') return result(db.questionnaires.map((r) => ({ id: r.id })))
  if (text === 'SELECT id FROM customers') return result(db.customers.map((r) => ({ id: r.id })))
  if (text.startsWith('SELECT * FROM reservations WHERE id = $1')) {
    return result(db.reservations.filter((r) => r.id === values[0]))
  }
  if (text.startsWith('SELECT * FROM reservations ORDER BY')) {
    return result(db.reservations)
  }
  if (text.startsWith('SELECT * FROM questionnaires ORDER BY')) {
    return result(db.questionnaires)
  }
  if (text.startsWith('SELECT customers.*') && text.includes('WHERE id = $1')) {
    return result(db.customers.filter((r) => r.id === values[0]).map(customerRow))
  }
  if (text.startsWith('SELECT customers.*') && text.includes('merged_into_customer_id IS NULL')) {
    const [email, phone, birthDate] = values as string[]
    const digits = (value: unknown) => String(value ?? '').normalize('NFKC').replace(/[^0-9]/g, '')
    const loose = (value: unknown) => {
      const m = String(value ?? '').trim().normalize('NFKC').match(/^([0-9]{4})[^0-9]+0?([0-9]{1,2})[^0-9]+0?([0-9]{1,2})/)
      return m ? `${m[1]}-${m[2]}-${m[3]}` : String(value ?? '')
    }
    return result(
      db.customers
        .filter((row) => !row.merged_into_customer_id)
        .filter(
          (row) =>
            (email !== '' && String(row.email ?? '').trim().toLowerCase() === email) ||
            (phone !== '' && digits(row.phone).slice(-9) === phone.slice(-9)) ||
            (birthDate !== '' && loose(row.birth_date) === birthDate),
        )
        .map(customerRow),
    )
  }
  const insert = text.match(/^INSERT INTO (customers|questionnaires) \(([^)]+)\) VALUES/)
  if (insert) {
    const columns = insert[2].split(', ')
    const row = Object.fromEntries(columns.map((c, i) => [c, values[i]]))
    ;(insert[1] === 'customers' ? db.customers : db.questionnaires).push(row)
    return result([])
  }
  if (text.startsWith('INSERT INTO customer_reservation_counts (customer_id, reservation_id, counted_at) SELECT')) {
    const [targetId, sourceId] = values as string[]
    for (const c of db.counts.filter((x) => x.customer_id === sourceId)) {
      if (!db.counts.some((x) => x.customer_id === targetId && x.reservation_id === c.reservation_id)) {
        db.counts.push({ customer_id: targetId, reservation_id: c.reservation_id, counted_at: c.counted_at })
      }
    }
    return result([])
  }
  if (text.startsWith('INSERT INTO customer_reservation_counts')) {
    const [customerId, rawReservationId] = values as [string, string | string[]]
    const ids = Array.isArray(rawReservationId) ? rawReservationId : [rawReservationId]
    for (const reservationId of ids) {
      if (!db.counts.some((c) => c.customer_id === customerId && c.reservation_id === reservationId)) {
        db.counts.push({ customer_id: customerId, reservation_id: reservationId })
      }
    }
    return result(ids.map((reservation_id) => ({ reservation_id })))
  }
  if (text.startsWith('DELETE FROM customer_reservation_counts WHERE customer_id = $1')) {
    const [customerId] = values as string[]
    db.counts = db.counts.filter((c) => c.customer_id !== customerId)
    return result([])
  }
  if (text.startsWith('UPDATE questionnaires SET customer_id = $1, updated_at = now() WHERE customer_id = $2 RETURNING id')) {
    const matched = db.questionnaires.filter((r) => r.customer_id === values[1])
    for (const row of matched) row.customer_id = values[0]
    return result(matched.map((r) => ({ id: r.id })))
  }
  if (text.startsWith('UPDATE reservations SET customer_id = $1, updated_at = now() WHERE customer_id = $2 RETURNING id')) {
    const matched = db.reservations.filter((r) => r.customer_id === values[1])
    for (const row of matched) row.customer_id = values[0]
    return result(matched.map((r) => ({ id: r.id })))
  }
  if (text.startsWith('UPDATE reservations SET customer_id = $1, updated_at = now() WHERE id = $2')) {
    const row = db.reservations.find((r) => r.id === values[1])
    if (row) row.customer_id = values[0]
    return result([])
  }
  if (text.startsWith('UPDATE reservations SET questionnaire_id')) {
    const row = db.reservations.find((r) => r.id === values[2])!
    Object.assign(row, { questionnaire_id: values[0], questionnaire_ids: values[1], questionnaire_completed: true })
    return result([])
  }
  if (text.startsWith('UPDATE roster_entries SET customer_id = $1 WHERE customer_id = $2 RETURNING id')) {
    const matched = db.rosterEntries.filter((r) => r.customer_id === values[1])
    for (const row of matched) row.customer_id = values[0]
    return result(matched.map((r) => ({ id: r.id })))
  }
  if (text.startsWith('UPDATE customers SET')) {
    const row = db.customers.find((r) => r.id === values[values.length - 1])
    if (!row) return result([])
    applyAssignments(row, text, values)
    return result([{ id: row.id }])
  }
  throw new Error(`Unexpected SQL in fake Postgres: ${text}`)
}

vi.mock('../db', () => ({
  query: fakeQuery,
  withTransaction: db.transaction,
}))

import {
  getQuestionnaires,
  getReservations,
  mergeCustomers,
  submitPublicQuestionnaire,
} from '../postgresStore'

function seedCustomer(c: Customer, countedIds: string[] = []) {
  db.customers.push(toRow(c))
  for (const reservationId of countedIds) {
    db.counts.push({ customer_id: c.id, reservation_id: reservationId })
  }
}

function seedReservation(r: Reservation) {
  db.reservations.push(toRow(r))
}

function seedQuestionnaire(q: QuestionnaireData) {
  db.questionnaires.push(toRow(q))
}

beforeEach(() => {
  db.reservations = []
  db.customers = []
  db.questionnaires = []
  db.rosterEntries = []
  db.counts = []
  db.transaction.mockReset().mockImplementation(
    (work: (client: { query: typeof fakeQuery }) => Promise<unknown>) => work({ query: fakeQuery }),
  )
})

describe('PostgreSQL: 重複顧客の統合（Issue #106）', () => {
  it('受付とのデッドロックでロールバックされた統合は再試行する', async () => {
    seedCustomer(taroCustomer({ id: 'C-0001' }))
    seedCustomer(taroCustomer({ id: 'C-0002' }))
    db.transaction.mockRejectedValueOnce(Object.assign(new Error('deadlock'), { code: '40P01' }))

    const result = await mergeCustomers('C-0001', 'C-0002', 'admin@example.com')

    expect(result).toMatchObject({ status: 'merged', source: { mergedIntoCustomerId: 'C-0001' } })
    expect(db.transaction).toHaveBeenCalledTimes(2)
  })

  it.each([['40P01', 3], ['23505', 1]])('SQLSTATE %s で試行回数を %i 回に制限する', async (code, attempts) => {
    const error = Object.assign(new Error('DB failure'), { code })
    db.transaction.mockRejectedValue(error)

    await expect(mergeCustomers('C-0001', 'C-0002', 'admin@example.com')).rejects.toBe(error)
    expect(db.transaction).toHaveBeenCalledTimes(attempts)
  })

  it('統合後に問診・予約・名簿・来店マーカーが移行され、照合とダイブ履歴が正しく動く', async () => {
    seedCustomer(taroCustomer({ id: 'C-0001', visitCount: 1, lastVisit: '2026-06-01', guideNotes: 'メモ1' }), ['R-1'])
    seedCustomer(taroCustomer({ id: 'C-0002', visitCount: 1, lastVisit: '2026-07-01', guideNotes: 'メモ2' }), ['R-2'])
    seedReservation(reservationFor({ id: 'R-1', customerId: 'C-0001', diveDate: '2026-06-01' }))
    seedReservation(reservationFor({ id: 'R-2', customerId: 'C-0002', diveDate: '2026-07-01' }))
    seedReservation(reservationFor({ id: 'R-3', diveDate: '2099-08-01', questionnaireToken: 'tok-merge-pg-test-12345678901234', questionnaireTokenExpiresAt: '2099-08-02T00:00:00Z' }))
    seedQuestionnaire({
      id: 'M-0001',
      reservationId: 'R-2',
      submittedAt: '2026-07-01T08:00:00.000Z',
      customerId: 'C-0002',
      ...taroForm,
    } as QuestionnaireData)
    db.rosterEntries.push({
      id: 'RST-1',
      customer_id: 'C-0002',
      reservation_id: 'R-2',
      dive_date: '2026-07-01',
      visit_cancelled: false,
      questionnaire_id: 'M-0001',
    })

    const merged = await mergeCustomers('C-0001', 'C-0002', 'admin@example.com')
    expect(merged.status).toBe('merged')
    if (merged.status !== 'merged') return

    expect(merged.movedQuestionnaires).toBe(1)
    expect(merged.movedReservations).toBe(1)
    expect(merged.target.visitCount).toBe(2)
    expect(merged.target.lastVisit).toBe('2026-07-01')
    expect(merged.target.guideNotes).toContain('メモ1')
    expect(merged.target.guideNotes).toContain('メモ2')
    expect(merged.source.mergedIntoCustomerId).toBe('C-0001')
    expect(merged.source.mergedBy).toBe('admin@example.com')
    expect(db.rosterEntries[0].customer_id).toBe('C-0001')
    expect(db.counts.filter((c) => c.customer_id === 'C-0002')).toHaveLength(0)
    expect(db.counts.filter((c) => c.customer_id === 'C-0001').map((c) => c.reservation_id).sort()).toEqual(['R-1', 'R-2'])

    const history = buildDiveHistory('C-0001', await getReservations(), await getQuestionnaires())
    expect(history.map((h) => h.reservationId)).toEqual(['R-2', 'R-1'])

    const submitted = await submitPublicQuestionnaire({
      reservationId: 'R-3',
      reservationToken: 'tok-merge-pg-test-12345678901234',
      submissionId: '22222222-2222-4222-8222-222222222222',
      formData: {
        ...taroForm,
        sleepHours: null,
        lastDiveDate: '',
      } as QuestionnaireFormData,
    })
    expect(submitted.requiresStaffReview).toBe(false)
    expect(submitted.questionnaire.customerId).toBe('C-0001')
  })

  it('未受付の予約に紐付いた問診があっても統合時に加算済みや最終来店日へ反映しない（#188）', async () => {
    seedCustomer(
      taroCustomer({ id: 'C-9001', visitCount: 1, lastVisit: '2026-05-01', guideNotes: '既存' }),
      ['R-PAST-1'],
    )
    seedCustomer(
      taroCustomer({ id: 'C-9005', visitCount: 0, lastVisit: '', guideNotes: '' }),
      [],
    )
    seedReservation(reservationFor({ id: 'R-TEST-A', customerId: 'C-9001', diveDate: '2026-06-01' }))
    seedQuestionnaire({
      id: 'Q-TEST-A1',
      reservationId: 'R-TEST-A',
      submittedAt: '2026-06-01T08:00:00.000Z',
      customerId: 'C-9001',
      ...taroForm,
    } as QuestionnaireData)

    const merged = await mergeCustomers('C-9001', 'C-9005', 'admin@example.com')
    expect(merged.status).toBe('merged')
    if (merged.status !== 'merged') return

    expect(merged.target.visitCount).toBe(1)
    expect(merged.target.lastVisit).toBe('2026-05-01')
    expect(db.counts.filter((c) => c.customer_id === 'C-9001').map((c) => c.reservation_id)).toEqual(['R-PAST-1'])
  })

  it('海況中止（visit_cancelled = true）の名簿レコードは統合時の来店回数・最終来店日に含めない（#188）', async () => {
    seedCustomer(
      taroCustomer({ id: 'C-9011', visitCount: 1, lastVisit: '2026-05-01', guideNotes: '既存' }),
      ['R-PAST-1'],
    )
    seedCustomer(
      taroCustomer({ id: 'C-9012', visitCount: 0, lastVisit: '', guideNotes: '' }),
      [],
    )
    seedReservation(reservationFor({ id: 'R-CANCELLED-WEATHER', customerId: 'C-9012', diveDate: '2026-08-20' }))
    db.rosterEntries.push({
      id: 'RST-WEATHER-CANCEL',
      customer_id: 'C-9012',
      reservation_id: 'R-CANCELLED-WEATHER',
      dive_date: '2026-08-20',
      visit_cancelled: true,
      questionnaire_id: 'Q-WEATHER-1',
    })

    const merged = await mergeCustomers('C-9011', 'C-9012', 'admin@example.com')
    expect(merged.status).toBe('merged')
    if (merged.status !== 'merged') return

    expect(merged.target.visitCount).toBe(1)
    expect(merged.target.lastVisit).toBe('2026-05-01')
    expect(db.counts.filter((c) => c.customer_id === 'C-9011').map((c) => c.reservation_id)).toEqual(['R-PAST-1'])
  })
})
