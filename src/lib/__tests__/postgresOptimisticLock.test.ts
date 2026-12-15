import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RosterEntry } from '@/types'

const state = vi.hoisted(() => ({
  reservation: {} as Record<string, unknown>,
  customer: {} as Record<string, unknown>,
  rowLockQueue: Promise.resolve() as Promise<void>,
  updatedTables: [] as string[],
  outboxQueries: 0,
  rosterInserts: 0,
  handoffLocks: [] as string[],
  questionnaireActive: true,
  questionnaireCustomerId: '',
  customerLocked: false,
  simulatedDeadlocks: 0,
}))

vi.mock('../db', () => ({
  query: vi.fn(),
  withTransaction: async <T>(operation: (client: { query: (sql: string, values?: unknown[]) => Promise<unknown> }) => Promise<T>) => {
    let releaseRowLock: (() => void) | undefined
    try {
      const client = {
        query: async (sql: string, values: unknown[] = []) => {
          if (state.simulatedDeadlocks > 0) {
            state.simulatedDeadlocks -= 1
            throw Object.assign(new Error('Deadlock detected'), { code: '40P01' })
          }
          if (sql === 'SELECT * FROM questionnaires WHERE id = $1' ||
              sql === 'SELECT * FROM questionnaires WHERE id = $1 FOR UPDATE') {
            if (sql.endsWith('FOR UPDATE')) state.handoffLocks.push('questionnaire')
            return { rows: [{
              id: 'Q-1', reservation_id: 'R-1', agree_risk: true, agree_medical: true,
              customer_id: state.questionnaireCustomerId,
              participant_status: state.questionnaireActive ? 'active' : 'cancelled',
            }] }
          }
          if (sql === 'SELECT * FROM reservations WHERE id = $1 FOR UPDATE' ||
              sql === 'SELECT * FROM reservations WHERE id = $1 FOR NO KEY UPDATE') {
            if (sql.endsWith('FOR NO KEY UPDATE')) state.handoffLocks.push('reservation')
            const previous = state.rowLockQueue
            state.rowLockQueue = new Promise<void>((resolve) => { releaseRowLock = resolve })
            await previous
            return { rows: [{ ...state.reservation }], rowCount: 1 }
          }
          if (sql === 'SELECT id FROM customers WHERE id = $1 FOR KEY SHARE NOWAIT') {
            if (state.customerLocked) throw Object.assign(new Error('Row lock unavailable'), { code: '55P03' })
            return { rows: [{ id: values[0] }], rowCount: 1 }
          }
          if (sql.startsWith('INSERT INTO roster_entries')) {
            state.rosterInserts += 1
            return { rows: [{ id: values[0], reservation_id: values[2], questionnaire_id: values[3] }], rowCount: 1 }
          }
          if (sql.startsWith('SELECT customers.*')) {
            if (!sql.includes('FOR UPDATE')) throw new Error('Customer update must lock its row')
            const previous = state.rowLockQueue
            state.rowLockQueue = new Promise<void>((resolve) => { releaseRowLock = resolve })
            await previous
            return { rows: [{ ...state.customer, counted_reservation_ids: '[]' }], rowCount: 1 }
          }
          if (sql.startsWith('UPDATE reservations') || sql.startsWith('UPDATE customers')) {
            const table = sql.startsWith('UPDATE reservations') ? 'reservations' : 'customers'
            const row = table === 'reservations' ? state.reservation : state.customer
            const assignments = sql.match(/ SET (.+) WHERE id = \$\d+ RETURNING id$/)?.[1]
            if (!assignments) throw new Error(`Unexpected update SQL: ${sql}`)
            for (const assignment of assignments.split(', ')) {
              const match = assignment.match(/^(\w+) = \$(\d+)$/)
              if (match) row[match[1]] = values[Number(match[2]) - 1]
            }
            state.updatedTables.push(table)
            return { rows: [{ id: values[values.length - 1] }], rowCount: 1 }
          }
          if (sql.startsWith('INSERT INTO sheets_outbox')) {
            state.outboxQueries += 1
            return { rows: [], rowCount: 1 }
          }
          throw new Error(`Unexpected query: ${sql}`)
        },
      }
      return await operation(client)
    } finally {
      releaseRowLock?.()
    }
  },
}))

import { addRoster, updateCustomer, updateQuestionnaireParticipantStatus, updateReservation } from '../postgresStore'
import { DataStoreConflictError } from '../dataStoreErrors'

const previousVersion = '2026-10-01T00:00:00.000Z'

beforeEach(() => {
  state.reservation = { id: 'R-1', updated_at: previousVersion, dive_date: '2026-10-20', status: 'STS-01' }
  state.customer = { id: 'C-1', updated_at: previousVersion, last_name: '田中', visit_count: 1 }
  state.rowLockQueue = Promise.resolve()
  state.updatedTables = []
  state.outboxQueries = 0
  state.rosterInserts = 0
  state.handoffLocks = []
  state.questionnaireActive = true
  state.questionnaireCustomerId = ''
  state.customerLocked = false
  state.simulatedDeadlocks = 0
  vi.stubEnv('SHEETS_SYNC_ENABLED', 'false')
})

