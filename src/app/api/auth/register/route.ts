import { NextRequest } from 'next/server'
import { createSessionToken, SESSION_COOKIE, SESSION_COOKIE_OPTIONS } from '@/lib/session'
import { staffJson } from '@/lib/staffAuth'
import { consumeRegistrationAttempt, registrationClientKey } from '@/lib/registerRateLimit'
import { isAdminSetupCodeConfigured, verifyAdminSetupCode } from '@/lib/adminSetupCode'
import { listPublicRoleOptions, publicRolePresets } from '@/lib/staffRoles'
import {
  AdminAlreadyExistsError,
  DuplicateStaffAccountError,
  hasActiveAdmin,
  hasStaffDatabase,
  isValidDisplayName,
  isValidStaffEmail,
  normalizeStaffEmail,
  registerInitialAdmin,
  registerStaffAccount,
  validateStaffPassword,
  PASSWORD_MIN_LENGTH,
} from '@/lib/staffAccounts'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const SETUP_REJECTED = '初期設定コードが正しくないか、管理者がすでに登録されています'

/** 有効な管理者が1人もおらず、ADMIN_SETUP_CODE が設定されている場合だけ、初期設定コード欄を出す。 */
async function adminSetupAvailable(): Promise<boolean> {
  if (!hasStaffDatabase() || !isAdminSetupCodeConfigured()) return false
  try {
    return !await hasActiveAdmin()
  } catch {
    console.error('[GET /api/auth/register] AUTH_INTERNAL_ERROR')
    return false
  }
}

/**
 * GET /api/auth/register — 登録画面で選択できる希望役職（オーナーを除く）と、初期設定コード欄を出すかどうか。
 */
export async function GET() {
  const [roles, setupAvailable] = await Promise.all([
    listPublicRoleOptions().catch(() => publicRolePresets()),
    adminSetupAvailable(),
  ])
  return staffJson({ roles, adminSetupAvailable: setupAvailable })
}

/**
 * POST /api/auth/register — スタッフ登録申請。
 * どの役職を希望しても staff 固定・承認待ち（suspended）で作成し、希望役職だけを記録する。セッションCookieは発行しない。
 * 管理者が0人のときに正しい初期設定コードを添えた場合だけ、承認済みのオーナーとして作成してログインさせる。
 */
export async function POST(req: NextRequest) {
  let body: unknown
  try { body = await req.json() } catch { return staffJson({ error: '入力形式が不正です' }, { status: 400 }) }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return staffJson({ error: '入力形式が不正です' }, { status: 400 })
  }
  const input = body as Record<string, unknown>
  const email = typeof input.email === 'string' ? normalizeStaffEmail(input.email) : ''
  const displayName = typeof input.displayName === 'string' ? input.displayName : ''
  const password = typeof input.password === 'string' ? input.password : ''
  const confirmation = typeof input.passwordConfirmation === 'string' ? input.passwordConfirmation : ''
  const requestedRoleId = typeof input.requestedRoleId === 'string' ? input.requestedRoleId.trim() : ''
  const setupCode = typeof input.setupCode === 'string' ? input.setupCode.trim() : ''
  if (!hasStaffDatabase()) return staffJson({ error: '現在アカウント登録を利用できません' }, { status: 503 })
  if (!isValidStaffEmail(email)) return staffJson({ error: 'メールアドレスを正しく入力してください' }, { status: 400 })
  if (!isValidDisplayName(displayName)) return staffJson({ error: '氏名を入力してください' }, { status: 400 })
  if (!validateStaffPassword(password)) return staffJson({ error: `パスワードは${PASSWORD_MIN_LENGTH}文字以上256文字以内で入力してください` }, { status: 400 })
  if (password !== confirmation) return staffJson({ error: 'パスワード確認が一致しません' }, { status: 400 })

  // 正しい初期設定コードは回数制限の対象外にする。登録スパムで全体の上限が埋まっても、
  // 最初のオーナーを作れなくならないようにするため（誤ったコードは数えるので総当たりは制限される）。
  const setupCodeAccepted = setupCode !== '' && verifyAdminSetupCode(setupCode)
  // 入力ミスは数えず、アカウント作成や初期設定コードの照合に進む試行だけを数える。
  if (!setupCodeAccepted && process.env.NODE_ENV !== 'test' && consumeRegistrationAttempt(registrationClientKey(req))) {
    return staffJson({ error: '登録の試行回数が多すぎます。しばらく待ってから再度お試しください' }, { status: 429 })
  }

  if (setupCode) {
    if (!setupCodeAccepted) return staffJson({ error: SETUP_REJECTED }, { status: 403 })
    return registerOwner({ email, displayName, password })
  }

  const accepted = staffJson({ ok: true, pending: true }, { status: 202 })
  // 環境変数で移行する初期管理者のメールアドレスを先に登録され、管理者が作れなくなるのを防ぐ。
  // 外からは区別できないよう、通常の受付と同じ応答を返す。
  if (email === normalizeStaffEmail(process.env.STAFF_ADMIN_EMAIL ?? '')) return accepted
  try {
    await registerStaffAccount({
      email,
      displayName,
      password,
      ...(requestedRoleId ? { requestedRoleId } : {}),
    })
    return accepted
  } catch (error) {
    // 登録済みかどうかを外部から調べられないよう、希望役職によらず新規登録と同じ応答を返す。
    if (error instanceof DuplicateStaffAccountError) return accepted
    if (error instanceof Error && error.message === 'ROLE_NOT_FOUND') {
      return staffJson({ error: '選択した希望役職が見つかりません' }, { status: 400 })
    }
    console.error('[POST /api/auth/register] AUTH_INTERNAL_ERROR')
    return staffJson({ error: 'アカウントを作成できませんでした' }, { status: 503 })
  }
}

/** 初期設定コードを確認済みの登録だけを渡す。管理者0人の判定はロックの中で行う。 */
async function registerOwner(input: { email: string; displayName: string; password: string }) {
  try {
    const user = await registerInitialAdmin(input)
    const sessionToken = await createSessionToken(user.email, {
      userId: user.id,
      role: user.role,
      sessionVersion: user.sessionVersion,
    })
    const response = staffJson({ ok: true, admin: true }, { status: 201 })
    response.cookies.set(SESSION_COOKIE, sessionToken, SESSION_COOKIE_OPTIONS)
    return response
  } catch (error) {
    if (error instanceof AdminAlreadyExistsError) return staffJson({ error: SETUP_REJECTED }, { status: 403 })
    if (error instanceof DuplicateStaffAccountError) return staffJson({ error: 'このメールアドレスは既に登録されています' }, { status: 409 })
    console.error('[POST /api/auth/register] AUTH_INTERNAL_ERROR')
    return staffJson({ error: 'アカウントを作成できませんでした' }, { status: 503 })
  }
}
