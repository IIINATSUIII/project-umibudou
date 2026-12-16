import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const deps = vi.hoisted(() => ({
  registerStaffAccount: vi.fn(),
  registerInitialAdmin: vi.fn(),
  hasActiveAdmin: vi.fn(),
  deletePendingStaffUser: vi.fn(),
  updateStaffUser: vi.fn(),
  getStaffUserById: vi.fn(),
  hasStaffDatabase: vi.fn(() => true),
  sendStaffApprovalEmail: vi.fn(),
  listPublicRoleOptions: vi.fn(),
  getStaffRoleById: vi.fn(),
  requirePermission: vi.fn(),
  listStaffUsers: vi.fn(),
}))

vi.mock('@/lib/staffAccounts', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/staffAccounts')>(),
  registerStaffAccount: deps.registerStaffAccount,
  registerInitialAdmin: deps.registerInitialAdmin,
  hasActiveAdmin: deps.hasActiveAdmin,
  deletePendingStaffUser: deps.deletePendingStaffUser,
  updateStaffUser: deps.updateStaffUser,
  getStaffUserById: deps.getStaffUserById,
  hasStaffDatabase: deps.hasStaffDatabase,
  listStaffUsers: deps.listStaffUsers,
}))
vi.mock('@/lib/staffRoles', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/staffRoles')>(),
  listPublicRoleOptions: deps.listPublicRoleOptions,
  getStaffRoleById: deps.getStaffRoleById,
}))
vi.mock('@/lib/staffEmail', () => ({ sendStaffApprovalEmail: deps.sendStaffApprovalEmail }))
vi.mock('@/lib/staffAuth', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/staffAuth')>(),
  requireAdminSession: vi.fn(async () => ({ ok: true, session: { email: 'admin@example.com', role: 'admin', userId: 'STU-admin' } })),
  requirePermission: deps.requirePermission,
}))

import { GET as registerOptions, POST as register } from '@/app/api/auth/register/route'
import { DELETE as rejectStaff, GET as listStaff, PATCH as updateStaff } from '@/app/api/auth/staff/route'
import { AdminAlreadyExistsError, DuplicateStaffAccountError } from '@/lib/staffAccounts'
import { publicRolePresets } from '@/lib/staffRoles'
import { SESSION_COOKIE } from '@/lib/session'
import { consumeRegistrationAttempt, registrationClientKey, resetRegistrationAttempts } from '@/lib/registerRateLimit'

const validBody = {
  email: ' New.Staff@Example.com ',
  displayName: '新人スタッフ',
  password: 'secret-passphrase',
  passwordConfirmation: 'secret-passphrase',
}

