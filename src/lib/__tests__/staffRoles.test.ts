import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import {
  ALL_PERMISSIONS,
  hasAnyPermission,
  hasPermission,
  normalizePermissions,
} from '@/lib/permissions'
import { createSessionToken, SESSION_COOKIE } from '@/lib/session'

const mocks = vi.hoisted(() => ({
  listStaffRoles: vi.fn(),
  createStaffRole: vi.fn(),
  updateStaffRole: vi.fn(),
  deleteStaffRole: vi.fn(),
  getStaffUserById: vi.fn(),
  hasStaffDatabase: vi.fn(() => true),
}))

vi.mock('@/lib/staffRoles', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/staffRoles')>(),
  listStaffRoles: mocks.listStaffRoles,
  createStaffRole: mocks.createStaffRole,
  updateStaffRole: mocks.updateStaffRole,
  deleteStaffRole: mocks.deleteStaffRole,
}))

vi.mock('@/lib/staffAccounts', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/staffAccounts')>(),
  getStaffUserById: mocks.getStaffUserById,
  hasStaffDatabase: mocks.hasStaffDatabase,
}))

import { GET, POST, PATCH, DELETE } from '@/app/api/auth/roles/route'
import { requirePermission } from '@/lib/staffAuth'
import {
  DuplicateRoleNameError,
  RoleInUseError,
  RoleNotFoundError,
  SystemRoleProtectedError,
} from '@/lib/staffRoles'

const SECRET = 'roles-test-secret-never-use-in-production'

