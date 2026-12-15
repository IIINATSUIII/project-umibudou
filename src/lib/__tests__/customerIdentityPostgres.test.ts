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
  /** 名簿（受付済み）の問診ID */
  roster: [] as string[],
  /** 名簿の顧客ID（問診ID → 顧客ID）。受付時に本人確認待ちなら未設定（NULL） */
  rosterCustomers: {} as Record<string, string | null>,
  /** ロックを取った順番（予約行・顧客行・顧客ID採番） */
  locks: [] as string[],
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

  if (text.startsWith('SELECT pg_advisory_xact_lock')) {
    if (text.includes("'umibudou:customer-id'")) db.locks.push('customer-id')
    return result([])
  }
  if (text.startsWith('SELECT * FROM questionnaires WHERE submission_id = $1')) {
    return result(db.questionnaires.filter((row) => row.submission_id === values[0]))
  }
  if (text.startsWith('SELECT * FROM questionnaires WHERE customer_id = $1')) {
    return result(db.questionnaires.filter((row) => row.customer_id === values[0]))
  }
  if (text.startsWith('SELECT id, customer_id FROM roster_entries WHERE questionnaire_id = $1')) {
    return result(db.roster.filter((id) => id === values[0])
      .map((id) => ({ id: `L-${id}`, customer_id: db.rosterCustomers[id] ?? null })))
  }
  if (text.startsWith('UPDATE roster_entries SET customer_id = $2 WHERE id = $1')) {
    const questionnaireId = db.roster.find((id) => `L-${id}` === values[0])
    if (!questionnaireId) return result([])
    db.rosterCustomers[questionnaireId] = values[1] as string | null
    return { rows: [], rowCount: 1 }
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
  if (text === 'SELECT id FROM questionnaires UNION ALL SELECT id FROM legacy_questionnaire_exclusions') return result(db.questionnaires.map((row) => ({ id: row.id })))
  if (text === 'SELECT id FROM customers') return result(db.customers.map((row) => ({ id: row.id })))
  if (text.startsWith('SELECT * FROM reservations WHERE id = $1')) {
    if (/FOR (?:NO KEY )?UPDATE/.test(text)) db.locks.push('reservation')
    return result(db.reservations.filter((row) => row.id === values[0]))
  }
  if (text.startsWith('SELECT customers.*') && text.includes('WHERE id = $1')) {
    if (/FOR (?:NO KEY )?UPDATE/.test(text)) db.locks.push('customer')
    return result(db.customers.filter((row) => row.id === values[0]).map(customerRow))
  }
  if (text.startsWith('SELECT customers.*') && text.includes('normalize(btrim(birth_date), NFKC)')) {
    if (!text.includes('FOR UPDATE')) throw new Error('candidate customers must be row-locked')
    // SQLの絞り込み条件（メール・電話番号の下9桁・生年月日）を同じ意味でなぞる。
    for (const condition of [String.raw`lower(btrim(normalize(email, NFKC), E' \t\r\n\f')) = $1`, "'[^0-9]', '', 'g'), 9) = right($2, 9)", String.raw`'\1-\2-\3'`]) {
      if (!text.includes(condition)) throw new Error(`candidate SQL lost a condition: ${condition}`)
    }
    const [email, phone, birthDate] = values as string[]
    const digits = (value: unknown) => String(value ?? '').normalize('NFKC').replace(/[^0-9]/g, '')
    const loose = (value: unknown) => {
      const match = String(value ?? '').trim().normalize('NFKC').match(/^([0-9]{4})[^0-9]+0?([0-9]{1,2})[^0-9]+0?([0-9]{1,2})/)
      return match ? `${match[1]}-${match[2]}-${match[3]}` : String(value ?? '')
    }
    db.locks.push('customer')
    return result(db.customers.filter((row) =>
      (email !== '' && String(row.email ?? '').normalize('NFKC').replace(/^[ \t\r\n\f]+|[ \t\r\n\f]+$/g, '').toLowerCase() === email) ||
      (phone !== '' && digits(row.phone).slice(-9) === phone.slice(-9)) ||
      (birthDate !== '' && loose(row.birth_date) === birthDate)
    ).map(customerRow))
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
  recordCheckinVisit,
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
  db.roster = []
  db.rosterCustomers = {}
  db.locks = []
  return () => vi.useRealTimers()
})