afterEach(() => vi.unstubAllEnvs())

describe('PostgreSQL version checks under a row lock', () => {
  it('retries a deadlocked participant update and checks the current submission state again', async () => {
    state.simulatedDeadlocks = 1
    await expect(updateQuestionnaireParticipantStatus({
      questionnaireId: 'Q-1',
      participantStatus: 'replaced',
      requirePendingSubmission: true,
    })).resolves.toMatchObject({ status: 'conflict', message: expect.stringContaining('状態が変わりました') })
    expect(state.simulatedDeadlocks).toBe(0)
    expect(state.handoffLocks).toEqual(['reservation', 'questionnaire'])
    expect(state.updatedTables).toEqual([])
  })

  it('rechecks confirmation after a concurrent reservation update before inserting a handoff roster entry', async () => {
    state.reservation.status = 'STS-03'
    const entry = { id: 'L-1', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: '2026-10-20', customerId: '' } as RosterEntry

    const results = await Promise.allSettled([
      updateReservation('R-1', { status: 'STS-02' }),
      addRoster(entry, { requireConfirmedReservation: true }),
    ])
    expect(results[0].status).toBe('fulfilled')
    expect(results[1]).toMatchObject({ status: 'rejected', reason: { code: 'reservation_not_confirmed' } })
    expect(state.rosterInserts).toBe(0)

    await updateReservation('R-1', { status: 'STS-03' })
    await expect(addRoster(entry, { requireConfirmedReservation: true })).resolves.toMatchObject({ id: 'L-1' })
    expect(state.rosterInserts).toBe(1)
    expect(state.handoffLocks).toEqual(['reservation', 'questionnaire', 'reservation', 'questionnaire'])

    state.questionnaireActive = false
    state.handoffLocks = []
    await expect(addRoster(entry, { requireConfirmedReservation: true })).rejects.toMatchObject({ code: 'checkin_questionnaire_changed' })
    expect(state.handoffLocks).toEqual(['reservation', 'questionnaire'])
    expect(state.rosterInserts).toBe(1)
  })

  it('queues Sheets updates only when sync is enabled', async () => {
    await updateReservation('R-1', { status: 'STS-02' })
    expect(state.outboxQueries).toBe(0)

    vi.stubEnv('SHEETS_SYNC_ENABLED', 'true')
    await updateReservation('R-1', { status: 'STS-03' })
    expect(state.outboxQueries).toBe(1)
  })

  it('returns a retryable conflict when a merge locks the handoff customer', async () => {
    state.reservation.status = 'STS-03'
    state.questionnaireCustomerId = 'C-1'
    state.customerLocked = true
    const entry = { id: 'L-1', reservationId: 'R-1', questionnaireId: 'Q-1', diveDate: '2026-10-20', customerId: 'C-1' } as RosterEntry

    await expect(addRoster(entry, { requireConfirmedReservation: true })).rejects.toMatchObject({ code: 'checkin_questionnaire_changed' })
    expect(state.rosterInserts).toBe(0)

    state.customerLocked = false
    await expect(addRoster(entry, { requireConfirmedReservation: true })).resolves.toMatchObject({ id: 'L-1' })
    expect(state.rosterInserts).toBe(1)
  })

  it('allows only one concurrent reservation update using the same expected version', async () => {
    const results = await Promise.allSettled([
      updateReservation('R-1', { status: 'STS-02', updatedAt: '2026-10-01T00:00:01.000Z' }, previousVersion),
      updateReservation('R-1', { status: 'STS-05', updatedAt: '2026-10-01T00:00:02.000Z' }, previousVersion),
    ])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toBeInstanceOf(DataStoreConflictError)
    expect(state.updatedTables).toEqual(['reservations'])
    expect(state.reservation.status).toBe('STS-02')
    expect(state.reservation.updated_at).toBe('2026-10-01T00:00:01.000Z')
  })

  it('allows only one concurrent customer update using the same expected version', async () => {
    const results = await Promise.allSettled([
      updateCustomer('C-1', { lastName: '佐藤', updatedAt: '2026-10-01T00:00:01.000Z' }, previousVersion),
      updateCustomer('C-1', { lastName: '鈴木', updatedAt: '2026-10-01T00:00:02.000Z' }, previousVersion),
    ])

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect(rejected[0].reason).toBeInstanceOf(DataStoreConflictError)
    expect(state.updatedTables).toEqual(['customers'])
    expect(['佐藤', '鈴木']).toContain(state.customer.last_name)
    expect(state.customer.updated_at).toBe('2026-10-01T00:00:01.000Z')
  })
})
