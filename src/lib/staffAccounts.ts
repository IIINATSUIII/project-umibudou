import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { QueryResultRow } from 'pg'
import { query, withTransaction } from '@/lib/db'
import type { StaffRole } from '@/lib/session'
import {
  ALL_PERMISSIONS,
  DEFAULT_STAFF_PERMISSIONS,
  DEFAULT_STAFF_ROLE_ID,
  normalizePermissions,
  OWNER_ROLE_ID,
  type PermissionKey,
} from '@/lib/permissions'

/** 新しく設定するパスワードの最低文字数（健康情報を扱うため長めにする） */
export const PASSWORD_MIN_LENGTH = 12
/** 以前の基準（5文字）で作られたアカウントは、ログインと環境変数からの移行だけ認める */
const LEGACY_PASSWORD_MIN_LENGTH = 5
const PASSWORD_MAX_LENGTH = 256
const DISPLAY_NAME_MAX_LENGTH = 100
const SCRYPT_N = 131072
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEY_LENGTH = 32

export type StaffStatus = 'active' | 'suspended'

export type AssignableStaffOption = {
  id: string
  displayName: string
}

export type StaffUser = {
  id: string
  email: string
  displayName: string
  role: StaffRole
  roleId: string
  roleName: string
  roleColor: string
  permissions: PermissionKey[]
  requestedRoleId: string | null
  requestedRoleName: string | null
  requestedRoleColor: string | null
  status: StaffStatus
  sessionVersion: number
  lastLoginAt: string | null
}

export class StaffAuthDatabaseError extends Error {
  constructor(message = 'Staff auth database is unavailable') {
    super(message)
    this.name = 'StaffAuthDatabaseError'
  }
}

export class DuplicateStaffAccountError extends Error {
  constructor() {
    super('A staff account already exists for this email')
    this.name = 'DuplicateStaffAccountError'
  }
}

export class AdminAlreadyExistsError extends Error {
  constructor() {
    super('An active administrator already exists')
    this.name = 'AdminAlreadyExistsError'
  }
}

export class LastAdminError extends Error {
  constructor() {
    super('The last active administrator cannot be suspended or demoted')
    this.name = 'LastAdminError'
  }
}

type StaffUserRow = QueryResultRow & {
  id: string
  email: string
  display_name: string
  password_hash: string
  role: StaffRole
  role_id?: string | null
  role_name?: string | null
  role_color?: string | null
  role_permissions?: string[] | null
  role_is_admin?: boolean | null
  requested_role_id?: string | null
  requested_role_name?: string | null
  requested_role_color?: string | null
  status: StaffStatus
  session_version: number
  last_login_at: Date | string | null
}

const STAFF_USER_SELECT = `
  SELECT u.id, u.email, u.display_name, u.password_hash, u.role, u.role_id,
         u.requested_role_id, u.status, u.session_version, u.last_login_at,
         r.name AS role_name, r.color AS role_color, r.permissions AS role_permissions, r.is_admin AS role_is_admin,
         rr.name AS requested_role_name, rr.color AS requested_role_color
    FROM staff_users u
    LEFT JOIN staff_roles r ON r.id = u.role_id
    LEFT JOIN staff_roles rr ON rr.id = u.requested_role_id
`

function asIso(value: Date | string | null): string | null {
  if (value === null) return null
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function defaultRoleInfo(role: StaffRole) {
  return role === 'admin'
    ? {
      roleId: OWNER_ROLE_ID,
      roleName: 'オーナー',
      roleColor: '#d97706',
      permissions: [...ALL_PERMISSIONS] as PermissionKey[],
    }
    : {
      roleId: DEFAULT_STAFF_ROLE_ID,
      roleName: 'スタッフ',
      roleColor: '#64748b',
      permissions: [...DEFAULT_STAFF_PERMISSIONS] as PermissionKey[],
    }
}

function mapUser(row: StaffUserRow): StaffUser {
  const fallback = defaultRoleInfo(row.role)
  const isAdminRole = row.role_is_admin ?? row.role === 'admin'
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: isAdminRole ? 'admin' : row.role,
    roleId: row.role_id || fallback.roleId,
    roleName: row.role_name || fallback.roleName,
    roleColor: row.role_color || fallback.roleColor,
    permissions: isAdminRole
      ? [...ALL_PERMISSIONS]
      : row.role_permissions
        ? normalizePermissions(row.role_permissions)
        : fallback.permissions,
    requestedRoleId: row.requested_role_id ?? null,
    requestedRoleName: row.requested_role_name ?? null,
    requestedRoleColor: row.requested_role_color ?? null,
    status: row.status,
    sessionVersion: Number(row.session_version),
    lastLoginAt: asIso(row.last_login_at),
  }
}

