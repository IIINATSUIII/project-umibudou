import { randomBytes } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import { query, withTransaction } from '@/lib/db'
import { hasStaffDatabase, StaffAuthDatabaseError } from '@/lib/staffAccounts'
import {
  ALL_PERMISSIONS,
  BUILTIN_ROLE_PRESETS,
  DEFAULT_STAFF_ROLE_ID,
  isValidRoleColor,
  isValidRoleDescription,
  isValidRoleName,
  normalizePermissions,
  OWNER_ROLE_ID,
  type PermissionKey,
  type PublicRoleOption,
  type StaffRoleRecord,
} from '@/lib/permissions'

export class DuplicateRoleNameError extends Error {
  constructor() {
    super('A role with this name already exists')
    this.name = 'DuplicateRoleNameError'
  }
}

export class RoleNotFoundError extends Error {
  constructor() {
    super('Role not found')
    this.name = 'RoleNotFoundError'
  }
}

export class SystemRoleProtectedError extends Error {
  constructor(message = 'System roles cannot be deleted or stripped of owner privileges') {
    super(message)
    this.name = 'SystemRoleProtectedError'
  }
}

export class RoleInUseError extends Error {
  constructor() {
    super('Role is currently assigned to one or more staff members')
    this.name = 'RoleInUseError'
  }
}

type StaffRoleRow = QueryResultRow & {
  id: string
  name: string
  description: string
  color: string
  permissions: string[]
  is_system: boolean
  is_admin: boolean
  sort_order: number
  member_count?: number | string | null
}

function mapRoleRow(row: StaffRoleRow): StaffRoleRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    color: row.color || '#64748b',
    permissions: row.is_admin ? [...ALL_PERMISSIONS] : normalizePermissions(row.permissions),
    isSystem: Boolean(row.is_system),
    isAdmin: Boolean(row.is_admin),
    sortOrder: Number(row.sort_order ?? 100),
    ...(row.member_count !== undefined && row.member_count !== null
      ? { memberCount: Number(row.member_count) }
      : {}),
  }
}

function ensureDatabase(): void {
  if (!hasStaffDatabase()) throw new StaffAuthDatabaseError('DATABASE_URL is not configured')
}

function generateRoleId(): string {
  return `role_${randomBytes(8).toString('hex')}`
}

/** DB未設定時の登録画面用の役職一覧（オーナーを除く組み込み役職）。 */
export function publicRolePresets(): PublicRoleOption[] {
  return BUILTIN_ROLE_PRESETS
    .filter((role) => !role.isAdmin)
    .map(({ id, name, description, color }) => ({ id, name, description, color }))
}

/**
 * 登録画面で選択できる役職一覧（公開可能なメタデータのみ）。
 * オーナー（is_admin）の役職は出さない。オーナーは既存のオーナーが承認時に付与するか、
 * 管理者0人のときに初期設定コードで最初の1人を作る（registerInitialAdmin）。
 */
export async function listPublicRoleOptions(): Promise<PublicRoleOption[]> {
  if (!hasStaffDatabase()) {
    return publicRolePresets()
  }
  const result = await query<StaffRoleRow>(
    `SELECT id, name, description, color, permissions, is_system, is_admin, sort_order
       FROM staff_roles
      WHERE is_admin = false
      ORDER BY sort_order ASC, name ASC`,
  )
  return result.rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    color: row.color || '#64748b',
  }))
}

/** 管理画面向け：所属人数付きの全役職一覧。 */
export async function listStaffRoles(): Promise<StaffRoleRecord[]> {
  ensureDatabase()
  const result = await query<StaffRoleRow>(
    `SELECT r.id, r.name, r.description, r.color, r.permissions, r.is_system, r.is_admin, r.sort_order,
            COUNT(u.id)::int AS member_count
       FROM staff_roles r
       LEFT JOIN staff_users u ON u.role_id = r.id
      GROUP BY r.id
      ORDER BY r.sort_order ASC, r.name ASC`,
  )
  return result.rows.map(mapRoleRow)
}

export async function getStaffRoleById(roleId: string): Promise<StaffRoleRecord | null> {
  ensureDatabase()
  const result = await query<StaffRoleRow>(
    `SELECT id, name, description, color, permissions, is_system, is_admin, sort_order
       FROM staff_roles
      WHERE id = $1`,
    [roleId],
  )
  return result.rows[0] ? mapRoleRow(result.rows[0]) : null
}

