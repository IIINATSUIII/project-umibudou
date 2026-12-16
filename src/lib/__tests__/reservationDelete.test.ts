import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createSessionToken, SESSION_COOKIE } from '@/lib/session'
import { BUILTIN_ROLE_PRESETS, canDeleteReservation } from '@/lib/permissions'

const mocks = vi.hoisted(() => ({
  deleteReservation: vi.fn(),
  getStaffUserById: vi.fn(),
}))

vi.mock('@/lib/dataStore', () => ({
  store: {
    deleteReservation: mocks.deleteReservation,
  },
}))

vi.mock('@/lib/staffAccounts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/staffAccounts')>()
  return {
    ...actual,
    getStaffUserById: mocks.getStaffUserById,
  }
})

import { DELETE as deleteReservationRoute } from '@/app/api/reservations/route'

const SECRET = 'reservation-delete-test-secret-never-use-in-prod'

describe('DELETE /api/reservations — オーナー・店長のみ未紐付け予約を削除可能', () => {
  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', SECRET)
    vi.resetAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('canDeleteReservation はオーナー・店長のみ true、インストラクター・一般スタッフは false', () => {
    const byName = (name: string) => BUILTIN_ROLE_PRESETS.find((r) => r.name === name)!
    expect(canDeleteReservation({ role: 'admin', permissions: byName('オーナー').permissions })).toBe(true)
    expect(canDeleteReservation({ role: 'staff', permissions: byName('店長').permissions })).toBe(true)
    expect(canDeleteReservation({ role: 'staff', permissions: byName('インストラクター').permissions })).toBe(false)
    expect(canDeleteReservation({ role: 'staff', permissions: byName('スタッフ').permissions })).toBe(false)
  })

  it('店長（staff.manage + reservations.write）は未紐付け予約を削除できる（200）', async () => {
    mocks.deleteReservation.mockResolvedValue('deleted')
    const manager = BUILTIN_ROLE_PRESETS.find((r) => r.name === '店長')!
    mocks.getStaffUserById.mockResolvedValue({
      id: 'u-manager',
      email: 'manager@example.com',
      displayName: '店長',
      role: 'staff',
      roleId: manager.id,
      roleName: manager.name,
      roleColor: manager.color,
      permissions: manager.permissions,
      status: 'active',
      sessionVersion: 1,
    })
    const token = await createSessionToken('manager@example.com', {
      userId: 'u-manager',
      role: 'staff',
      sessionVersion: 1,
    })
    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify({ id: 'R-100' }),
    })

    const res = await deleteReservationRoute(req)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(mocks.deleteReservation).toHaveBeenCalledWith('R-100')
  })

  it('一般スタッフ（staff.manage なし）は 403 で拒否され deleteReservation を呼ばない', async () => {
    const staff = BUILTIN_ROLE_PRESETS.find((r) => r.name === 'スタッフ')!
    mocks.getStaffUserById.mockResolvedValue({
      id: 'u-staff',
      email: 'staff@example.com',
      displayName: 'スタッフ',
      role: 'staff',
      roleId: staff.id,
      roleName: staff.name,
      roleColor: staff.color,
      permissions: staff.permissions,
      status: 'active',
      sessionVersion: 1,
    })
    const token = await createSessionToken('staff@example.com', {
      userId: 'u-staff',
      role: 'staff',
      sessionVersion: 1,
    })
    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify({ id: 'R-100' }),
    })

    const res = await deleteReservationRoute(req)
    expect(res.status).toBe(403)
    expect(mocks.deleteReservation).not.toHaveBeenCalled()
  })

  it('問診票または名簿が紐付く予約は 409 を返す', async () => {
    mocks.deleteReservation.mockResolvedValue('has_related_records')
    const token = await createSessionToken('owner@example.com', { role: 'admin' })
    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify({ id: 'R-100' }),
    })

    const res = await deleteReservationRoute(req)
    expect(res.status).toBe(409)
  })

  it('存在しない予約は 404 を返す', async () => {
    mocks.deleteReservation.mockResolvedValue('not_found')
    const token = await createSessionToken('owner@example.com', { role: 'admin' })
    const req = new NextRequest('http://localhost/api/reservations', {
      method: 'DELETE',
      headers: {
        'content-type': 'application/json',
        cookie: `${SESSION_COOKIE}=${token}`,
      },
      body: JSON.stringify({ id: 'R-missing' }),
    })

    const res = await deleteReservationRoute(req)
    expect(res.status).toBe(404)
  })
})
