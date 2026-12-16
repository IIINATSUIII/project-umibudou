import { NextRequest } from 'next/server'
import {
  AuthConfigurationError,
  createSessionToken,
  isNonEmptyString,
  validateCredentials,
  SESSION_COOKIE,
  SESSION_COOKIE_OPTIONS,
  SessionConfigurationError,
} from '@/lib/session'
import { resolveStaffToken, staffJson } from '@/lib/staffAuth'
import {
  canUseLocalStaffAuth,
  getStaffUserByEmail,
  hasStaffDatabase,
  ensureLegacyStaffUser,
  getLocalStaffUserByEmail,
  touchStaffLogin,
  verifyStaffPassword,
  type StaffUser,
} from '@/lib/staffAccounts'
import {
  ALL_PERMISSIONS,
  DEFAULT_STAFF_PERMISSIONS,
  DEFAULT_STAFF_ROLE_ID,
  OWNER_ROLE_ID,
} from '@/lib/permissions'
import { clearLoginFailures, isLoginRateLimited, recordLoginFailure } from '@/lib/loginRateLimit'
import { registrationClientKey } from '@/lib/registerRateLimit'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function invalidLoginRequest() {
  return staffJson(
    { error: 'メールアドレスとパスワードを正しく入力してください' },
    { status: 400 }
  )
}

/** 'inactive' はパスワードは正しいが、承認待ち・停止中でログインできないアカウント。 */
type AuthResult = StaffUser | 'inactive' | null

async function checkStoredAccount(record: { user: StaffUser; passwordHash: string } | null, password: string): Promise<AuthResult | undefined> {
  if (!record) return undefined
  if (!await verifyStaffPassword(password, record.passwordHash)) return null
  return record.user.status === 'active' ? record.user : 'inactive'
}

async function authenticateStaff(email: string, password: string): Promise<AuthResult> {
  const legacyUser = (): StaffUser | null => {
    if (!validateCredentials(email, password)) return null
    const isAdmin = process.env.STAFF_ADMIN_EMAIL?.trim().toLowerCase() === email.trim().toLowerCase()
    return {
      id: '',
      email,
      displayName: email,
      role: isAdmin ? 'admin' : 'staff',
      roleId: isAdmin ? OWNER_ROLE_ID : DEFAULT_STAFF_ROLE_ID,
      roleName: isAdmin ? 'オーナー' : 'スタッフ',
      roleColor: isAdmin ? '#d97706' : '#64748b',
      permissions: isAdmin ? [...ALL_PERMISSIONS] : [...DEFAULT_STAFF_PERMISSIONS],
      requestedRoleId: null,
      requestedRoleName: null,
      requestedRoleColor: null,
      status: 'active',
      sessionVersion: 0,
      lastLoginAt: null,
    }
  }

  if (!hasStaffDatabase()) {
    const local = await checkStoredAccount(await getLocalStaffUserByEmail(email), password)
    if (local) return local
    return legacyUser()
  }

  try {
    const stored = await checkStoredAccount(await getStaffUserByEmail(email), password)
    if (stored !== undefined) return stored

    // 既存の環境変数アカウントを、最初のログイン時にハッシュ化してDBへ移行する。
    // STAFF_ADMIN_EMAILを設定したアカウントだけが移行後の管理者になる。
    let matchesLegacyCredentials: boolean
    try {
      matchesLegacyCredentials = validateCredentials(email, password)
    } catch (error) {
      // DB-managed accounts do not require legacy environment credentials.
      if (error instanceof AuthConfigurationError) return null
      throw error
    }
    if (!matchesLegacyCredentials) return null
    return ensureLegacyStaffUser(email, password)
  } catch (error) {
    // 開発環境では、DBが未起動でもローカル登録済みアカウント／環境変数アカウントを使える。
    // 本番ではDB障害を認証成功として扱わない。
    if (!canUseLocalStaffAuth()) throw error
    const local = await checkStoredAccount(await getLocalStaffUserByEmail(email), password)
    if (local) return local
    return legacyUser()
  }
}

/** POST /api/auth — ログイン */
export async function POST(req: NextRequest) {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return invalidLoginRequest()
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return invalidLoginRequest()
  }
  const { email, password } = body as Record<string, unknown>
  if (!isNonEmptyString(email) || !isNonEmptyString(password)) {
    return invalidLoginRequest()
  }

  try {
    // 送信元IPは信頼できる環境（Vercel）でだけ使う。それ以外はメールアドレス単位で制限する
    const client = registrationClientKey(req)
    if (process.env.NODE_ENV !== 'test' && isLoginRateLimited(email, client)) {
      return staffJson({ error: '試行回数が多すぎます。しばらく待ってから再度お試しください' }, { status: 429 })
    }
    const user = await authenticateStaff(email, password)
    if (user === 'inactive') {
      if (process.env.NODE_ENV !== 'test') clearLoginFailures(email)
      return staffJson(
        { error: 'このアカウントは管理者の承認待ち、または利用停止中です。管理者に確認してください' },
        { status: 403 }
      )
    }
    if (!user) {
      if (process.env.NODE_ENV !== 'test') recordLoginFailure(email, client)
      return staffJson(
        { error: 'メールアドレスまたはパスワードが正しくありません' },
        { status: 401 }
      )
    }

    if (process.env.NODE_ENV !== 'test') clearLoginFailures(email)
    if (user.id) await touchStaffLogin(user.id)
    const token = user.id
      ? await createSessionToken(user.email, {
        userId: user.id,
        role: user.role,
        sessionVersion: user.sessionVersion,
      })
      : await createSessionToken(user.email, { role: user.role })
    const res = staffJson(user.id
      ? { ok: true, email: user.email, role: user.role }
      : { ok: true, email: user.email })
    res.cookies.set(SESSION_COOKIE, token, SESSION_COOKIE_OPTIONS)
    return res
  } catch (error) {
    // 認証設定・パスワード・JWTを応答やログへ含めない。
    if (error instanceof AuthConfigurationError || error instanceof SessionConfigurationError) {
      console.error('[auth] AUTH_CONFIGURATION_INVALID')
      return staffJson(
        { error: '現在ログインを利用できません。時間をおいて再度お試しください' },
        { status: 503 }
      )
    }
    console.error('[auth] AUTH_INTERNAL_ERROR')
    return staffJson(
      { error: 'ログイン処理に失敗しました。時間をおいて再度お試しください' },
      { status: 500 }
    )
  }
}

/** DELETE /api/auth — ログアウト */
export async function DELETE() {
  const res = staffJson({ ok: true })
  res.cookies.delete(SESSION_COOKIE)
  return res
}

/** GET /api/auth — 現在のユーザー情報を返す */
export async function GET(req: NextRequest) {
  const token = req.cookies.get(SESSION_COOKIE)?.value
  if (!token) return staffJson({ user: null })

  try {
    const payload = await resolveStaffToken(token)
    const response = staffJson({ user: payload })
    if (!payload) response.cookies.delete(SESSION_COOKIE)
    return response
  } catch {
    console.error('[GET /api/auth] AUTH_UNAVAILABLE')
    return staffJson({ error: 'AUTH_UNAVAILABLE' }, { status: 503 })
  }
}

