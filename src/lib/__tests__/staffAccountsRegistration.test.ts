/**
 * 登録時に作られるスタッフ行の権限（Issue #103 のレビュー指摘）。
 * 公開の登録APIからは、どの役職を希望しても admin / active の行を作らない。
 * 最初のオーナーは registerInitialAdmin だけが作り、管理者数の確認と作成を権限変更と同じロックの中で行う。
 * 発行されるSQLにメモリ上で応答するフェイクの DB で確認する。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, unknown>

const db = vi.hoisted(() => ({
  users: [] as Row[],
  roles: [
    { id: 'role_owner', is_admin: true },
    { id: 'role_custom_admin', is_admin: true },
    { id: 'role_staff', is_admin: false },
    { id: 'role_instructor', is_admin: false },
  ] as Row[],
  /** 発行した文の順番（ロックと管理者確認の順序を確かめる） */
  log: [] as string[],
}))

async function fakeQuery(sql: string, values: unknown[] = []): Promise<{ rows: Row[]; rowCount: number }> {
  const text = sql.replace(/\s+/g, ' ').trim()
  const result = (rows: Row[]) => ({ rows, rowCount: rows.length })
  if (text.startsWith('SELECT pg_advisory_xact_lock')) {
    db.log.push('lock')
    return result([])
  }
  if (text.startsWith('SELECT id FROM staff_roles WHERE id = $1')) {
    return result(db.roles.filter((role) => role.id === values[0]))
  }
  if (text.startsWith("SELECT 1 FROM staff_users WHERE role = 'admin' AND status = 'active'")) {
    db.log.push('admin-check')
    return result(db.users.filter((user) => user.role === 'admin' && user.status === 'active'))
  }
  if (text.startsWith('INSERT INTO staff_users')) {
    db.log.push('insert')
    const role = text.includes("'admin'") ? 'admin' : 'staff'
    const status = text.includes("'active'") ? 'active' : 'suspended'
    const [id, email, , displayName, passwordHash, roleId, requestedRoleId] = values as (string | null)[]
    if (db.users.some((user) => user.email === email)) throw Object.assign(new Error('duplicate'), { code: '23505' })
    db.users.push({
      id, email, display_name: displayName, password_hash: passwordHash, role, status,
      role_id: roleId, requested_role_id: role === 'admin' ? null : requestedRoleId ?? null,
      session_version: 0, last_login_at: null,
    })
    return result([])
  }
  if (text.includes('FROM staff_users u') && text.includes('WHERE u.id = $1')) {
    return result(db.users.filter((user) => user.id === values[0]).map((user) => ({
      ...user, role_is_admin: db.roles.find((role) => role.id === user.role_id)?.is_admin ?? null,
    })))
  }
  throw new Error(`Unexpected query: ${text}`)
}

vi.mock('@/lib/db', () => ({
  query: (sql: string, values?: unknown[]) => fakeQuery(sql, values),
  withTransaction: async <T>(operation: (client: { query: typeof fakeQuery }) => Promise<T>) =>
    operation({ query: fakeQuery }),
}))

import {
  AdminAlreadyExistsError,
  DuplicateStaffAccountError,
  registerInitialAdmin,
  registerStaffAccount,
} from '../staffAccounts'

const account = { email: 'new@example.com', displayName: '新人', password: 'secret-passphrase' }

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', 'postgres://fake/staff-accounts-test')
  db.users = []
  db.log = []
})

afterEach(() => vi.unstubAllEnvs())

describe('公開の登録（registerStaffAccount）', () => {
  it.each(['role_owner', 'role_custom_admin'])('オーナー級の役職（%s）を希望しても、承認待ちのスタッフとして作り、希望だけを記録する', async (requestedRoleId) => {
    const user = await registerStaffAccount({ ...account, requestedRoleId })

    expect(user).toMatchObject({ role: 'staff', status: 'suspended', roleId: 'role_staff', requestedRoleId })
    expect(db.users).toHaveLength(1)
    expect(db.users[0]).toMatchObject({ role: 'staff', status: 'suspended' })
  })

  it('管理者が0人でも、公開の登録ではオーナーを作らない', async () => {
    await registerStaffAccount({ ...account, requestedRoleId: 'role_owner' })

    expect(db.users.filter((user) => user.role === 'admin')).toHaveLength(0)
  })

  it('存在しない役職は ROLE_NOT_FOUND で、作成しない', async () => {
    await expect(registerStaffAccount({ ...account, requestedRoleId: 'role_unknown' })).rejects.toThrow('ROLE_NOT_FOUND')
    expect(db.users).toHaveLength(0)
  })
})

describe('最初のオーナー（registerInitialAdmin）', () => {
  it('管理者が0人なら、オーナー役職・有効で作る。管理者の確認より先にロックを取る', async () => {
    const user = await registerInitialAdmin(account)

    expect(user).toMatchObject({ role: 'admin', status: 'active', roleId: 'role_owner' })
    expect(db.log).toEqual(['lock', 'admin-check', 'insert'])
  })

  it('有効な管理者がすでにいれば、AdminAlreadyExistsError で作らない', async () => {
    db.users.push({ id: 'STU-owner', email: 'owner@example.com', role: 'admin', status: 'active', role_id: 'role_owner' })

    await expect(registerInitialAdmin(account)).rejects.toBeInstanceOf(AdminAlreadyExistsError)
    expect(db.users).toHaveLength(1)
  })

  it('2件続けて呼んでも、オーナーは1人だけ（2件目は管理者ありで拒否）', async () => {
    await registerInitialAdmin(account)
    await expect(registerInitialAdmin({ ...account, email: 'second@example.com' })).rejects.toBeInstanceOf(AdminAlreadyExistsError)

    expect(db.users.filter((user) => user.role === 'admin')).toHaveLength(1)
  })

  it('登録済みのメールアドレスなら DuplicateStaffAccountError', async () => {
    db.users.push({ id: 'STU-1', email: 'new@example.com', role: 'staff', status: 'suspended', role_id: 'role_staff' })

    await expect(registerInitialAdmin(account)).rejects.toBeInstanceOf(DuplicateStaffAccountError)
  })
})