function registerRequest(body: unknown) {
  return register(new NextRequest('http://localhost/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

function patchRequest(body: unknown) {
  return updateStaff(new NextRequest('http://localhost/api/auth/staff', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

beforeEach(() => {
  deps.deletePendingStaffUser.mockReset()
  deps.registerStaffAccount.mockReset().mockResolvedValue({
    id: 'STU-1', email: 'new.staff@example.com', displayName: '新人スタッフ',
    role: 'staff', status: 'suspended', sessionVersion: 0, lastLoginAt: null,
  })
  deps.registerInitialAdmin.mockReset().mockResolvedValue({
    id: 'STU-owner', email: 'owner@example.com', displayName: '新人スタッフ',
    role: 'admin', roleId: 'role_owner', status: 'active', sessionVersion: 0, lastLoginAt: null,
  })
  deps.hasActiveAdmin.mockReset().mockResolvedValue(false)
  deps.updateStaffUser.mockReset()
  deps.listStaffUsers.mockReset().mockResolvedValue([])
  deps.getStaffUserById.mockReset().mockResolvedValue(null)
  deps.hasStaffDatabase.mockReset().mockReturnValue(true)
  deps.sendStaffApprovalEmail.mockReset().mockResolvedValue({ sent: true, provider: 'resend' })
  deps.listPublicRoleOptions.mockReset().mockResolvedValue([
    { id: 'role_owner', name: 'オーナー', description: '全権限', color: '#d97706' },
    { id: 'role_staff', name: 'スタッフ', description: '通常業務', color: '#64748b' },
  ])
  deps.getStaffRoleById.mockReset().mockResolvedValue({
    id: 'role_staff', name: 'スタッフ', description: '通常業務', color: '#64748b',
    permissions: ['reservations.read'], isSystem: true, isAdmin: false, sortOrder: 40,
  })
  deps.requirePermission.mockReset().mockResolvedValue({
    ok: true,
    session: { email: 'admin@example.com', role: 'admin', userId: 'STU-admin' },
  })
})

afterEach(() => {
  resetRegistrationAttempts()
  vi.unstubAllEnvs()
})

describe('招待なしのスタッフ登録', () => {
  it('招待トークンなしで登録を受け付け、ログイン状態にはしない', async () => {
    const response = await registerRequest(validBody)

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ ok: true, pending: true })
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(deps.registerStaffAccount).toHaveBeenCalledWith({
      email: 'new.staff@example.com', displayName: '新人スタッフ', password: 'secret-passphrase',
    })
  })

  it('権限を送ってきても登録処理へ渡さない（staff固定）', async () => {
    await registerRequest({ ...validBody, role: 'admin', status: 'active' })

    const input = deps.registerStaffAccount.mock.calls[0]?.[0] as Record<string, unknown>
    expect(Object.keys(input).sort()).toEqual(['displayName', 'email', 'password'])
  })

  it('希望役職（requestedRoleId）を登録申請へ渡し、存在しない役職なら400を返す', async () => {
    const okRes = await registerRequest({ ...validBody, requestedRoleId: 'role_instructor' })
    expect(okRes.status).toBe(202)
    expect(deps.registerStaffAccount).toHaveBeenCalledWith({
      email: 'new.staff@example.com',
      displayName: '新人スタッフ',
      password: 'secret-passphrase',
      requestedRoleId: 'role_instructor',
    })

    deps.registerStaffAccount.mockRejectedValueOnce(new Error('ROLE_NOT_FOUND'))
    const badRes = await registerRequest({ ...validBody, requestedRoleId: 'role_unknown' })
    expect(badRes.status).toBe(400)
  })

  it('オーナー（role_owner）を希望しても、承認待ちとして受け付けるだけでログイン状態にしない', async () => {
    vi.stubEnv('SESSION_SECRET', 'staff-registration-test-secret-never-use')

    const res = await registerRequest({ ...validBody, requestedRoleId: 'role_owner' })

    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ ok: true, pending: true })
    expect(res.headers.get('set-cookie')).toBeNull()
    expect(deps.registerStaffAccount).toHaveBeenCalledWith(expect.objectContaining({ requestedRoleId: 'role_owner' }))
    expect(deps.registerInitialAdmin).not.toHaveBeenCalled()
  })

  it.each([undefined, 'role_owner'])('登録済みのメールアドレスでも、希望役職（%s）によらず新規登録と同じ応答を返す', async (requestedRoleId) => {
    deps.registerStaffAccount.mockRejectedValue(new DuplicateStaffAccountError())

    const response = await registerRequest({ ...validBody, ...(requestedRoleId ? { requestedRoleId } : {}) })

    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ ok: true, pending: true })
  })

  it.each([
    [{ ...validBody, email: 'not-an-email' }, 'メールアドレス'],
    [{ ...validBody, displayName: '  ' }, '氏名'],
    [{ ...validBody, password: '1234', passwordConfirmation: '1234' }, 'パスワード'],
    [{ ...validBody, passwordConfirmation: 'different' }, 'パスワード確認'],
  ])('入力が不正なら400を返し、登録しない', async (body, message) => {
    const response = await registerRequest(body)

    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain(message)
    expect(deps.registerStaffAccount).not.toHaveBeenCalled()
  })

  it('STAFF_ADMIN_EMAIL と同じアドレスの登録は、同じ応答を返しつつ作成しない', async () => {
    vi.stubEnv('STAFF_ADMIN_EMAIL', 'New.Staff@example.com')

    const response = await registerRequest(validBody)

    expect(response.status).toBe(202)
    expect(deps.registerStaffAccount).not.toHaveBeenCalled()
  })

  it('DBが未設定なら503を返す', async () => {
    deps.hasStaffDatabase.mockReturnValue(false)

    const response = await registerRequest(validBody)

    expect(response.status).toBe(503)
    expect(deps.registerStaffAccount).not.toHaveBeenCalled()
  })
})

