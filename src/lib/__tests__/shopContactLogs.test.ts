import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Reservation } from '@/types'
import {
  appendShopContactLog,
  hasAlreadyContactedForDecision,
  latestShopContactLog,
  needsShopContactFollowUp,
  parseShopContactLogs,
  summarizeShopContactQueue,
} from '../shopContactLogs'

const { storeMock, authMock } = vi.hoisted(() => ({
  storeMock: {
    getReservations: vi.fn(),
    updateReservation: vi.fn(),
    getCustomers: vi.fn(),
  },
  authMock: {
    requirePermission: vi.fn(),
  },
}))

vi.mock('@/lib/dataStore', () => ({
  DataStoreError: class DataStoreError extends Error {},
  store: storeMock,
}))

vi.mock('@/lib/staffAuth', () => ({
  requirePermission: authMock.requirePermission,
  staffJson: (body: unknown, init?: ResponseInit) => Response.json(body, init),
}))

import { PATCH } from '@/app/api/reservations/route'

function makeReservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 'R-20261210-001',
    updatedAt: '2026-12-09T09:00:00.000Z',
    diveDate: '2026-12-10',
    timeSlot: 'morning',
    courseName: '体験ダイビング',
    guestName: '海野 太郎',
    guestPhone: '090-1111-2222',
    guestCount: 2,
    channel: 'hp',
    status: 'STS-02',
    ...overrides,
  }
}

describe('店舗都合の中止・変更と顧客連絡記録 (#123)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    authMock.requirePermission.mockResolvedValue({
      ok: true,
      session: { email: 'guide@example.com', role: 'owner', permissions: ['reservations.write'] },
    })
  })

  it('複数予約に未連絡・連絡済み・不通・送信失敗が混在しても見落とさず分類できる', () => {
    const rUncontacted = makeReservation({ id: 'R-uncontacted' })
    const rNoAnswer = makeReservation({
      id: 'R-no-answer',
      shopContactLogs: appendShopContactLog(
        undefined,
        { decision: 'cancel', channel: 'phone', result: 'no_answer', nextAction: '15時に再架電' },
        'guide@example.com',
        '2026-12-09T10:00:00.000Z',
      ).serialized,
    })
    const rSendFailed = makeReservation({
      id: 'R-send-failed',
      shopContactLogs: appendShopContactLog(
        undefined,
        { decision: 'reschedule', channel: 'email', result: 'send_failed', nextAction: '電話へ切替' },
        'guide@example.com',
        '2026-12-09T10:05:00.000Z',
      ).serialized,
    })
    const rContacted = makeReservation({
      id: 'R-contacted',
      shopContactLogs: appendShopContactLog(
        undefined,
        { decision: 'cancel', channel: 'phone', result: 'contacted' },
        'guide@example.com',
        '2026-12-09T10:10:00.000Z',
      ).serialized,
    })

    const summary = summarizeShopContactQueue([rUncontacted, rNoAnswer, rSendFailed, rContacted])
    expect(summary).toEqual({
      uncontactedIds: ['R-uncontacted'],
      followUpIds: ['R-no-answer', 'R-send-failed'],
      contactedIds: ['R-contacted'],
    })
    expect(needsShopContactFollowUp(rNoAnswer)).toBe(true)
    expect(needsShopContactFollowUp(rSendFailed)).toBe(true)
    expect(needsShopContactFollowUp(rContacted)).toBe(false)
    expect(latestShopContactLog(rNoAnswer)?.nextAction).toBe('15時に再架電')
  })

  it('同じ判断区分で連絡済みの予約に対して二重連絡の警告を判定できる', () => {
    const first = appendShopContactLog(
      undefined,
      { decision: 'cancel', channel: 'phone', result: 'no_answer' },
      'staff-a',
      '2026-12-09T10:00:00.000Z',
    )
    expect(hasAlreadyContactedForDecision(first.logs, 'cancel')).toBe(false)

    const second = appendShopContactLog(
      first.serialized,
      { decision: 'cancel', channel: 'phone', result: 'contacted' },
      'staff-b',
      '2026-12-09T11:00:00.000Z',
    )
    expect(hasAlreadyContactedForDecision(second.logs, 'cancel')).toBe(true)
    expect(hasAlreadyContactedForDecision(second.logs, 'reschedule')).toBe(false)
  })

  it('PATCH /api/reservations で連絡記録を追記しても予約ステータスは勝手に変わらず対象予約のみ更新される', async () => {
    const target = makeReservation({ id: 'R-target', status: 'STS-02' })
    const other = makeReservation({ id: 'R-other', status: 'STS-02' })
    storeMock.getReservations.mockResolvedValue([target, other])
    storeMock.updateReservation.mockResolvedValue(undefined)

    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'R-target',
        expectedUpdatedAt: target.updatedAt,
        shopContactLog: {
          decision: 'cancel',
          channel: 'phone',
          result: 'no_answer',
          nextAction: '18時に再架電',
        },
      }),
    })

    const res = await PATCH(req)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    const logs = parseShopContactLogs(body.shopContactLogs)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatchObject({
      staffName: 'guide@example.com',
      decision: 'cancel',
      channel: 'phone',
      result: 'no_answer',
      nextAction: '18時に再架電',
    })
    // 対象予約のみ更新され、status は変更されていない
    expect(storeMock.updateReservation).toHaveBeenCalledTimes(1)
    expect(storeMock.updateReservation.mock.calls[0][0]).toBe('R-target')
    expect(storeMock.updateReservation.mock.calls[0][1].status).toBeUndefined()
  })

  it('PATCH /api/reservations で不正な連絡記録は 400 で拒否する', async () => {
    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'R-target',
        expectedUpdatedAt: '2026-12-09T09:00:00.000Z',
        shopContactLog: {
          decision: 'invalid',
          channel: 'phone',
          result: 'contacted',
        },
      }),
    })
    const res = await PATCH(req)
    expect(res.status).toBe(400)
    expect(storeMock.updateReservation).not.toHaveBeenCalled()
  })

  it('連絡記録が50件上限に達している場合は古い記録を消さず 409 で拒否する', async () => {
    let raw: string | undefined
    for (let i = 0; i < 50; i += 1) {
      raw = appendShopContactLog(
        raw,
        { decision: 'cancel', channel: 'phone', result: i === 0 ? 'contacted' : 'no_answer' },
        'guide@example.com',
        `2026-12-09T10:${String(i).padStart(2, '0')}:00.000Z`,
      ).serialized
    }
    const target = makeReservation({ id: 'R-limit', shopContactLogs: raw })
    storeMock.getReservations.mockResolvedValue([target])

    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'R-limit',
        expectedUpdatedAt: target.updatedAt,
        shopContactLog: { decision: 'cancel', channel: 'phone', result: 'no_answer' },
      }),
    })
    const res = await PATCH(req)
    expect(res.status).toBe(409)
    expect(storeMock.updateReservation).not.toHaveBeenCalled()
  })
})