describe('PostgreSQL保存方式：公開問診の名寄せ', () => {
  it.each([1, 2])('予約人数が%d人のとき、空き枠がある間だけ次の参加者を案内する', async (guestCount) => {
    seed([], { ...reservationFor(), guestCount })

    const first = await submitted()
    expect(first.hasNextParticipant).toBe(guestCount === 2)
    if (guestCount === 2) {
      expect((await submitted()).hasNextParticipant).toBe(false)
    }

    const replayed = await submitPublicQuestionnaire({
      reservationId: 'R-1',
      reservationToken: 'input-token-with-at-least-128-bits',
      submissionId: first.questionnaire.submissionId!,
      formData: taroForm as never,
    })
    expect(replayed).toMatchObject({ status: 'replayed', hasNextParticipant: false })
  })

  it('未一致：同じトランザクションで新規顧客を作り、代表者として予約に紐付ける', async () => {
    seed([otherCustomer()])
    const { questionnaire, requiresStaffReview } = await submitted()

    expect(requiresStaffReview).toBe(false)
    expect(db.customers).toHaveLength(2)
    // 来店回数は受付（名簿追加）で加算する（Issue #96）
    expect(customer(questionnaire.customerId!)).toMatchObject({ last_name: '山田', visit_count: 0, last_visit: '', health_notes: '心臓疾患' })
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
      visit_count: 3, health_notes: '心臓疾患', c_card_type: 'OW',
    })
    expect(db.counts.filter((count) => count.customer_id === 'C-0001').map((count) => count.reservation_id)).toEqual(['R-OLD'])
  })

  it('3点一致で住所が変わっていた：紐付けたうえで要対応、本人確認後に台帳へ反映（来店は二重加算しない）', async () => {
    seed([taroCustomer()])
    const { questionnaire, requiresStaffReview } = await submitted({ address: '沖縄県恩納村' })

    expect(requiresStaffReview).toBe(true)
    expect(questionnaire).toMatchObject({ customerId: 'C-0001', staffReviewStatus: '要対応' })
    expect(customer('C-0001')).toMatchObject({ address: '沖縄県那覇市1-2-3', visit_count: 3 })

    const resolved = await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0001')
    expect(resolved.status).toBe('resolved')
    expect(customer('C-0001')).toMatchObject({ address: '沖縄県恩納村', visit_count: 3 })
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
    expect(hanako).toMatchObject({ email: 'taro@example.com', visit_count: 0 })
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
    expect([customer('C-0001').visit_count, customer('C-0009').visit_count]).toEqual([3, 1])
    expect(db.reservations[0].customer_id).toBe('C-0009')
    expect(await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0001'))
      .toEqual({ status: 'customer_conflict', customerId: 'C-0009' })
  })

  it('紐付け済みの問診を新規顧客にしようとすると、紐付け先の顧客IDを返す（Issue #112）', async () => {
    seed([taroCustomer({ address: '沖縄県那覇市の旧住所' })])
    const { questionnaire } = await submitted()
    expect(questionnaire).toMatchObject({ customerId: 'C-0001', staffReviewStatus: '要対応' })

    expect(await registerQuestionnaireAsNewCustomer(questionnaire.id))
      .toEqual({ status: 'customer_conflict', customerId: 'C-0001' })
    expect(db.customers).toHaveLength(1)
  })

  it.each([
    ['全角', 'ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ'],
    ['全角の大文字と前後の全角空白', '　ＴＡＲＯ＠Ｅｘａｍｐｌｅ．ｃｏｍ　'],
    ['末尾のタブと改行', 'taro@example.com\t\r\n'],
  ])('台帳のメールの表記が違っても（%s）候補に残り、二重登録しない（Issue #118）', async (_, email) => {
    // 電話番号は違い、生年月日は未登録。候補に残る手がかりはメールだけ
    seed([taroCustomer({ email, phone: '08000000000', birthDate: '' })])
    const { questionnaire } = await submitted()

    expect(db.customers).toHaveLength(1)
    expect(questionnaire.staffReviewNotes).toContain('C-0001')
  })

  it('台帳の生年月日が「1990/1/1」でも、メール・電話が変わったリピーターを候補として見つける', async () => {
    seed([taroCustomer({ birthDate: '1990/1/1', email: 'old@example.com', phone: '08000000000' })])
    const { questionnaire } = await submitted()

    expect(db.customers).toHaveLength(1)
    expect(questionnaire.customerId).toBeUndefined()
    expect(questionnaire.staffReviewNotes).toContain('C-0001（氏名・フリガナ・生年月日が一致）')
  })

  it('本人確認後の反映と新規登録は、問診送信と同じく予約の行を先にロックする', async () => {
    seed([taroCustomer(), taroCustomer({ id: 'C-0009', countedReservationIds: '[]' })])
    const { questionnaire } = await submitted()
    db.locks = []
    await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0009')
    expect(db.locks.slice(0, 2)).toEqual(['reservation', 'customer'])

    seed([taroCustomer()])
    db.questionnaires = []
    const shared = await submitted({ firstName: '花子', firstNameKana: 'ハナコ', birthDate: '2015-04-04' })
    db.locks = []
    await registerQuestionnaireAsNewCustomer(shared.questionnaire.id)
    expect(db.locks.slice(0, 2)).toEqual(['reservation', 'customer-id'])
  })
})

