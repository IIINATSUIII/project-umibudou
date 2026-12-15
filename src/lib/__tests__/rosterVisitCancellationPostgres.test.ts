import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DataStoreConflictError } from '../dataStoreErrors'
import { cancelRosterVisit, getLatestSheetsProjection, recordCheckinVisit } from '../postgresStore'

const db = vi.hoisted(() => ({
  query: vi.fn(),
  withTransaction: vi.fn(),
}))

vi.mock('../db', () => ({
  query: db.query,
  withTransaction: db.withTransaction,
}))

const BASE_ROSTER_ROW = {
  id: 'ROST-2',
  dive_date: '2026-08-20',
  reservation_id: 'R-2',
  questionnaire_id: 'Q-2',
  customer_id: 'C-1',
  name: '山田 太郎',
  name_kana: 'ヤマダ タロウ',
  birth_date: '1990-01-01',
  age: 36,
  gender: 'male',
  address: '沖縄県那覇市',
  phone: '090-1111-2222',
  emergency_contact: '山田 花子',
  emergency_phone: '090-3333-4444',
  course: 'ファンダイビング',
  staff_name: '担当A',
  checked_in_at: '2026-08-20T08:00:00.000Z',
  check_in_method: 'QR読取',
  visit_cancelled: false,
  visit_cancelled_at: null,
  visit_cancel_reason: '',
}

const CUSTOMER_ROW = {
  id: 'C-1',
  last_name: '山田',
  first_name: '太郎',
  last_name_kana: 'ヤマダ',
  first_name_kana: 'タロウ',
  phone: '090-1111-2222',
  email: 'taro@example.com',
  last_visit: '2026-08-20',
  visit_count: 2,
  has_c_card: true,
  c_card_type: 'AOW',
  total_dives: 30,
  health_notes: '',
  guide_notes: '',
  registered_at: '2026-07-01T00:00:00.000Z',
  updated_at: '2026-08-20T08:00:00.000Z',
  counted_reservation_ids: ['R-1', 'R-2'],
}

describe('PostgreSQL 海況中止・来店回数取り消し（#177）', () => {
  beforeEach(() => {
    db.withTransaction.mockImplementation(async (operation) => operation({ query: db.query }))
    vi.stubEnv('SHEETS_SYNC_ENABLED', 'true')
  })

  afterEach(() => {
    vi.resetAllMocks()
    vi.unstubAllEnvs()
  })

  it('最新来店を1トランザクションで中止し、カウント削除・visit_count減算・last_visit再計算・Outbox登録を行う', async () => {
    db.query.mockImplementation(async (sql: string) => {
      const text = sql.trim()
      if (text.startsWith('SELECT * FROM roster_entries WHERE id = $1 FOR UPDATE')) {
        return { rows: [BASE_ROSTER_ROW] }
      }
      if (text.startsWith('UPDATE roster_entries')) {
        return {
          rowCount: 1,
          rows: [{
            ...BASE_ROSTER_ROW,
            visit_cancelled: true,
            visit_cancelled_at: '2026-08-20T09:00:00.000Z',
            visit_cancel_reason: '台風中止',
          }],
        }
      }
      if (text.startsWith('SELECT 1 FROM roster_entries')) {
        return { rows: [] }
      }
      if (text.startsWith('SELECT customers.*')) {
        return { rows: [CUSTOMER_ROW] }
      }
      if (text.startsWith('DELETE FROM customer_reservation_counts')) {
        return { rows: [{ reservation_id: 'R-2' }] }
      }
      if (text.startsWith('SELECT MAX(d) AS latest_date')) {
        return { rows: [{ latest_date: '2026-07-10' }] }
      }
      return { rowCount: 1, rows: [] }
    })

    const result = await cancelRosterVisit('ROST-2', '台風中止')
    expect(result.status).toBe('cancelled')
    expect(result.status === 'cancelled' && result.visitReverted).toBe(true)
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM customer_reservation_counts'),
      ['C-1', 'R-2'],
    )
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE customers SET'),
      expect.arrayContaining([1, '2026-07-10', 'C-1']),
    )
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO sheets_outbox'),
      ['roster', 'ROST-2', 'upsert'],
    )
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO sheets_outbox'),
      ['customer', 'C-1', 'upsert'],
    )
  })

  it('同一顧客×同一予約で他に有効な名簿が残っている場合は来店回数を減算しない', async () => {
    db.query.mockImplementation(async (sql: string) => {
      const text = sql.trim()
      if (text.startsWith('SELECT * FROM roster_entries WHERE id = $1 FOR UPDATE')) {
        return { rows: [BASE_ROSTER_ROW] }
      }
      if (text.startsWith('UPDATE roster_entries')) {
        return { rowCount: 1, rows: [{ ...BASE_ROSTER_ROW, visit_cancelled: true }] }
      }
      if (text.startsWith('SELECT 1 FROM roster_entries')) {
        return { rows: [{ '?column?': 1 }] }
      }
      return { rowCount: 1, rows: [] }
    })

    const result = await cancelRosterVisit('ROST-2', '重複分の取消')
    expect(result.status).toBe('cancelled')
    expect(result.status === 'cancelled' && result.visitReverted).toBe(false)
    expect(db.query).not.toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM customer_reservation_counts'),
      expect.anything(),
    )
  })

  it('デッドロック（40P01）またはロック競合（55P03）は DataStoreConflictError に変換する', async () => {
    db.query.mockRejectedValueOnce(Object.assign(new Error('deadlock detected'), { code: '40P01' }))
    await expect(cancelRosterVisit('ROST-2', '台風中止')).rejects.toBeInstanceOf(DataStoreConflictError)
  })

  it('未中止名簿の Sheets Projection は visitCancelled を undefined にし、未移行シートとの後方互換性を保つ', async () => {
    db.query.mockResolvedValueOnce({ rows: [BASE_ROSTER_ROW] })
    const projection = await getLatestSheetsProjection('roster', 'ROST-2')
    expect(projection).toMatchObject({ id: 'ROST-2' })
    expect((projection as { visitCancelled?: boolean }).visitCancelled).toBeUndefined()
  })

  it('recordCheckinVisit は roster_entries を FOR UPDATE でロックして海況中止との並行レースを防ぐ', async () => {
    db.query.mockImplementation(async (sql: string) => {
      const text = sql.trim()
      if (text.startsWith('SELECT * FROM questionnaires WHERE id = $1')) {
        return { rows: [{ id: 'Q-2', reservation_id: 'R-2', customer_id: 'C-1', staff_review_status: '確認済' }] }
      }
      if (text.startsWith('SELECT * FROM reservations WHERE id = $1')) {
        return { rows: [{ id: 'R-2', dive_date: '2026-08-20', status: 'STS-03' }] }
      }
      if (text.startsWith('SELECT id, customer_id FROM roster_entries')) {
        return { rows: [] }
      }
      return { rows: [] }
    })

    await expect(recordCheckinVisit('Q-2')).resolves.toBe('not_checked_in')
    expect(db.query).toHaveBeenCalledWith(
      expect.stringContaining('WHERE questionnaire_id = $1 AND NOT visit_cancelled LIMIT 1 FOR UPDATE'),
      ['Q-2'],
    )
  })
})
