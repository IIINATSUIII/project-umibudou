import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Reservation } from '@/types'

const mock = vi.hoisted(() => ({
  query: vi.fn(),
  addReservation: vi.fn(),
  getReservations: vi.fn(),
  updateReservation: vi.fn(),
  getStaffUserById: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  query: mock.query,
  withTransaction: vi.fn(),
}))

vi.mock('@/lib/dataStore', () => ({
  store: {
    getReservations: mock.getReservations,
    addReservation: mock.addReservation,
    updateReservation: mock.updateReservation,
  },
  USES_SHEETS_STORE: false,
}))

vi.mock('@/lib/storeLock', () => ({
  StoreBusyError: class StoreBusyError extends Error {},
  withStoreWriteLock: async <T,>(work: () => Promise<T>) => work(),
}))

vi.mock('@/lib/googleFormImport', () => ({
  importGoogleFormBookings: async () => ({ errors: [] }),
}))

vi.mock('@/lib/session', () => ({
  SESSION_COOKIE: 'odp_session',
  verifySessionToken: async (token: string) => {
    if (token === 'writer-session') {
      return { email: 'writer@example.com', userId: 'STU-WRITER', sessionVersion: 1 }
    }
    if (token === 'readonly-session') {
      return { email: 'readonly@example.com', userId: 'STU-RO', sessionVersion: 1 }
    }
    return null
  },
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  usePathname: () => '/reservations/new',
}))

const mockStaffUser = {
  email: 'writer@example.com',
  displayName: '予約スタッフ',
  role: 'staff' as const,
  permissions: ['reservations.read', 'reservations.write'],
}

vi.mock('@/lib/authContext', () => ({
  useAuth: () => mockStaffUser,
  useAuthUser: () => mockStaffUser,
}))