describe('登録画面の役職一覧取得', () => {
  it('希望役職の一覧と、初期設定コード欄を出すかを返す', async () => {
    deps.listPublicRoleOptions.mockResolvedValue([
      { id: 'role_staff', name: 'スタッフ', description: '通常業務', color: '#64748b' },
    ])

    const data = await (await registerOptions()).json()

    expect(data).toEqual({
      roles: [{ id: 'role_staff', name: 'スタッフ', description: '通常業務', color: '#64748b' }],
      adminSetupAvailable: false,
    })
  })

  it('DBから読めないときの組み込み一覧にも、オーナーを含めない', async () => {
    deps.listPublicRoleOptions.mockRejectedValue(new Error('db down'))

    const data = await (await registerOptions()).json()

    expect(data.roles.length).toBeGreaterThan(0)
    expect(data.roles.map((role: { id: string }) => role.id)).not.toContain('role_owner')
    expect(publicRolePresets().map((role) => role.id)).not.toContain('role_owner')
  })
})

describe('初期設定コードによる最初のオーナー登録', () => {
  const setupCode = 'correct-setup-code-1234'
  const adminBody = { ...validBody, email: 'owner@example.com', setupCode }

  beforeEach(() => {
    vi.stubEnv('ADMIN_SETUP_CODE', setupCode)
    vi.stubEnv('SESSION_SECRET', 'staff-registration-test-secret-never-use')
  })

  it('管理者が0人でコードが設定されていれば、コード欄を出す', async () => {
    expect(await (await registerOptions()).json()).toMatchObject({ adminSetupAvailable: true })
  })

  it('管理者がいる、またはコードが短すぎる・未設定なら、コード欄を出さない', async () => {
    deps.hasActiveAdmin.mockResolvedValue(true)
    expect(await (await registerOptions()).json()).toMatchObject({ adminSetupAvailable: false })

    deps.hasActiveAdmin.mockResolvedValue(false)
    vi.stubEnv('ADMIN_SETUP_CODE', 'short')
    expect(await (await registerOptions()).json()).toMatchObject({ adminSetupAvailable: false })
  })

  it('正しいコードならオーナーとして作成し、ログイン状態にする', async () => {
    const response = await registerRequest(adminBody)

    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ ok: true, admin: true })
    expect(response.cookies.get(SESSION_COOKIE)?.value).toBeTruthy()
    expect(deps.registerInitialAdmin).toHaveBeenCalledWith(expect.objectContaining({ email: 'owner@example.com' }))
    expect(deps.registerStaffAccount).not.toHaveBeenCalled()
  })

  it('コードが違えば403で、何も作成しない', async () => {
    const response = await registerRequest({ ...adminBody, setupCode: 'wrong-setup-code-1234' })

    expect(response.status).toBe(403)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(deps.registerInitialAdmin).not.toHaveBeenCalled()
    expect(deps.registerStaffAccount).not.toHaveBeenCalled()
  })

  it('コードが未設定の環境では、どんなコードでもオーナーを作れない', async () => {
    vi.stubEnv('ADMIN_SETUP_CODE', '')

    const blank = await registerRequest({ ...adminBody, setupCode: '   ' })
    const withCode = await registerRequest(adminBody)

    expect(blank.status).toBe(202)
    expect(withCode.status).toBe(403)
    expect(deps.registerInitialAdmin).not.toHaveBeenCalled()
  })

  it('全体の回数上限に達していても、正しいコードなら最初のオーナーを作れる（誤ったコードは429）', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    for (let i = 0; i < 30; i += 1) consumeRegistrationAttempt(`198.51.100.${i}`)

    const wrong = await registerRequest({ ...adminBody, setupCode: 'wrong-setup-code-1234' })
    const correct = await registerRequest(adminBody)

    expect(wrong.status).toBe(429)
    expect(correct.status).toBe(201)
    expect(deps.registerInitialAdmin).toHaveBeenCalledTimes(1)
  })

  it('すでに管理者がいれば、正しいコードでも403', async () => {
    deps.registerInitialAdmin.mockRejectedValue(new AdminAlreadyExistsError())

    const response = await registerRequest(adminBody)

    expect(response.status).toBe(403)
    expect(response.headers.get('set-cookie')).toBeNull()
  })
})

