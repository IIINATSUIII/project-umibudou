import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DataStoreConflictError } from '../dataStoreErrors'
import { updateVisitReview } from '../postgresStore'

const db = vi.hoisted(() => ({
  query: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../db', () => ({ withTransaction: db.withTransaction }))

const CUSTOMER = { id: 'C-1', updated_at: '2026-12-01T00:00:00.000Z', visit_count: 2 }
const ROSTER = { id: 'L-1', customer_id: 'C-2', questionnaire_id: 'Q-1', reservation_id: 'R-1' }
const QUESTIONNAIRE = { id: 'Q-1', customer_id: 'C-1', reservation_id: 'R-1' }

beforeEach(() => {
  db.query.mockImplementation(async (sql: string) => {
    const text = sql.trim()
    if (text.startsWith('SELECT customers.*')) return { rows: [CUSTOMER] }
    if (text.startsWith('SELECT r.*')) return { rows: [ROSTER] }
    if (text.startsWith('SELECT q.*')) return { rows: [QUESTIONNAIRE] }
    return { rowCount: 1, rows: [] }
  })
  db.withTransaction.mockImplementation(async (operation) => operation({ query: db.query }))
  vi.stubEnv('SHEETS_SYNC_ENABLED', 'true')
})

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})

it('名簿・問診・顧客をロックしてから照合し、更新と予約IDの同期を同じトランザクションで行う', async () => {
  const checkedAt = '2026-12-02T00:00:00.000Z'
  const decide = vi.fn().mockReturnValue({
    result: 'saved',
    update: { visitCount: 1, countedReservationIds: '["R-1"]', updatedAt: checkedAt },
  })

  await expect(updateVisitReview('C-1', decide)).resolves.toBe('saved')

  expect(db.withTransaction).toHaveBeenCalledOnce()
  expect(db.query).toHaveBeenNthCalledWith(1, 'LOCK TABLE questionnaires, roster_entries IN SHARE MODE NOWAIT')
  expect(db.query).toHaveBeenNthCalledWith(2, "SET LOCAL lock_timeout = '1s'")
  expect(db.query).toHaveBeenNthCalledWith(3, expect.stringContaining('WHERE id = $1 FOR UPDATE'), ['C-1'])
  expect(db.query).toHaveBeenNthCalledWith(4, expect.stringContaining('r.customer_id = $1 OR q.customer_id = $1'), ['C-1'])
  expect(db.query).toHaveBeenNthCalledWith(5, expect.stringContaining('r.questionnaire_id = q.id AND r.customer_id = $1'), ['C-1'])
  expect(decide).toHaveBeenCalledWith(
    expect.objectContaining({ id: 'C-1', updatedAt: CUSTOMER.updated_at, visitCount: 2 }),
    [expect.objectContaining({ customerId: 'C-2', questionnaireId: 'Q-1' })],
    [expect.objectContaining({ id: 'Q-1', customerId: 'C-1' })],
  )
  expect(db.query).toHaveBeenNthCalledWith(6, expect.stringContaining('UPDATE customers SET visit_count'), [1, checkedAt, 'C-1'])
  expect(db.query).toHaveBeenNthCalledWith(7, expect.stringContaining('INSERT INTO sheets_outbox'), ['customer', 'C-1', 'upsert'])
  expect(db.query).toHaveBeenNthCalledWith(8, expect.stringContaining('DELETE FROM customer_reservation_counts'), ['C-1'])
  expect(db.query).toHaveBeenNthCalledWith(9, expect.stringContaining('INSERT INTO customer_reservation_counts'), ['C-1', ['R-1']])
})

it('照合結果に更新がなければ、顧客や予約IDに書き込まない', async () => {
  await expect(updateVisitReview('C-1', () => ({ result: 'conflict' }))).resolves.toBe('conflict')
  expect(db.query).toHaveBeenCalledTimes(5)
})

it('ロックが競合したら、照合・書き込みを行わずに競合を通知する', async () => {
  db.query.mockRejectedValueOnce(Object.assign(new Error('lock not available'), { code: '55P03' }))
  const decide = vi.fn()

  await expect(updateVisitReview('C-1', decide)).rejects.toBeInstanceOf(DataStoreConflictError)
  expect(db.query).toHaveBeenCalledOnce()
  expect(decide).not.toHaveBeenCalled()
})