export function hasStaffDatabase(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim())
}

/** DB未起動のローカル開発時だけ、スタッフ認証をJSONへ保存する。 */
export function canUseLocalStaffAuth(): boolean {
  return process.env.NODE_ENV !== 'production'
}

type LocalStaffUser = {
  id: string
  email: string
  displayName: string
  passwordHash: string
  role: StaffRole
  status: StaffStatus
  sessionVersion: number
  lastLoginAt: string | null
}

let localStaffWriteQueue = Promise.resolve()

async function withLocalStaffWriteLock<T>(work: () => Promise<T>): Promise<T> {
  const previous = localStaffWriteQueue
  let release!: () => void
  localStaffWriteQueue = new Promise<void>((resolve) => { release = resolve })
  await previous
  try {
    return await work()
  } finally {
    release()
  }
}

function localStaffFile(): string {
  const directory = process.env.LOCAL_DATA_DIR || path.join(process.cwd(), 'data')
  return path.join(directory, 'staff-users.json')
}

async function readLocalStaffUsers(): Promise<LocalStaffUser[]> {
  try {
    const rows: unknown = JSON.parse(await fs.readFile(localStaffFile(), 'utf8'))
    if (!Array.isArray(rows)) throw new StaffAuthDatabaseError('Local staff auth data is invalid')
    return rows as LocalStaffUser[]
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

async function writeLocalStaffUsers(rows: LocalStaffUser[]): Promise<void> {
  const file = localStaffFile()
  await fs.mkdir(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomBytes(8).toString('hex')}.tmp`
  await fs.writeFile(temporary, JSON.stringify(rows, null, 2), { encoding: 'utf8', mode: 0o600 })
  try {
    await fs.rename(temporary, file)
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined)
    throw error
  }
}

function mapLocalStaffUser(row: LocalStaffUser): StaffUser {
  const info = defaultRoleInfo(row.role)
  return {
    // ローカルフォールバックのセッションをDBセッションとして扱わない。
    id: '',
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    roleId: info.roleId,
    roleName: info.roleName,
    roleColor: info.roleColor,
    permissions: info.permissions,
    requestedRoleId: null,
    requestedRoleName: null,
    requestedRoleColor: null,
    status: row.status,
    sessionVersion: row.sessionVersion,
    lastLoginAt: row.lastLoginAt,
  }
}

export async function getLocalStaffUserByEmail(email: string): Promise<{ user: StaffUser; passwordHash: string } | null> {
  const row = (await readLocalStaffUsers()).find((item) => item.email.trim().toLowerCase() === normalizeStaffEmail(email))
  return row ? { user: mapLocalStaffUser(row), passwordHash: row.passwordHash } : null
}

export async function touchLocalStaffLogin(email: string): Promise<void> {
  if (!canUseLocalStaffAuth()) return
  await withLocalStaffWriteLock(async () => {
    const rows = await readLocalStaffUsers()
    const row = rows.find((item) => item.email.trim().toLowerCase() === normalizeStaffEmail(email))
    if (!row) return
    row.lastLoginAt = new Date().toISOString()
    await writeLocalStaffUsers(rows)
  })
}

export function normalizeStaffEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function isValidStaffEmail(email: string): boolean {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
}

export function isValidDisplayName(name: string): boolean {
  return name.trim().length > 0 && name.length <= DISPLAY_NAME_MAX_LENGTH
}

/** 新しく設定するパスワードが基準を満たすか（登録・変更用） */
export function validateStaffPassword(password: string): boolean {
  return password.length >= PASSWORD_MIN_LENGTH && password.length <= PASSWORD_MAX_LENGTH
}

/** ログイン時に照合してよい長さか。以前の基準で作られた既存アカウントも通す */
function isVerifiablePassword(password: string): boolean {
  return password.length >= LEGACY_PASSWORD_MIN_LENGTH && password.length <= PASSWORD_MAX_LENGTH
}

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, SCRYPT_KEY_LENGTH, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      maxmem: 256 * 1024 * 1024,
    }, (error, key) => error ? reject(error) : resolve(key as Buffer))
  })
}

export async function hashStaffPassword(password: string, minLength = PASSWORD_MIN_LENGTH): Promise<string> {
  if (password.length < minLength || password.length > PASSWORD_MAX_LENGTH) {
    throw new Error('Password does not meet the minimum requirements')
  }
  const salt = randomBytes(16)
  const key = await deriveKey(password, salt)
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64url')}$${key.toString('base64url')}`
}

export async function verifyStaffPassword(password: string, encoded: string): Promise<boolean> {
  if (!isVerifiablePassword(password)) return false
  const parts = encoded.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const n = Number(parts[1]); const r = Number(parts[2]); const p = Number(parts[3])
  if (n !== SCRYPT_N || r !== SCRYPT_R || p !== SCRYPT_P) return false
  try {
    const salt = Buffer.from(parts[4], 'base64url')
    const expected = Buffer.from(parts[5], 'base64url')
    const actual = await deriveKey(password, salt)
    return expected.length === actual.length && timingSafeEqual(expected, actual)
  } catch {
    return false
  }
}

function id(prefix: string): string {
  return `${prefix}-${randomBytes(12).toString('hex')}`
}

function ensureDatabase(): void {
  if (!hasStaffDatabase()) throw new StaffAuthDatabaseError('DATABASE_URL is not configured')
}

export async function getStaffUserById(userId: string): Promise<StaffUser | null> {
  ensureDatabase()
  const result = await query<StaffUserRow>(`${STAFF_USER_SELECT} WHERE u.id = $1`, [userId])
  return result.rows[0] ? mapUser(result.rows[0]) : null
}

export async function getStaffUserByEmail(email: string): Promise<{ user: StaffUser; passwordHash: string } | null> {
  ensureDatabase()
  const result = await query<StaffUserRow>(`${STAFF_USER_SELECT} WHERE u.normalized_email = $1`, [normalizeStaffEmail(email)])
  return result.rows[0] ? { user: mapUser(result.rows[0]), passwordHash: result.rows[0].password_hash } : null
}

export async function ensureLegacyStaffUser(email: string, password: string): Promise<StaffUser> {
  ensureDatabase()
  const normalizedEmail = normalizeStaffEmail(email)
  const existing = await getStaffUserByEmail(normalizedEmail)
  if (existing) return existing.user
  // 環境変数（STAFF_CREDENTIALS）の既存パスワードは以前の基準で作られているため、移行時だけ短くても受け付ける
  const passwordHash = await hashStaffPassword(password, LEGACY_PASSWORD_MIN_LENGTH)
  const role: StaffRole = normalizeStaffEmail(process.env.STAFF_ADMIN_EMAIL ?? '') === normalizedEmail ? 'admin' : 'staff'
  const roleId = role === 'admin' ? OWNER_ROLE_ID : DEFAULT_STAFF_ROLE_ID
  try {
    const newId = id('STU')
    await query(
      `INSERT INTO staff_users
         (id, email, normalized_email, display_name, password_hash, role, role_id, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'active')`,
      [newId, normalizedEmail, normalizedEmail, normalizedEmail, passwordHash, role, roleId],
    )
    const created = await getStaffUserById(newId)
    if (!created) throw new StaffAuthDatabaseError('Created staff user could not be loaded')
    return created
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      const raced = await getStaffUserByEmail(normalizedEmail)
      if (raced) return raced.user
    }
    throw error
  }
}

export async function touchStaffLogin(userId: string): Promise<void> {
  ensureDatabase()
  await query('UPDATE staff_users SET last_login_at = now() WHERE id = $1', [userId])
}

export async function hasActiveAdmin(): Promise<boolean> {
  ensureDatabase()
  const result = await query("SELECT 1 FROM staff_users WHERE role = 'admin' AND status = 'active' LIMIT 1")
  return (result.rowCount ?? 0) > 0
}

/**
 * 有効な管理者（オーナー）が1人もいないときだけ、最初のオーナーを承認済みで作成する。
 * 呼び出し側で初期設定コード（ADMIN_SETUP_CODE）を確認してから使う。
 */
export async function registerInitialAdmin(input: {
  email: string
  displayName: string
  password: string
}): Promise<StaffUser> {
  ensureDatabase()
  const normalizedEmail = normalizeStaffEmail(input.email)
  const passwordHash = await hashStaffPassword(input.password)
  const newId = id('STU')
  try {
    await withTransaction(async (client) => {
      // 権限変更（updateStaffUser）と同じロックで直列化し、同時に2人が最初のオーナーになるのを防ぐ。
      await client.query('SELECT pg_advisory_xact_lock(1902592027, 0)')
      const admins = await client.query("SELECT 1 FROM staff_users WHERE role = 'admin' AND status = 'active' LIMIT 1")
      if (admins.rowCount) throw new AdminAlreadyExistsError()
      await client.query(
        `INSERT INTO staff_users
           (id, email, normalized_email, display_name, password_hash, role, role_id, requested_role_id, status)
         VALUES ($1, $2, $3, $4, $5, 'admin', $6, NULL, 'active')`,
        [newId, normalizedEmail, normalizedEmail, input.displayName.trim(), passwordHash, OWNER_ROLE_ID],
      )
    })
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw new DuplicateStaffAccountError()
    throw error
  }
  const created = await getStaffUserById(newId)
  if (!created) throw new StaffAuthDatabaseError('Created staff user could not be loaded')
  return created
}

/**
 * 招待なしのスタッフ登録。どの役職を希望しても、承認前は staff・suspended で作成し、希望役職（requestedRoleId）だけを記録する。
 * オーナー（is_admin の役職）を希望しても権限は付かない。付与できるのは承認するオーナーだけ（/api/auth/staff）。
 * 最初のオーナーは registerInitialAdmin（管理者0人＋初期設定コード）でだけ作る。
 */
export async function registerStaffAccount(input: {
  email: string
  displayName: string
  password: string
  requestedRoleId?: string
}): Promise<StaffUser> {
  ensureDatabase()
  const normalizedEmail = normalizeStaffEmail(input.email)
  const passwordHash = await hashStaffPassword(input.password)
  let requestedRoleId: string | null = null
  if (input.requestedRoleId?.trim()) {
    const roleCheck = await query<{ id: string }>(
      'SELECT id FROM staff_roles WHERE id = $1 LIMIT 1',
      [input.requestedRoleId.trim()],
    )
    if (!roleCheck.rows[0]) throw new Error('ROLE_NOT_FOUND')
    requestedRoleId = roleCheck.rows[0].id
  }
  try {
    const newId = id('STU')
    await query(
      `INSERT INTO staff_users
         (id, email, normalized_email, display_name, password_hash, role, role_id, requested_role_id, status)
       VALUES ($1, $2, $3, $4, $5, 'staff', $6, $7, 'suspended')`,
      [newId, normalizedEmail, normalizedEmail, input.displayName.trim(), passwordHash, DEFAULT_STAFF_ROLE_ID, requestedRoleId],
    )
    const created = await getStaffUserById(newId)
    if (!created) throw new StaffAuthDatabaseError('Created staff user could not be loaded')
    return created
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw new DuplicateStaffAccountError()
    throw error
  }
}

/**
 * 承認待ちの登録を却下して削除する。
 * 対象は staff 権限・停止中・一度もログインしていないアカウントだけで、それ以外は削除しない。
 */
export async function deletePendingStaffUser(userId: string): Promise<boolean> {
  ensureDatabase()
  const result = await query(
    `DELETE FROM staff_users
      WHERE id = $1 AND role = 'staff' AND status = 'suspended' AND last_login_at IS NULL`,
    [userId],
  )
  return (result.rowCount ?? 0) > 0
}

export async function listStaffUsers(): Promise<StaffUser[]> {
  ensureDatabase()
  const result = await query<StaffUserRow>(
    `${STAFF_USER_SELECT} ORDER BY u.display_name ASC, u.email ASC`,
  )
  return result.rows.map(mapUser)
}

/**
 * 予約の担当スタッフ選択肢として利用できる承認済み・有効アカウント（ID と氏名のみ）を返す。
 * メールアドレスや権限などの管理情報は含めない。
 */
export async function listAssignableStaff(): Promise<AssignableStaffOption[]> {
  if (hasStaffDatabase()) {
    const result = await query<{ id: string; display_name: string }>(
      `SELECT id, display_name
         FROM staff_users
        WHERE status = 'active'
        ORDER BY display_name ASC, id ASC`,
    )
    return result.rows.map((row) => ({
      id: row.id,
      displayName: row.display_name,
    }))
  }
  if (canUseLocalStaffAuth()) {
    const rows = await readLocalStaffUsers()
    return rows
      .filter((row) => row.status === 'active' && Boolean(row.id?.trim()))
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id))
      .map((row) => ({
        id: row.id,
        displayName: row.displayName,
      }))
  }
  throw new StaffAuthDatabaseError('DATABASE_URL is not configured')
}