vi.mock('@/components/AppShell', () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

import { GET as getReservationStaff } from '@/app/api/reservations/staff/route'
import { POST as postReservation } from '@/app/api/reservations/route'
import NewReservationPage from '@/app/reservations/new/page'

function makeStaffRow(overrides: Partial<{
  id: string
  email: string
  display_name: string
  role: 'admin' | 'staff'
  role_permissions: string[]
  status: 'active' | 'suspended'
  session_version: number
}> = {}) {
  return {
    id: overrides.id ?? 'STU-WRITER',
    email: overrides.email ?? 'writer@example.com',
    display_name: overrides.display_name ?? '予約スタッフ',
    password_hash: 'hash',
    role: overrides.role ?? 'staff',
    role_id: 'role-staff',
    role_name: 'スタッフ',
    role_color: '#64748b',
    role_permissions: overrides.role_permissions ?? ['reservations.read', 'reservations.write'],
    role_is_admin: false,
    requested_role_id: null,
    requested_role_name: null,
    requested_role_color: null,
    status: overrides.status ?? 'active',
    session_version: overrides.session_version ?? 1,
    last_login_at: null,
  }
}

describe('担当スタッフのアカウント連携（#186）', () => {
  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', 'test-only-session-secret')
    vi.stubEnv('DATABASE_URL', 'postgres://test:test@127.0.0.1:5432/test')
    vi.stubEnv('NODE_ENV', 'test')
    mock.query.mockReset()
    mock.addReservation.mockReset()
    mock.getReservations.mockReset().mockResolvedValue([])
    mock.updateReservation.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('GET /api/reservations/staff は未認証を 401 で拒否する', async () => {
    const req = new NextRequest('http://localhost/api/reservations/staff', { method: 'GET' })
    const res = await getReservationStaff(req)
    expect(res.status).toBe(401)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(mock.query).not.toHaveBeenCalled()
  })

  it('GET /api/reservations/staff は reservations.write がないスタッフを 403 で拒否する', async () => {
    mock.query.mockResolvedValueOnce({
      rows: [makeStaffRow({ id: 'STU-RO', email: 'readonly@example.com', role_permissions: ['reservations.read'] })],
    })
    const req = new NextRequest('http://localhost/api/reservations/staff', {
      method: 'GET',
      headers: { cookie: 'odp_session=readonly-session' },
    })
    const res = await getReservationStaff(req)
    expect(res.status).toBe(403)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('GET /api/reservations/staff は reservations.write 権限で承認済み有効スタッフの ID と氏名のみを返す', async () => {
    mock.query
      .mockResolvedValueOnce({ rows: [makeStaffRow()] })
      .mockResolvedValueOnce({
        rows: [
          { id: 'STU-001', display_name: '担当 花子' },
          { id: 'STU-002', display_name: '沖縄 太郎' },
        ],
      })

    const req = new NextRequest('http://localhost/api/reservations/staff', {
      method: 'GET',
      headers: { cookie: 'odp_session=writer-session' },
    })
    const res = await getReservationStaff(req)

    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body).toEqual({
      staff: [
        { id: 'STU-001', displayName: '担当 花子' },
        { id: 'STU-002', displayName: '沖縄 太郎' },
      ],
    })
    for (const item of body.staff) {
      expect(Object.keys(item).sort()).toEqual(['displayName', 'id'])
    }
    expect(mock.query.mock.calls[1][0]).toContain("status = 'active'")
  })

  it('POST /api/reservations で承認済み有効スタッフの ID を指定するとアカウント ID と氏名が保存される', async () => {
    mock.query
      .mockResolvedValueOnce({ rows: [makeStaffRow()] })
      .mockResolvedValueOnce({ rows: [{ id: 'STU-HANAKO', display_name: '担当 花子' }] })

    let savedReservation: Reservation | undefined
    mock.addReservation.mockImplementation(async (reservation: Reservation) => {
      savedReservation = reservation
      return reservation
    })

    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'odp_session=writer-session',
      },
      body: JSON.stringify({
        guestName: '山田 太郎',
        guestPhone: '090-1234-5678',
        guestEmail: 'taro@example.com',
        diveDate: '2099-01-01',
        timeSlot: 'morning',
        courseId: 'CRS-001',
        guestCount: 2,
        channel: 'phone',
        staffId: 'STU-HANAKO',
      }),
    })

    const res = await postReservation(req)
    expect(res.status).toBe(200)
    expect(savedReservation?.staffId).toBe('STU-HANAKO')
    expect(savedReservation?.staffName).toBe('担当 花子')
  })

  it('POST /api/reservations で承認待ち・停止中や存在しないスタッフID（固定マスタ STF-001 含む）を拒否する', async () => {
    mock.query
      .mockResolvedValueOnce({ rows: [makeStaffRow()] })
      .mockResolvedValueOnce({ rows: [] })

    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'odp_session=writer-session',
      },
      body: JSON.stringify({
        guestName: '山田 太郎',
        guestPhone: '090-1234-5678',
        guestEmail: 'taro@example.com',
        diveDate: '2099-01-01',
        timeSlot: 'morning',
        courseId: 'CRS-001',
        guestCount: 2,
        channel: 'phone',
        staffId: 'STF-001',
      }),
    })

    const res = await postReservation(req)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'VALIDATION_ERROR',
      message: '入力内容を確認してください',
      fields: {
        staffId: '担当スタッフが不正です',
      },
    })
    expect(mock.addReservation).not.toHaveBeenCalled()
  })

  it('新規予約登録フォームの担当スタッフ欄に固定マスタ（STF-001 / STF-002）が表示されない', () => {
    const html = renderToStaticMarkup(<NewReservationPage />)
    const selectMatch = html.match(/<select[^>]*id="staffId"[^>]*>([\s\S]*?)<\/select>/)
    expect(selectMatch).not.toBeNull()
    expect(selectMatch![1]).toContain('指定なし')
    expect(selectMatch![1]).not.toContain('STF-001')
    expect(selectMatch![1]).not.toContain('STF-002')
    expect(selectMatch![1]).not.toContain('外間 健')
    expect(selectMatch![1]).not.toContain('知念 美咲')
  })
})
