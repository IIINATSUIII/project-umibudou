import type { ReactNode } from 'react'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
    if (token === 'legacy-writer-session') {
      return { email: 'writer@example.com' }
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
import {
  PATCH as patchReservationRoute,
  POST as postReservation,
} from '@/app/api/reservations/route'
import { getAssignableStaffById, listAssignableStaff } from '@/lib/staffAccounts'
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

  it('POST /api/reservations で 51 文字以上の staffId を送ると DB 参照前に文字数超過エラーを返す', async () => {
    mock.query.mockResolvedValueOnce({ rows: [makeStaffRow()] })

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
        staffId: 'a'.repeat(51),
      }),
    })

    const res = await postReservation(req)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'VALIDATION_ERROR',
      message: '入力内容を確認してください',
      fields: {
        staffId: '担当スタッフIDは50文字以内で入力してください',
      },
    })
    // セッション検証の1回のみで、getAssignableStaffById のクエリは発行されない
    expect(mock.query).toHaveBeenCalledTimes(1)
    expect(mock.addReservation).not.toHaveBeenCalled()
  })

  it('POST /api/reservations のレガシー経路でも無効な staffId を拒否し、有効な ID は氏名を解決する', async () => {
    mock.query
      .mockResolvedValueOnce({ rows: [makeStaffRow()] })
      .mockResolvedValueOnce({ rows: [] })

    const invalidReq = new NextRequest('http://localhost/api/reservations', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'odp_session=writer-session',
      },
      body: JSON.stringify({
        date: '2099-01-01',
        time: '09:00',
        course: '体験ダイビング',
        guestName: '旧形式 太郎',
        guestCount: 1,
        phone: '090-1234-5678',
        staffId: 'STF-001',
      }),
    })

    const invalidRes = await postReservation(invalidReq)
    expect(invalidRes.status).toBe(400)
    expect(mock.addReservation).not.toHaveBeenCalled()

    mock.query
      .mockResolvedValueOnce({ rows: [makeStaffRow()] })
      .mockResolvedValueOnce({ rows: [{ id: 'STU-HANAKO', display_name: '担当 花子' }] })

    let savedLegacy: Reservation | undefined
    mock.addReservation.mockImplementation(async (reservation: Reservation) => {
      savedLegacy = reservation
      return reservation
    })

    const validReq = new NextRequest('http://localhost/api/reservations', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: 'odp_session=writer-session',
      },
      body: JSON.stringify({
        date: '2099-01-01',
        time: '09:00',
        course: '体験ダイビング',
        guestName: '旧形式 花子',
        guestCount: 1,
        phone: '090-1234-5678',
        staffId: 'STU-HANAKO',
        staffName: '偽装 氏名',
      }),
    })

    const validRes = await postReservation(validReq)
    expect(validRes.status).toBe(200)
    expect(savedLegacy?.staffId).toBe('STU-HANAKO')
    expect(savedLegacy?.staffName).toBe('担当 花子')
  })

  it('PATCH /api/reservations で承認済み有効スタッフ ID を指定すると staffId と staffName が更新される', async () => {
    mock.query
      .mockResolvedValueOnce({ rows: [makeStaffRow()] })
      .mockResolvedValueOnce({ rows: [{ id: 'STU-HANAKO', display_name: '担当 花子' }] })
    mock.getReservations.mockResolvedValue([
      {
        id: 'R-20990101-1',
        updatedAt: '2026-10-01T00:00:00.000Z',
        diveDate: '2099-01-01',
        guestName: '山田 太郎',
        guestPhone: '090-1234-5678',
        guestCount: 1,
        timeSlot: 'morning',
        courseName: '体験ダイビング',
        status: 'STS-03',
        channel: 'phone',
      },
    ])
    mock.updateReservation.mockResolvedValue(undefined)

    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: 'odp_session=writer-session',
      },
      body: JSON.stringify({
        id: 'R-20990101-1',
        expectedUpdatedAt: '2026-10-01T00:00:00.000Z',
        staffId: 'STU-HANAKO',
      }),
    })

    const res = await patchReservationRoute(req)
    expect(res.status).toBe(200)
    expect(mock.updateReservation).toHaveBeenCalledWith(
      'R-20990101-1',
      expect.objectContaining({
        staffId: 'STU-HANAKO',
        staffName: '担当 花子',
      }),
      '2026-10-01T00:00:00.000Z',
    )
  })

  it('PATCH /api/reservations で staffId を空文字にすると DB 参照なしで担当スタッフを解除できる', async () => {
    mock.query.mockResolvedValueOnce({ rows: [makeStaffRow()] })
    mock.getReservations.mockResolvedValue([
      {
        id: 'R-20990101-1',
        updatedAt: '2026-10-01T00:00:00.000Z',
        diveDate: '2099-01-01',
        guestName: '山田 太郎',
        guestPhone: '090-1234-5678',
        guestCount: 1,
        timeSlot: 'morning',
        courseName: '体験ダイビング',
        status: 'STS-03',
        channel: 'phone',
        staffId: 'STU-HANAKO',
        staffName: '担当 花子',
      },
    ])
    mock.updateReservation.mockResolvedValue(undefined)

    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: 'odp_session=writer-session',
      },
      body: JSON.stringify({
        id: 'R-20990101-1',
        expectedUpdatedAt: '2026-10-01T00:00:00.000Z',
        staffId: '   ',
      }),
    })

    const res = await patchReservationRoute(req)
    expect(res.status).toBe(200)
    expect(mock.query).toHaveBeenCalledTimes(1)
    expect(mock.updateReservation).toHaveBeenCalledWith(
      'R-20990101-1',
      expect.objectContaining({
        staffId: '',
        staffName: '',
      }),
      '2026-10-01T00:00:00.000Z',
    )
  })

  it('PATCH /api/reservations で無効・停止中のスタッフ ID は 400 で拒否する', async () => {
    mock.query
      .mockResolvedValueOnce({ rows: [makeStaffRow()] })
      .mockResolvedValueOnce({ rows: [] })

    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: 'odp_session=writer-session',
      },
      body: JSON.stringify({
        id: 'R-20990101-1',
        expectedUpdatedAt: '2026-10-01T00:00:00.000Z',
        staffId: 'STF-001',
      }),
    })

    const res = await patchReservationRoute(req)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: '担当スタッフが不正です' })
    expect(mock.updateReservation).not.toHaveBeenCalled()
  })

  it('本番で DATABASE_URL 未設定のとき GET / POST / PATCH は 503 AUTH_UNAVAILABLE を返す', async () => {
    vi.stubEnv('DATABASE_URL', '')
    vi.stubEnv('NODE_ENV', 'production')

    const getRes = await getReservationStaff(
      new NextRequest('http://localhost/api/reservations/staff', {
        method: 'GET',
        headers: { cookie: 'odp_session=legacy-writer-session' },
      }),
    )
    expect(getRes.status).toBe(503)
    expect(getRes.headers.get('cache-control')).toBe('no-store')
    expect(await getRes.json()).toEqual({ error: 'AUTH_UNAVAILABLE' })

    const postRes = await postReservation(
      new NextRequest('http://localhost/api/reservations', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: 'odp_session=legacy-writer-session',
        },
        body: JSON.stringify({
          guestName: '山田 太郎',
          guestPhone: '090-1234-5678',
          guestEmail: 'taro@example.com',
          diveDate: '2099-01-01',
          timeSlot: 'morning',
          courseId: 'CRS-001',
          guestCount: 1,
          channel: 'phone',
          staffId: 'STU-HANAKO',
        }),
      }),
    )
    expect(postRes.status).toBe(503)
    expect(postRes.headers.get('cache-control')).toBe('no-store')
    expect(await postRes.json()).toEqual({ error: 'AUTH_UNAVAILABLE' })

    const patchRes = await patchReservationRoute(
      new NextRequest('http://localhost/api/reservations', {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          cookie: 'odp_session=legacy-writer-session',
        },
        body: JSON.stringify({
          id: 'R-20990101-1',
          expectedUpdatedAt: '2026-10-01T00:00:00.000Z',
          staffId: 'STU-HANAKO',
        }),
      }),
    )
    expect(patchRes.status).toBe(503)
    expect(patchRes.headers.get('cache-control')).toBe('no-store')
    expect(await patchRes.json()).toEqual({ error: 'AUTH_UNAVAILABLE' })
  })

  it('ローカル JSON 認証経路では active アカウントのみを返し suspended を除外する', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'odp-assignable-staff-'))
    try {
      vi.stubEnv('DATABASE_URL', '')
      vi.stubEnv('NODE_ENV', 'test')
      vi.stubEnv('LOCAL_DATA_DIR', tmpDir)

      await fs.writeFile(
        path.join(tmpDir, 'staff-users.json'),
        JSON.stringify([
          {
            id: 'STU-LOCAL-2',
            email: 'b@example.com',
            displayName: '沖縄 次郎',
            passwordHash: 'hash',
            role: 'staff',
            status: 'active',
            sessionVersion: 1,
            lastLoginAt: null,
          },
          {
            id: 'STU-LOCAL-1',
            email: 'a@example.com',
            displayName: '担当 花子',
            passwordHash: 'hash',
            role: 'admin',
            status: 'active',
            sessionVersion: 1,
            lastLoginAt: null,
          },
          {
            id: 'STU-LOCAL-SUSPENDED',
            email: 'c@example.com',
            displayName: '停止 スタッフ',
            passwordHash: 'hash',
            role: 'staff',
            status: 'suspended',
            sessionVersion: 1,
            lastLoginAt: null,
          },
        ]),
        'utf8',
      )

      const list = await listAssignableStaff()
      expect(list).toHaveLength(2)
      expect(list).toEqual(expect.arrayContaining([
        { id: 'STU-LOCAL-2', displayName: '沖縄 次郎' },
        { id: 'STU-LOCAL-1', displayName: '担当 花子' },
      ]))
      expect(await getAssignableStaffById('STU-LOCAL-1')).toEqual({
        id: 'STU-LOCAL-1',
        displayName: '担当 花子',
      })
      expect(await getAssignableStaffById('STU-LOCAL-SUSPENDED')).toBeNull()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