async function authedRequest(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  userId: string,
  role: 'admin' | 'staff',
  body?: unknown,
) {
  const token = await createSessionToken(`${userId}@example.com`, {
    userId,
    role,
    sessionVersion: 1,
  })
  return new NextRequest('http://localhost/api/auth/roles', {
    method,
    headers: {
      'content-type': 'application/json',
      cookie: `${SESSION_COOKIE}=${token}`,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

beforeEach(() => {
  vi.stubEnv('SESSION_SECRET', SECRET)
  vi.stubEnv('DATABASE_URL', 'postgres://localhost/test')
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  mocks.listStaffRoles.mockReset().mockResolvedValue([])
  mocks.createStaffRole.mockReset()
  mocks.updateStaffRole.mockReset()
  mocks.deleteStaffRole.mockReset()
  mocks.hasStaffDatabase.mockReset().mockReturnValue(true)
  mocks.getStaffUserById.mockReset().mockImplementation(async (id: string) => {
    if (id === 'STU-owner') {
      return {
        id: 'STU-owner',
        email: 'owner@example.com',
        displayName: 'オーナー',
        role: 'admin',
        roleId: 'role_owner',
        roleName: 'オーナー',
        roleColor: '#d97706',
        permissions: [...ALL_PERMISSIONS],
        requestedRoleId: null,
        requestedRoleName: null,
        requestedRoleColor: null,
        status: 'active',
        sessionVersion: 1,
        lastLoginAt: null,
      }
    }
    if (id === 'STU-instructor') {
      return {
        id: 'STU-instructor',
        email: 'inst@example.com',
        displayName: 'インストラクター',
        role: 'staff',
        roleId: 'role_instructor',
        roleName: 'インストラクター',
        roleColor: '#059669',
        permissions: ['reservations.read', 'customers.read', 'questionnaires.read', 'roster.read'],
        requestedRoleId: null,
        requestedRoleName: null,
        requestedRoleColor: null,
        status: 'active',
        sessionVersion: 1,
        lastLoginAt: null,
      }
    }
    if (id === 'STU-manager') {
      return {
        id: 'STU-manager',
        email: 'mgr@example.com',
        displayName: '店長',
        role: 'staff',
        roleId: 'role_manager',
        roleName: '店長',
        roleColor: '#0284c7',
        permissions: ['reservations.read', 'reservations.write', 'staff.manage'],
        requestedRoleId: null,
        requestedRoleName: null,
        requestedRoleColor: null,
        status: 'active',
        sessionVersion: 1,
        lastLoginAt: null,
      }
    }
    return null
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('権限ヘルパー（permissions.ts）', () => {
  it('未知の権限キーを除外し重複を除去する', () => {
    expect(normalizePermissions(['reservations.read', 'unknown.perm', 'reservations.read', 'roster.write'])).toEqual([
      'reservations.read',
      'roster.write',
    ])
  })

  it('hasPermission / hasAnyPermission がロール権限を正しく評価する', () => {
    const instructor = { role: 'staff' as const, permissions: ['reservations.read', 'roster.read'] as const }
    expect(hasPermission(instructor, 'reservations.read')).toBe(true)
    expect(hasPermission(instructor, 'reservations.write')).toBe(false)
    expect(hasAnyPermission(instructor, ['staff.manage', 'roster.read'])).toBe(true)
    expect(hasAnyPermission(instructor, ['staff.manage', 'roles.manage'])).toBe(false)
    expect(hasPermission(null, 'reservations.read')).toBe(false)
  })
})

describe('サーバーサイド権限ガード（requirePermission）', () => {
  it('DBユーザーのロールに付与された権限のみ許可し、未付与は403を返す', async () => {
    const req = await authedRequest('GET', 'STU-instructor', 'staff')
    const canRead = await requirePermission(req, 'reservations.read')
    const canWrite = await requirePermission(req, 'reservations.write')

    expect(canRead.ok).toBe(true)
    expect(canWrite.ok).toBe(false)
    if (!canWrite.ok) expect(canWrite.response.status).toBe(403)
  })
})

describe('/api/auth/roles — 役職CRUD API', () => {
  it('GET: オーナーとスタッフ管理権限を持つ店長は閲覧でき、権限のないインストラクターは403', async () => {
    mocks.listStaffRoles.mockResolvedValue([{ id: 'role_owner', name: 'オーナー' }])

    const ownerRes = await GET(await authedRequest('GET', 'STU-owner', 'admin'))
    const managerRes = await GET(await authedRequest('GET', 'STU-manager', 'staff'))
    const instRes = await GET(await authedRequest('GET', 'STU-instructor', 'staff'))

    expect(ownerRes.status).toBe(200)
    expect(managerRes.status).toBe(200)
    expect(instRes.status).toBe(403)
  })

  it('POST: オーナーのみカスタム役職を作成でき、重複名は409・非オーナーは403', async () => {
    const created = {
      id: 'role_custom',
      name: 'アルバイト',
      description: '受付補助',
      color: '#7c3aed',
      permissions: ['reservations.read'],
      isSystem: false,
      isAdmin: false,
      sortOrder: 100,
      memberCount: 0,
    }
    mocks.createStaffRole.mockResolvedValueOnce(created)

    const res = await POST(await authedRequest('POST', 'STU-owner', 'admin', {
      name: 'アルバイト',
      description: '受付補助',
      color: '#7c3aed',
      permissions: ['reservations.read', 'invalid.key'],
    }))
    expect(res.status).toBe(201)
    expect(mocks.createStaffRole).toHaveBeenCalledWith({
      name: 'アルバイト',
      description: '受付補助',
      color: '#7c3aed',
      permissions: ['reservations.read'],
    })

    const forbidden = await POST(await authedRequest('POST', 'STU-manager', 'staff', {
      name: '不正ロール',
      permissions: ['reservations.read'],
    }))
    expect(forbidden.status).toBe(403)

    mocks.createStaffRole.mockRejectedValueOnce(new DuplicateRoleNameError())
    const dup = await POST(await authedRequest('POST', 'STU-owner', 'admin', {
      name: 'アルバイト',
      permissions: [],
    }))
    expect(dup.status).toBe(409)
  })

  it('PATCH: 役職の更新と404/400ハンドリング', async () => {
    mocks.updateStaffRole.mockResolvedValueOnce({ id: 'role_custom', name: 'ガイド' })
    const ok = await PATCH(await authedRequest('PATCH', 'STU-owner', 'admin', {
      id: 'role_custom',
      name: 'ガイド',
      permissions: ['reservations.read', 'roster.write'],
    }))
    expect(ok.status).toBe(200)

    const badColor = await PATCH(await authedRequest('PATCH', 'STU-owner', 'admin', {
      id: 'role_custom',
      color: 'not-a-hex',
    }))
    expect(badColor.status).toBe(400)

    mocks.updateStaffRole.mockRejectedValueOnce(new RoleNotFoundError())
    const missing = await PATCH(await authedRequest('PATCH', 'STU-owner', 'admin', {
      id: 'role_missing',
      name: 'ガイド',
    }))
    expect(missing.status).toBe(404)
  })

  it('DELETE: システム役職の保護と使用中ロールの409エラー', async () => {
    mocks.deleteStaffRole.mockRejectedValueOnce(new SystemRoleProtectedError())
    const sysRes = await DELETE(await authedRequest('DELETE', 'STU-owner', 'admin', { id: 'role_owner' }))
    expect(sysRes.status).toBe(409)

    mocks.deleteStaffRole.mockRejectedValueOnce(new RoleInUseError())
    const inUseRes = await DELETE(await authedRequest('DELETE', 'STU-owner', 'admin', { id: 'role_custom' }))
    expect(inUseRes.status).toBe(409)

    mocks.deleteStaffRole.mockResolvedValueOnce(undefined)
    const okRes = await DELETE(await authedRequest('DELETE', 'STU-owner', 'admin', {
      id: 'role_custom',
      fallbackRoleId: 'role_staff',
    }))
    expect(okRes.status).toBe(200)
    expect(mocks.deleteStaffRole).toHaveBeenCalledWith({
      id: 'role_custom',
      fallbackRoleId: 'role_staff',
    })
  })
})