export async function createStaffRole(input: {
  name: string
  description?: string
  color?: string
  permissions: PermissionKey[]
}): Promise<StaffRoleRecord> {
  ensureDatabase()
  if (!isValidRoleName(input.name)) throw new Error('INVALID_ROLE_NAME')
  const description = input.description ?? ''
  if (!isValidRoleDescription(description)) throw new Error('INVALID_ROLE_DESCRIPTION')
  const color = (input.color ?? '#64748b').trim()
  if (!isValidRoleColor(color)) throw new Error('INVALID_ROLE_COLOR')
  const permissions = normalizePermissions(input.permissions)

  try {
    const result = await query<StaffRoleRow>(
      `INSERT INTO staff_roles (id, name, description, color, permissions, is_system, is_admin, sort_order)
       VALUES ($1, $2, $3, $4, $5, false, false, 100)
       RETURNING id, name, description, color, permissions, is_system, is_admin, sort_order`,
      [generateRoleId(), input.name.trim(), description.trim(), color, permissions],
    )
    return { ...mapRoleRow(result.rows[0]), memberCount: 0 }
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw new DuplicateRoleNameError()
    throw error
  }
}

export async function updateStaffRole(input: {
  id: string
  name?: string
  description?: string
  color?: string
  permissions?: PermissionKey[]
}): Promise<StaffRoleRecord> {
  ensureDatabase()
  return withTransaction(async (client) => {
    const currentResult = await client.query<StaffRoleRow>(
      `SELECT id, name, description, color, permissions, is_system, is_admin, sort_order
         FROM staff_roles
        WHERE id = $1
        FOR UPDATE`,
      [input.id],
    )
    const current = currentResult.rows[0]
    if (!current) throw new RoleNotFoundError()

    const nextName = input.name !== undefined ? input.name.trim() : current.name
    if (!isValidRoleName(nextName)) throw new Error('INVALID_ROLE_NAME')

    const nextDescription = input.description !== undefined ? input.description.trim() : current.description
    if (!isValidRoleDescription(nextDescription)) throw new Error('INVALID_ROLE_DESCRIPTION')

    const nextColor = input.color !== undefined ? input.color.trim() : current.color
    if (!isValidRoleColor(nextColor)) throw new Error('INVALID_ROLE_COLOR')

    // オーナー（システム管理者ロール）は常に全権限を維持し、ロックアウトを防ぐ。
    const nextPermissions = current.is_admin
      ? [...ALL_PERMISSIONS]
      : input.permissions !== undefined
        ? normalizePermissions(input.permissions)
        : normalizePermissions(current.permissions)

    try {
      const updated = await client.query<StaffRoleRow>(
        `UPDATE staff_roles
            SET name = $2,
                description = $3,
                color = $4,
                permissions = $5,
                updated_at = now()
          WHERE id = $1
        RETURNING id, name, description, color, permissions, is_system, is_admin, sort_order`,
        [input.id, nextName, nextDescription, nextColor, nextPermissions],
      )
      return mapRoleRow(updated.rows[0])
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new DuplicateRoleNameError()
      throw error
    }
  })
}

/**
 * カスタム役職を削除する。
 * システムロール（オーナー・標準スタッフ）は削除不可。
 * 所属スタッフがいる場合、fallbackRoleId が指定されていれば安全に付け替えてから削除し、
 * 未指定なら RoleInUseError を投げる。
 */
export async function deleteStaffRole(input: {
  id: string
  fallbackRoleId?: string
}): Promise<void> {
  ensureDatabase()
  return withTransaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(1902592027, 0)')

    const targetResult = await client.query<StaffRoleRow>(
      `SELECT id, name, description, color, permissions, is_system, is_admin, sort_order
         FROM staff_roles
        WHERE id = $1
        FOR UPDATE`,
      [input.id],
    )
    const target = targetResult.rows[0]
    if (!target) throw new RoleNotFoundError()
    if (target.is_system || target.is_admin || target.id === OWNER_ROLE_ID || target.id === DEFAULT_STAFF_ROLE_ID) {
      throw new SystemRoleProtectedError()
    }

    const assigned = await client.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM staff_users WHERE role_id = $1',
      [input.id],
    )
    const memberCount = Number(assigned.rows[0]?.count ?? 0)
    if (memberCount > 0) {
      const fallbackId = input.fallbackRoleId?.trim()
      if (!fallbackId || fallbackId === input.id) {
        throw new RoleInUseError()
      }
      const fallbackResult = await client.query<StaffRoleRow>(
        `SELECT id, is_admin FROM staff_roles WHERE id = $1`,
        [fallbackId],
      )
      const fallback = fallbackResult.rows[0]
      if (!fallback) throw new RoleNotFoundError()
      const nextLegacyRole = fallback.is_admin ? 'admin' : 'staff'
      await client.query(
        `UPDATE staff_users
            SET role_id = $2,
                role = $3,
                session_version = session_version + 1,
                updated_at = now()
          WHERE role_id = $1`,
        [input.id, fallback.id, nextLegacyRole],
      )
    }

    await client.query('DELETE FROM staff_roles WHERE id = $1', [input.id])
  })
}
