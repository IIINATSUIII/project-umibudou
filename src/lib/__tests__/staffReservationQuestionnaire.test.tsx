import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { renderToStaticMarkup } from 'react-dom/server'
import StaffReservationComplete from '@/components/StaffReservationComplete'

const mock = vi.hoisted(() => ({
  createReservation: vi.fn(),
  addReservation: vi.fn(),
  generateReservationId: vi.fn(),
}))

vi.mock('@/lib/dataStore', () => ({
  store: {
    getReservations: vi.fn(),
    addReservation: mock.addReservation,
  },
  USES_SHEETS_STORE: false,
}))
vi.mock('@/lib/session', () => ({
  SESSION_COOKIE: 'odp_session',
  verifySessionToken: async (token: string) =>
    token === 'staff-session' ? { email: 'staff@example.com' } : null,
}))
vi.mock('@/lib/googleFormImport', () => ({
  importGoogleFormBookings: async () => ({ errors: [] }),
}))
vi.mock('@/lib/reservations', () => ({
  createReservation: mock.createReservation,
  generateReservationId: mock.generateReservationId,
  patchReservation: vi.fn(),
  ReservationConflictError: class ReservationConflictError extends Error {},
}))
vi.mock('@/lib/storeLock', () => ({
  StoreBusyError: class StoreBusyError extends Error {},
  withStoreWriteLock: async <T,>(work: () => Promise<T>) => work(),
}))

import { POST } from '@/app/api/reservations/route'

const url = 'http://localhost/api/reservations'
const postJson = (body: unknown, cookie = 'odp_session=staff-session') =>
  new NextRequest(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })

describe('POST /api/reservations — 問診票トークン返却（#142）', () => {
  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', 'test-only-session-secret')
    mock.createReservation.mockReset()
    mock.addReservation.mockReset()
    mock.generateReservationId.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('新規予約フォーム経由の作成で questionnaireToken と有効期限を返す', async () => {
    mock.createReservation.mockResolvedValue({
      id: 'R-20990101-test-uuid',
      questionnaireToken: 'tok_staff_new_123',
      questionnaireTokenExpiresAt: '2099-01-01T15:00:00.000Z',
    })

    const res = await POST(
      postJson({
        guestName: '山田 太郎',
        guestPhone: '090-1234-5678',
        guestEmail: 'taro@example.com',
        diveDate: '2099-01-01',
        timeSlot: 'morning',
        courseId: 'CRS-001',
        guestCount: 2,
        channel: 'phone',
      })
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({
      ok: true,
      id: 'R-20990101-test-uuid',
      questionnaireToken: 'tok_staff_new_123',
      questionnaireTokenExpiresAt: '2099-01-01T15:00:00.000Z',
    })
  })

  it('レガシー形式（時刻指定）の作成でも questionnaireToken と有効期限を返す', async () => {
    mock.generateReservationId.mockResolvedValue('R-20990102-legacy-uuid')
    mock.addReservation.mockImplementation(async (reservation) => reservation)

    const res = await POST(
      postJson({
        diveDate: '2099-01-02',
        time: '09:00',
        courseName: '体験ダイビング',
        guestName: '鈴木 花子',
        guestPhone: '090-9999-8888',
        guestCount: 1,
        channel: 'phone',
      })
    )

    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.id).toBe('R-20990102-legacy-uuid')
    expect(typeof body.questionnaireToken).toBe('string')
    expect(body.questionnaireToken.length).toBeGreaterThan(20)
    expect(body.questionnaireTokenExpiresAt).toBe('2099-01-02T15:00:00.000Z')
  })

  it('未認証リクエストは 401 で拒否される', async () => {
    const res = await POST(postJson({ guestName: '山田 太郎' }, ''))
    expect(res.status).toBe(401)
  })
})

describe('StaffReservationComplete（#142）', () => {
  it('有効な問診トークンがある場合、予約内容・QRコード・問診回答リンク・コピー・一覧戻り導線を表示する', () => {
    const html = renderToStaticMarkup(
      <StaffReservationComplete
        reservation={{
          id: 'R-20990101-abc',
          diveDate: '2099-01-01',
          timeSlotLabel: '午前',
          courseName: '体験ダイビング',
          guestName: '山田 太郎',
          guestCount: 2,
          questionnaireToken: 'tok_valid_123',
          questionnaireTokenExpiresAt: '2099-01-01T15:00:00.000Z',
        }}
        onCreateAnother={() => undefined}
      />
    )

    expect(html).toContain('予約を登録しました')
    expect(html).toContain('R-20990101-abc')
    expect(html).toContain('2099-01-01（午前）')
    expect(html).toContain('体験ダイビング')
    expect(html).toContain('山田 太郎 様（2名）')
    expect(html).toContain('href="/questionnaire/tok_valid_123"')
    expect(html).toContain('問診票を回答する')
    expect(html).toContain('問診URLをコピー')
    expect(html).toContain('<svg')
    expect(html).toContain('href="/reservations"')
    expect(html).toContain('予約一覧へ戻る')
    expect(html).toContain('続けて予約を登録する')
  })

  it('期限切れのトークンでは問診リンクやQRコードを出さず案内文を表示する', () => {
    const html = renderToStaticMarkup(
      <StaffReservationComplete
        reservation={{
          id: 'R-20200101-old',
          diveDate: '2020-01-01',
          timeSlotLabel: '午後',
          courseName: 'ファンダイビング',
          guestName: '過去 太郎',
          guestCount: 1,
          questionnaireToken: 'tok_expired_123',
          questionnaireTokenExpiresAt: '2020-01-01T15:00:00.000Z',
        }}
        onCreateAnother={() => undefined}
      />
    )

    expect(html).not.toContain('href="/questionnaire/tok_expired_123"')
    expect(html).not.toContain('問診票を回答する')
    expect(html).not.toContain('問診URLをコピー')
    expect(html).toContain('有効期限切れ')
    expect(html).toContain('href="/reservations"')
    expect(html).toContain('続けて予約を登録する')
  })
})