/**
 * 担当スタッフIDから承認済み・有効スタッフ（ID と氏名）を解決する。
 * 停止中・承認待ち・存在しないIDは null を返す。
 */
export async function getAssignableStaffById(userId: string): Promise<AssignableStaffOption | null> {
  if (hasStaffDatabase()) {
    const result = await query<{ id: string; display_name: string }>(
      `SELECT id, display_name
         FROM staff_users
        WHERE id = $1 AND status = 'active'
        LIMIT 1`,
      [userId],
    )
    return result.rows[0]
      ? { id: result.rows[0].id, displayName: result.rows[0].display_name }
      : null
  }
  if (canUseLocalStaffAuth()) {
    const row = (await readLocalStaffUsers()).find(
      (item) => item.id === userId && item.status === 'active',
    )
    return row ? { id: row.id, displayName: row.displayName } : null
  }
  throw new StaffAuthDatabaseError('DATABASE_URL is not configured')
}

export async function updateStaffUser(input: {
  id: string
  role?: StaffRole
  roleId?: string
  status?: StaffStatus
}): Promise<{ staff: StaffUser; approved: boolean }> {
  ensureDatabase()
  const approved = await withTransaction(async (client) => {
    // Serialize role/status changes so concurrent admin demotions cannot remove every admin.
    await client.query('SELECT pg_advisory_xact_lock(1902592027, 0)')
    const current = await client.query<StaffUserRow>(
      `SELECT id, email, display_name, password_hash, role, role_id, requested_role_id, status, session_version, last_login_at
         FROM staff_users WHERE id = $1 FOR UPDATE`,
      [input.id],
    )
    const target = current.rows[0]
    if (!target) throw new Error('STAFF_NOT_FOUND')

    let nextRoleId = target.role_id || (target.role === 'admin' ? OWNER_ROLE_ID : DEFAULT_STAFF_ROLE_ID)
    let nextRole: StaffRole = target.role

    if (input.roleId !== undefined) {
      const roleResult = await client.query<{ id: string; is_admin: boolean }>(
        'SELECT id, is_admin FROM staff_roles WHERE id = $1',
        [input.roleId],
      )
      const targetRole = roleResult.rows[0]
      if (!targetRole) throw new Error('ROLE_NOT_FOUND')
      nextRoleId = targetRole.id
      nextRole = targetRole.is_admin ? 'admin' : 'staff'
    } else if (input.role !== undefined) {
      nextRole = input.role
      nextRoleId = input.role === 'admin' ? OWNER_ROLE_ID : DEFAULT_STAFF_ROLE_ID
    }

    const nextStatus = input.status ?? target.status
    if (target.role === 'admin' && target.status === 'active' && (nextRole !== 'admin' || nextStatus !== 'active')) {
      const admins = await client.query("SELECT count(*)::int AS count FROM staff_users WHERE role = 'admin' AND status = 'active'")
      if (Number(admins.rows[0]?.count ?? 0) <= 1) throw new LastAdminError()
    }

    // 一度もログインしていない承認待ちアカウントを有効にした場合だけ「承認」とみなす。
    const isApproved = target.status === 'suspended' && nextStatus === 'active' && target.last_login_at === null
    await client.query(
      `UPDATE staff_users
          SET role = $2,
              role_id = $3,
              status = $4,
              requested_role_id = CASE WHEN $5 THEN NULL ELSE requested_role_id END,
              session_version = session_version + 1,
              updated_at = now()
        WHERE id = $1`,
      [input.id, nextRole, nextRoleId, nextStatus, isApproved],
    )
    return isApproved
  })

  const updated = await getStaffUserById(input.id)
  if (!updated) throw new Error('STAFF_NOT_FOUND')
  return { staff: updated, approved }
}

