/**
 * PostgreSQL 保存方式での顧客の手動登録（#141）テスト。
 * 照合と追加が1つのトランザクションで、ロックを取ってから行われることをメモリ上のフェイクDBで確かめる。
 */
import { beforeEach, expect, it, vi } from 'vitest'
import type { Customer } from '@/types'

type Row = Record<string, unknown>

const db = vi.hoisted(() => ({
  customers: [] as Row[],
  log: [] as string[],
}))

vi.mock('../db', () => {
  async function fakeQuery(sql: string, values: unknown[] = []) {
    const text = sql.replace(/\s+/g, ' ').trim()
    db.log.push(text)
    if (text.startsWith('SELECT pg_advisory_xact_lock')) return { rows: [], rowCount: 0 }
    if (text.startsWith('SELECT customers.*')) return { rows: db.customers.map((row) => ({ ...row, counted_reservation_ids: '[]' })), rowCount: db.customers.length }
    if (text.startsWith('INSERT INTO customers')) {
      const columns = text.match(/\(([^)]+)\) VALUES/)![1].split(', ')
      db.customers.push(Object.fromEntries(columns.map((column, index) => [column, values[index]])))
      return { rows: [], rowCount: 1 }
    }
    if (text.startsWith('DELETE FROM customer_reservation_counts')) return { rows: [], rowCount: 0 }
    throw new Error(`unexpected SQL: ${text}`)
  }
  return {
    query: fakeQuery,
    withTransaction: async <T,>(work: (client: { query: typeof fakeQuery }) => Promise<T>) => work({ query: fakeQuery }),
  }
})

import { addCustomerUnlessDuplicate } from '../postgresStore'
import { buildNewCustomer, findRegistrationCandidates, pickNewCustomerFields } from '../customerCreation'

function newCustomer(id: string, body: Record<string, unknown>): Customer {
  return buildNewCustomer(pickNewCustomerFields(body), id, '2026-12-07T03:00:00.000Z')
}

beforeEach(() => {
  db.customers = []
  db.log = []
})

it('ロックを取ってから照合し、候補がなければ追加する', async () => {
  const input = pickNewCustomerFields({ lastName: '佐藤', firstName: '一郎', phone: '080-3333-4444' })
  const result = await addCustomerUnlessDuplicate(
    newCustomer('C-new', { lastName: '佐藤', firstName: '一郎', phone: '080-3333-4444' }),
    (customers) => findRegistrationCandidates(customers, input),
  )

  expect(result).toEqual({ status: 'created' })
  expect(db.customers).toEqual([expect.objectContaining({ id: 'C-new', last_name: '佐藤', visit_count: 0 })])
  const firstLock = db.log.findIndex((sql) => sql.includes("'umibudou:customer-registration'"))
  const identityLock = db.log.findIndex((sql) => sql.includes("'umibudou:customer-identity'"))
  const read = db.log.findIndex((sql) => sql.startsWith('SELECT customers.*'))
  const insert = db.log.findIndex((sql) => sql.startsWith('INSERT INTO customers'))
  expect(firstLock).toBeGreaterThanOrEqual(0)
  expect(identityLock).toBeGreaterThan(firstLock)
  expect(read).toBeGreaterThan(identityLock)
  expect(insert).toBeGreaterThan(read)
})

it('同じトランザクションで読んだ既存顧客と一致したら追加しない', async () => {
  await addCustomerUnlessDuplicate(newCustomer('C-1', { lastName: '山田', firstName: '太郎', phone: '090-1111-2222' }), () => [])
  const input = pickNewCustomerFields({ lastName: '山田', firstName: '太郎', phone: '080-9999-0000' })

  const result = await addCustomerUnlessDuplicate(
    newCustomer('C-2', { lastName: '山田', firstName: '太郎', phone: '080-9999-0000' }),
    (customers) => findRegistrationCandidates(customers, input),
  )

  expect(result).toMatchObject({ status: 'duplicate', candidates: [{ customer: { id: 'C-1' }, reasons: ['name'] }] })
  expect(db.customers.map((row) => row.id)).toEqual(['C-1'])
})
