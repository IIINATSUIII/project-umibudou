/**
 * 公開API（ログイン不要）は、PostgreSQL のように絞り込み読み込みがある保存先では、
 * 全予約・全問診（全顧客の健康情報を含む）を読まない（Issue #207）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const store = vi.hoisted(() => ({
  getReservations: vi.fn(async () => { throw new Error('全予約を読んではいけない') }),
  getQuestionnaires: vi.fn(async () => { throw new Error('全問診を読んではいけない') }),
  getReservationById: vi.fn(async () => undefined),
  getQuestionnaireAccessScope: vi.fn(async () => ({ reservations: [], questionnaires: [] })),
  getQuestionnairesByReservationId: vi.fn(async () => []),
  getQuestionnaireBySubmissionId: vi.fn(async () => undefined),
}))
vi.mock('@/lib/dataStore', () => ({
  store,
  USE_POSTGRES: true,
  DataStoreError: class DataStoreError extends Error { code = '' },
}))

import * as publicQuestionnaires from '@/app/api/public/questionnaires/route'
import * as draft from '@/app/api/public/questionnaires/draft/route'
import * as checkinQr from '@/app/api/public/checkin-qr/route'
import * as cancellation from '@/app/api/public/cancellation-requests/route'

const TOKEN = 'unknown-token-with-enough-length-1234567890'
const post = (url: string, body: unknown) => new NextRequest(`http://localhost${url}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

afterEach(() => vi.clearAllMocks())

describe('公開APIは全件を読まない', () => {
  it.each([
    ['問診の状態（GET）', () => publicQuestionnaires.GET(new NextRequest(`http://localhost/api/public/questionnaires?accessToken=${TOKEN}`))],
    ['問診の提出（POST）', () => publicQuestionnaires.POST(post('/api/public/questionnaires', { accessToken: TOKEN, submissionId: '0b8e0f3e-6c8a-4f3b-9d2a-3f6d5e7c8a91' }))],
    ['問診の下書き', () => draft.POST(post('/api/public/questionnaires/draft', { action: 'save', accessToken: TOKEN }))],
    ['受付QR（確認コードだけ）', () => checkinQr.POST(post('/api/public/checkin-qr', { reservationToken: TOKEN }))],
    ['受付QR（予約番号あり）', () => checkinQr.POST(post('/api/public/checkin-qr', { reservationId: 'R-1', reservationToken: TOKEN }))],
    ['キャンセル申請', () => cancellation.POST(post('/api/public/cancellation-requests', { action: 'status', reservationId: 'R-1', reservationToken: TOKEN }))],
  ])('%s', async (_, call) => {
    const response = await call()
    expect(response.status).toBe(404)
    expect(store.getReservations).not.toHaveBeenCalled()
    expect(store.getQuestionnaires).not.toHaveBeenCalled()
  })
})
