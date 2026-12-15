import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { renderToStaticMarkup } from 'react-dom/server'
import StaffReservationComplete from '@/components/StaffReservationComplete'

const mock = vi.hoisted(() => ({
  createReservation: vi.fn(),
  addReservation: vi.fn(),
  generateReservationId: vi.fn(),
  getStaffUserById: vi.fn(),
}))

vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value, size }: { value: string; size?: number }) => (
    <svg data-testid="questionnaire-qr" data-value={value} width={size} />
  ),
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
  verifySessionToken: async (token: string) => {
    if (token === 'staff-session') return { email: 'staff@example.com' }
    if (token === 'readonly-session') {
      return { email: 'readonly@example.com', userId: 'U-RO', sessionVersion: 1 }
    }
    return null
  },
}))
vi.mock('@/lib/staffAccounts', () => ({
  getStaffUserById: mock.getStaffUserById,
  getAssignableStaffById: vi.fn().mockResolvedValue(null),
  StaffAuthDatabaseError: class StaffAuthDatabaseError extends Error {},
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
    mock.getStaffUserById.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('新規予約フォーム経由の有効な予約作成で questionnaireToken と有効期限を返す', async () => {
    mock.createReservation.mockResolvedValue({
      id: 'R-20990101-test-uuid',
      diveDate: '2099-01-01',
      status: 'STS-03',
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

  it('新規予約フォーム経由でも 過去日の予約 ではトークンを返さない', async () => {
    mock.createReservation.mockResolvedValue({
      id: 'R-excluded-uuid',
      diveDate: '2020-01-01',
      status: 'STS-03',
      questionnaireToken: 'tok_should_not_expose',
      questionnaireTokenExpiresAt: '2020-01-01T15:00:00.000Z',
    })

    const res = await POST(
      postJson({
        guestName: '山田 太郎',
        guestPhone: '090-1234-5678',
        guestEmail: 'taro@example.com',
        diveDate: '2020-01-01',
        timeSlot: 'morning',
        courseId: 'CRS-001',
        guestCount: 2,
        channel: 'phone',
        status: 'STS-03',
      })
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({
      ok: true,
      id: 'R-excluded-uuid',
    })
  })

  it.each([
    ['STS-04 キャンセル', 'STS-04'],
    ['STS-05 実施済', 'STS-05'],
    ['STS-06 返金済', 'STS-06'],
  ])(
    '新規予約フォーム経由で %s を指定すると 400 で拒否される（#187）',
    async (_label, status) => {
      const res = await POST(
        postJson({
          guestName: '送信 七郎',
          guestPhone: '090-0000-0307',
          guestEmail: 'r7@example.com',
          diveDate: '2099-01-01',
          timeSlot: 'morning',
          courseId: 'CRS-001',
          guestCount: 1,
          channel: 'phone',
          status,
        })
      )

      expect(res.status).toBe(400)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(await res.json()).toEqual({
        error: 'VALIDATION_ERROR',
        message: '入力内容を確認してください',
        fields: { status: '予約ステータスが不正です' },
      })
      expect(mock.createReservation).not.toHaveBeenCalled()
    }
  )

  it('レガシー形式（時刻指定）の作成でも no-store で保存値と一致するトークンを返す', async () => {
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
    expect(res.headers.get('cache-control')).toBe('no-store')
    const savedArg = mock.addReservation.mock.calls[0]?.[0]
    const body = await res.json()
    expect(body).toEqual({
      ok: true,
      id: 'R-20990102-legacy-uuid',
      questionnaireToken: savedArg.questionnaireToken,
      questionnaireTokenExpiresAt: '2099-01-02T15:00:00.000Z',
    })
    expect(body.questionnaireToken.length).toBeGreaterThan(20)
  })

  it('レガシー形式でもキャンセルステータスは 400 で拒否される（#187）', async () => {
    const res = await POST(
      postJson({
        diveDate: '2099-01-02',
        time: '09:00',
        courseName: '体験ダイビング',
        guestName: '鈴木 花子',
        guestPhone: '090-9999-8888',
        guestCount: 1,
        channel: 'phone',
        status: 'cancelled',
      })
    )

    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: '予約ステータスが不正です',
    })
    expect(mock.addReservation).not.toHaveBeenCalled()
  })

  it('未認証リクエストは 401 で拒否され保存処理は呼ばれない', async () => {
    const res = await POST(postJson({ guestName: '山田 太郎' }, ''))
    expect(res.status).toBe(401)
    expect(mock.createReservation).not.toHaveBeenCalled()
    expect(mock.addReservation).not.toHaveBeenCalled()
  })

  it('認証済みでも reservations.write 権限がなければ 403 で拒否される', async () => {
    mock.getStaffUserById.mockResolvedValue({
      id: 'U-RO',
      email: 'readonly@example.com',
      displayName: '閲覧スタッフ',
      role: 'staff',
      status: 'active',
      sessionVersion: 1,
      permissions: ['reservations.read'],
    })

    const res = await POST(
      postJson({ guestName: '山田 太郎' }, 'odp_session=readonly-session')
    )

    expect(res.status).toBe(403)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(mock.createReservation).not.toHaveBeenCalled()
    expect(mock.addReservation).not.toHaveBeenCalled()
  })
})

describe('StaffReservationComplete（#142）', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('有効な問診トークンと origin がある場合、予約内容・QRコード・問診回答リンク・コピー・一覧戻り導線を表示する', () => {
    const html = renderToStaticMarkup(
      <StaffReservationComplete
        origin="https://example.com"
        reservation={{
          id: 'R-20990101-abc',
          diveDate: '2099-01-01',
          timeSlotLabel: '午前',
          courseName: '体験ダイビング',
          guestName: '山田 太郎',
          guestCount: 2,
          questionnaireToken: 'tok+a/b?c#d',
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
    expect(html).toContain('href="/questionnaire/tok%2Ba%2Fb%3Fc%23d"')
    expect(html).toContain('問診票を回答する')
    expect(html).toContain('問診URLをコピー')
    expect(html).toContain('data-testid="questionnaire-qr"')
    expect(html).toContain('data-value="https://example.com/questionnaire/tok%2Ba%2Fb%3Fc%23d"')
    expect(html).toContain('href="/reservations"')
    expect(html).toContain('予約一覧へ戻る')
    expect(html).toContain('続けて予約を登録する')
  })

  it('SSR など origin 未確定時は相対パスの QR コードを描画せずコピーボタンを無効にする', () => {
    const html = renderToStaticMarkup(
      <StaffReservationComplete
        reservation={{
          id: 'R-20990101-ssr',
          diveDate: '2099-01-01',
          timeSlotLabel: '午前',
          courseName: '体験ダイビング',
          guestName: '山田 太郎',
          guestCount: 1,
          questionnaireToken: 'tok_ssr_123',
          questionnaireTokenExpiresAt: '2099-01-01T15:00:00.000Z',
        }}
        onCreateAnother={() => undefined}
      />
    )

    expect(html).toContain('href="/questionnaire/tok_ssr_123"')
    expect(html).not.toContain('data-testid="questionnaire-qr"')
    expect(html).toContain('disabled=""')
  })

  it('過去日（ダイブ日超過）では問診リンクやQRコードを出さず、再発行を促さない期限切れ案内を表示する', () => {
    const html = renderToStaticMarkup(
      <StaffReservationComplete
        origin="https://example.com"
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
    expect(html).not.toContain('data-testid="questionnaire-qr"')
    expect(html).toContain('ダイブ日を過ぎているため、問診票URLは有効期限切れです。')
    expect(html).not.toContain('再発行')
    expect(html).toContain('href="/reservations"')
    expect(html).toContain('続けて予約を登録する')
  })

  it.each([
    ['未発行', undefined, undefined],
    ['不正な期限文字列', 'tok_invalid_date', 'not-a-date'],
    ['期限と同時刻（境界値）', 'tok_boundary', '2099-01-01T15:00:00.000Z'],
  ])('%sでは問診リンクやQRコードを出さず案内文を表示する', (_label, token, expiresAt) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2099-01-01T15:00:00.000Z'))

    const html = renderToStaticMarkup(
      <StaffReservationComplete
        origin="https://example.com"
        reservation={{
          id: 'R-20990102-edge',
          diveDate: '2099-01-02',
          timeSlotLabel: '午前',
          courseName: '体験ダイビング',
          guestName: '境界 太郎',
          guestCount: 1,
          questionnaireToken: token,
          questionnaireTokenExpiresAt: expiresAt,
        }}
        onCreateAnother={() => undefined}
      />
    )

    expect(html).not.toContain('問診票を回答する')
    expect(html).not.toContain('問診URLをコピー')
    expect(html).not.toContain('data-testid="questionnaire-qr"')
    expect(html).toContain('未発行または利用できない状態')
  })
})