describe('登録の試行回数制限', () => {
  const hour = 60 * 60 * 1000

  it('同じ送信元から1時間に5回を超える登録を拒否し、時間が経てば戻る', () => {
    const now = 1_000_000
    for (let i = 0; i < 5; i += 1) expect(consumeRegistrationAttempt('203.0.113.1', now)).toBe(false)
    expect(consumeRegistrationAttempt('203.0.113.1', now)).toBe(true)
    expect(consumeRegistrationAttempt('203.0.113.2', now)).toBe(false)
    expect(consumeRegistrationAttempt('203.0.113.1', now + hour)).toBe(false)
  })

  it('送信元を毎回変えても、全体で1時間30回を超えたら拒否する', () => {
    const now = 1_000_000
    for (let i = 0; i < 30; i += 1) expect(consumeRegistrationAttempt(`198.51.100.${i}`, now)).toBe(false)
    expect(consumeRegistrationAttempt('198.51.100.200', now)).toBe(true)
    expect(consumeRegistrationAttempt(null, now)).toBe(true)
    expect(consumeRegistrationAttempt('198.51.100.200', now + hour)).toBe(false)
  })

  it('拒否された試行は数えない', () => {
    const now = 1_000_000
    for (let i = 0; i < 5; i += 1) consumeRegistrationAttempt('203.0.113.1', now)
    for (let i = 0; i < 10; i += 1) expect(consumeRegistrationAttempt('203.0.113.1', now)).toBe(true)
    // 拒否分が全体の回数を使っていなければ、残り25回は他の送信元が使える。
    for (let i = 0; i < 25; i += 1) expect(consumeRegistrationAttempt(`198.51.100.${i}`, now)).toBe(false)
  })

  it('送信元IPは Vercel 上でだけ x-real-ip から取り、それ以外ではヘッダーを信用しない', () => {
    const req = new NextRequest('http://localhost/api/auth/register', {
      headers: { 'x-real-ip': '203.0.113.9', 'x-forwarded-for': '1.2.3.4' },
    })
    vi.stubEnv('VERCEL', '')
    expect(registrationClientKey(req)).toBeNull()
    vi.stubEnv('VERCEL', '1')
    expect(registrationClientKey(req)).toBe('203.0.113.9')
  })
})

describe('承認待ちの却下', () => {
  function deleteRequest(body: unknown) {
    return rejectStaff(new NextRequest('http://localhost/api/auth/staff', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }))
  }

  it('承認待ちのアカウントを削除する', async () => {
    deps.deletePendingStaffUser.mockResolvedValue(true)

    const response = await deleteRequest({ id: 'STU-1' })

    expect(response.status).toBe(200)
    expect(deps.deletePendingStaffUser).toHaveBeenCalledWith('STU-1')
  })

  it('承認待ちでない（または存在しない）アカウントは404で、削除扱いにしない', async () => {
    deps.deletePendingStaffUser.mockResolvedValue(false)

    const response = await deleteRequest({ id: 'STU-active' })

    expect(response.status).toBe(404)
  })

  it('IDがなければ400', async () => {
    const response = await deleteRequest({})

    expect(response.status).toBe(400)
    expect(deps.deletePendingStaffUser).not.toHaveBeenCalled()
  })
})