describe('PostgreSQL保存方式：受付（名簿追加）での来店加算（Issue #96）', () => {
  it('名簿追加済み・本人確認済みなら1回だけ加算し、最終来店日をダイビング日にする', async () => {
    seed([taroCustomer({ lastVisit: '2026/11/1' }), otherCustomer()])
    const { questionnaire } = await submitted()
    expect(customer('C-0001').visit_count).toBe(3)

    expect(await recordCheckinVisit(questionnaire.id)).toBe('not_checked_in')
    db.roster.push(questionnaire.id)
    expect(await recordCheckinVisit(questionnaire.id)).toBe('counted')
    expect(await recordCheckinVisit(questionnaire.id)).toBe('already_counted')

    // 手入力の「2026/11/1」もそろえて比べ、ダイビング日（2026-10-06）より新しいので巻き戻さない
    expect(customer('C-0001')).toMatchObject({ visit_count: 4, last_visit: '2026-11-01' })
  })

  it('本人確認待ちの問診は受付済みでも加算せず、本人確認した時点で1回だけ加算する', async () => {
    seed([taroCustomer(), taroCustomer({ id: 'C-0009', visitCount: 1, lastVisit: '', countedReservationIds: '[]' })])
    const { questionnaire } = await submitted()
    db.roster.push(questionnaire.id)

    expect(await recordCheckinVisit(questionnaire.id)).toBe('unconfirmed')
    expect(customer('C-0009').visit_count).toBe(1)
    expect(db.rosterCustomers[questionnaire.id]).toBeUndefined()

    expect((await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0009')).status).toBe('resolved')
    expect(customer('C-0009')).toMatchObject({ visit_count: 2, last_visit: '2026-10-06' })
    // 名簿の顧客IDも本人確認した顧客で埋まる（来店回数＝名簿の該当顧客IDの件数、DB設計編 No.21）
    expect(db.rosterCustomers[questionnaire.id]).toBe('C-0009')
    expect(await recordCheckinVisit(questionnaire.id)).toBe('already_counted')
    expect(customer('C-0009').visit_count).toBe(2)
  })

  it('加算済みでも名簿の顧客IDが空欄・別の顧客なら、問診票の顧客IDに直す（旧データ・途中失敗の収束）', async () => {
    seed([taroCustomer()])
    const { questionnaire } = await submitted()
    db.roster.push(questionnaire.id)
    db.counts.push({ customer_id: 'C-0001', reservation_id: 'R-1' })

    expect(await recordCheckinVisit(questionnaire.id)).toBe('already_counted')
    expect(db.rosterCustomers[questionnaire.id]).toBe('C-0001')

    db.rosterCustomers[questionnaire.id] = 'C-OTHER'
    expect(await recordCheckinVisit(questionnaire.id)).toBe('already_counted')
    expect(db.rosterCustomers[questionnaire.id]).toBe('C-0001')
    expect(customer('C-0001').visit_count).toBe(3)
  })

  it('3点一致で住所だけ違う要対応の問診は、受付で加算し、あとの本人確認で二重に加算しない', async () => {
    seed([taroCustomer()])
    const { questionnaire, requiresStaffReview } = await submitted({ address: '沖縄県恩納村' })
    expect(requiresStaffReview).toBe(true)
    db.roster.push(questionnaire.id)

    expect(await recordCheckinVisit(questionnaire.id)).toBe('counted')
    expect(customer('C-0001')).toMatchObject({ visit_count: 4, address: '沖縄県那覇市1-2-3' })

    expect((await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0001')).status).toBe('resolved')
    expect(customer('C-0001')).toMatchObject({ visit_count: 4, address: '沖縄県恩納村' })
  })

  it('受付済みの問診を新規顧客として登録すると、その時点で1回だけ加算する', async () => {
    seed([taroCustomer()])
    const { questionnaire } = await submitted({ firstName: '花子', firstNameKana: 'ハナコ', birthDate: '2015-04-04' })
    db.roster.push(questionnaire.id)

    expect((await registerQuestionnaireAsNewCustomer(questionnaire.id)).status).toBe('resolved')
    const hanako = db.customers.find((row) => row.first_name === '花子')!
    expect(hanako).toMatchObject({ visit_count: 1, last_visit: '2026-10-06' })
    expect(db.rosterCustomers[questionnaire.id]).toBe(hanako.id)
    expect(customer('C-0001').visit_count).toBe(3)
  })

  it('古い問診を後から本人確認しても、同じ顧客のより新しい問診の申告を巻き戻さない', async () => {
    seed([taroCustomer(), taroCustomer({ id: 'C-0009', countedReservationIds: '[]' })])
    const older = await submitted({ heartDisease: false })
    db.questionnaires.push({ id: 'Q-NEW', customer_id: 'C-0009', reservation_id: 'R-9', submitted_at: '2026-10-07T00:00:00.000Z' })
    db.customers.find((row) => row.id === 'C-0009')!.health_notes = '新しい申告'

    expect((await resolveQuestionnaireForCustomer(older.questionnaire.id, 'C-0009')).status).toBe('resolved')
    expect(customer('C-0009').health_notes).toBe('新しい申告')
  })
})