describe('管理者による承認', () => {
  const approvedStaff = {
    id: 'STU-1', email: 'new.staff@example.com', displayName: '新人スタッフ',
    role: 'staff', status: 'active', sessionVersion: 1, lastLoginAt: null,
  }

  it('承認したときだけ本人へ承認メールを送る', async () => {
    deps.updateStaffUser.mockResolvedValue({ staff: approvedStaff, approved: true })

    const response = await patchRequest({ id: 'STU-1', status: 'active' })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ approved: true, mail: { sent: true } })
    expect(deps.sendStaffApprovalEmail).toHaveBeenCalledWith(expect.objectContaining({
      to: 'new.staff@example.com', role: 'staff',
    }))
  })

  it('承認以外の更新ではメールを送らない', async () => {
    deps.updateStaffUser.mockResolvedValue({ staff: { ...approvedStaff, role: 'admin', roleName: 'オーナー' }, approved: false })

    const response = await patchRequest({ id: 'STU-1', role: 'admin' })

    expect(response.status).toBe(200)
    expect(deps.sendStaffApprovalEmail).not.toHaveBeenCalled()
  })

  it('オーナー以外のスタッフ管理者は、オーナー権限の付与やオーナーの変更ができない（権限昇格防止）', async () => {
    deps.requirePermission.mockResolvedValueOnce({
      ok: true,
      session: { email: 'manager@example.com', role: 'staff', userId: 'STU-manager', permissions: ['staff.manage'] },
    })
    deps.getStaffRoleById.mockResolvedValueOnce({
      id: 'role_owner', name: 'オーナー', description: '', color: '#d97706',
      permissions: [], isSystem: true, isAdmin: true, sortOrder: 10,
    })

    const promote = await patchRequest({ id: 'STU-1', roleId: 'role_owner', status: 'active' })
    expect(promote.status).toBe(403)
    expect(deps.updateStaffUser).not.toHaveBeenCalled()
  })
})

describe('スタッフ管理者（オーナー以外）の権限昇格防止', () => {
  const manager = {
    ok: true,
    session: {
      email: 'manager@example.com', role: 'staff', userId: 'STU-manager', sessionVersion: 0,
      permissions: ['staff.manage', 'reservations.read', 'customers.read'],
    },
  }
  const activeStaff = {
    id: 'STU-1', email: 'staff@example.com', displayName: 'スタッフ', role: 'staff', roleId: 'role_reception',
    permissions: ['reservations.read'], status: 'active', sessionVersion: 0, lastLoginAt: null,
  }
  const role = (id: string, permissions: string[]) => ({
    id, name: id, description: '', color: '#64748b', permissions, isSystem: false, isAdmin: false, sortOrder: 50,
  })

  beforeEach(() => {
    deps.requirePermission.mockResolvedValue(manager)
    deps.getStaffUserById.mockResolvedValue(activeStaff)
    deps.updateStaffUser.mockResolvedValue({ staff: activeStaff, approved: false })
  })

  it('自分自身の役職は変更できない', async () => {
    const response = await patchRequest({ id: 'STU-manager', roleId: 'role_manager' })
    expect(response.status).toBe(403)
    expect(deps.updateStaffUser).not.toHaveBeenCalled()
  })

  it('自分自身の利用停止・再開もできない', async () => {
    const response = await patchRequest({ id: 'STU-manager', status: 'active' })
    expect(response.status).toBe(403)
    expect(deps.updateStaffUser).not.toHaveBeenCalled()
  })

  it('自分が持っていない権限（健康情報の閲覧など）を含む役職は付与できない', async () => {
    deps.getStaffRoleById.mockResolvedValue(role('role_manager', ['reservations.read', 'questionnaires.read', 'staff.manage']))
    const response = await patchRequest({ id: 'STU-1', roleId: 'role_manager' })
    expect(response.status).toBe(403)
    expect(deps.updateStaffUser).not.toHaveBeenCalled()
  })

  it('承認待ちの登録を承認するときも、付く役職の権限を確かめる', async () => {
    deps.getStaffUserById.mockResolvedValue({ ...activeStaff, status: 'suspended', roleId: 'role_staff' })
    deps.getStaffRoleById.mockResolvedValue(role('role_staff', ['reservations.read', 'questionnaires.read']))
    const response = await patchRequest({ id: 'STU-1', status: 'active' })
    expect(response.status).toBe(403)
    expect(deps.getStaffRoleById).toHaveBeenCalledWith('role_staff')
    expect(deps.updateStaffUser).not.toHaveBeenCalled()
  })

  it('自分より多くの権限を持つスタッフは停止できない', async () => {
    deps.getStaffUserById.mockResolvedValue({ ...activeStaff, permissions: ['reservations.read', 'questionnaires.read'] })
    const response = await patchRequest({ id: 'STU-1', status: 'suspended' })
    expect(response.status).toBe(403)
    expect(deps.updateStaffUser).not.toHaveBeenCalled()
  })

  it('自分の権限の範囲内の役職なら付与できる', async () => {
    deps.getStaffRoleById.mockResolvedValue(role('role_reception', ['reservations.read', 'customers.read']))
    const response = await patchRequest({ id: 'STU-1', roleId: 'role_reception' })
    expect(response.status).toBe(200)
    expect(deps.updateStaffUser).toHaveBeenCalledTimes(1)
  })

  it('オーナーは従来どおり、どの役職でも付与できる', async () => {
    deps.requirePermission.mockResolvedValue({ ok: true, session: { email: 'admin@example.com', role: 'admin', userId: 'STU-admin' } })
    deps.getStaffRoleById.mockResolvedValue(role('role_manager', ['questionnaires.read', 'staff.manage']))
    const response = await patchRequest({ id: 'STU-1', roleId: 'role_manager' })
    expect(response.status).toBe(200)
  })
})

describe('スタッフ一覧取得で返す登録用 URL（#183 の追補）', () => {
  function getRequest(url = 'https://preview-abc.vercel.app/api/auth/staff') {
    return listStaff(new NextRequest(url, { method: 'GET' }))
  }

  it('APP_BASE_URL があれば、開いているホストではなくそのオリジンで登録用 URL を返す', async () => {
    vi.stubEnv('APP_BASE_URL', 'https://umibudou.example.com/')

    const response = await getRequest()

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      staff: [],
      registrationUrl: 'https://umibudou.example.com/login?mode=register',
    })
  })

  it('APP_BASE_URL が未設定なら、リクエスト元のオリジンで登録用 URL を返す', async () => {
    vi.stubEnv('APP_BASE_URL', '')

    const response = await getRequest('https://project-umibudou-mu.vercel.app/api/auth/staff')

    expect(await response.json()).toMatchObject({ registrationUrl: 'https://project-umibudou-mu.vercel.app/login?mode=register' })
  })

  it('APP_BASE_URL が不正な値なら、リクエスト元のオリジンへ戻す', async () => {
    vi.stubEnv('APP_BASE_URL', 'not a url')

    const response = await getRequest('https://project-umibudou-mu.vercel.app/api/auth/staff')

    expect(await response.json()).toMatchObject({ registrationUrl: 'https://project-umibudou-mu.vercel.app/login?mode=register' })
  })

  it('staff.manage 権限がなければ登録用 URL を返さない', async () => {
    deps.requirePermission.mockResolvedValueOnce({
      ok: false,
      response: new Response(JSON.stringify({ error: 'FORBIDDEN' }), { status: 403 }),
    })

    const response = await getRequest()

    expect(response.status).toBe(403)
    expect(await response.text()).not.toContain('registrationUrl')
    expect(deps.listStaffUsers).not.toHaveBeenCalled()
  })

  it('承認メールのログインリンクも同じ APP_BASE_URL を使う', async () => {
    vi.stubEnv('APP_BASE_URL', 'https://umibudou.example.com')
    deps.updateStaffUser.mockResolvedValue({
      staff: { id: 'STU-1', email: 'new.staff@example.com', displayName: '新人スタッフ', role: 'staff', status: 'active', sessionVersion: 1, lastLoginAt: null },
      approved: true,
    })

    await updateStaff(new NextRequest('https://preview-abc.vercel.app/api/auth/staff', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'STU-1', status: 'active' }),
    }))

    expect(deps.sendStaffApprovalEmail).toHaveBeenCalledWith(expect.objectContaining({
      loginUrl: 'https://umibudou.example.com/login',
    }))
  })
})
