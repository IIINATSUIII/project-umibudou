import { NextRequest } from 'next/server'
import { createSessionToken, SESSION_COOKIE, SESSION_COOKIE_OPTIONS } from '@/lib/session'
import { staffJson } from '@/lib/staffAuth'
import { consumeRegistrationAttempt, registrationClientKey } from '@/lib/registerRateLimit'
import { BUILTIN_ROLE_PRESETS, OWNER_ROLE_ID } from '@/lib/permissions'
import { listPublicRoleOptions } from '@/lib/staffRoles'
import {
  DuplicateStaffAccountError,
  hasStaffDatabase,
  isValidDisplayName,
  isValidStaffEmail,
  normalizeStaffEmail,
  registerStaffAccount,
  validateStaffPassword,
} from '@/lib/staffAccounts'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

function fallbackPublicRoles() {
  return BUILTIN_ROLE_PRESETS.map(({ id, name, description, color }) => ({
    id,
    name,
    description,
    color,
  }))
}

/**
 * GET /api/auth/register — 登録画面で選択できる希望役職の一覧を返す。
 */
export async function GET() {
  const roles = await listPublicRoleOptions().catch(() => fallbackPublicRoles())
  return staffJson({ roles })
}

/**
 * POST /api/auth/register — スタッフ登録申請。
 * オーナー役職（role_owner）が選択された場合は承認なしで有効化し、そのままログイン状態にする。
 * それ以外の役職は staff 固定・承認待ち（suspended）で作成し、セッションCookieは発行しない。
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
  if (!hasStaffDatabase()) return staffJson({ error: '現在アカウント登録を利用できません' }, { status: 503 })
  if (!isValidStaffEmail(email)) return staffJson({ error: 'メールアドレスを正しく入力してください' }, { status: 400 })
  if (!isValidDisplayName(displayName)) return staffJson({ error: '氏名を入力してください' }, { status: 400 })
  if (!validateStaffPassword(password)) return staffJson({ error: 'パスワードは5文字以上256文字以内で入力してください' }, { status: 400 })
  if (password !== confirmation) return staffJson({ error: 'パスワード確認が一致しません' }, { status: 400 })

  // 入力ミスは数えず、アカウント作成に進む試行だけを数える。
  if (process.env.NODE_ENV !== 'test' && consumeRegistrationAttempt(registrationClientKey(req))) {
    return staffJson({ error: '登録の試行回数が多すぎます。しばらく待ってから再度お試しください' }, { status: 429 })
  }

  const accepted = staffJson({ ok: true, pending: true }, { status: 202 })
  // 環境変数で移行する初期管理者のメールアドレスを先に登録され、管理者が作れなくなるのを防ぐ。
  // 外からは区別できないよう、通常の受付と同じ応答を返す。
  if (email === normalizeStaffEmail(process.env.STAFF_ADMIN_EMAIL ?? '')) return accepted
  try {
    const user = await registerStaffAccount({
      email,
      displayName,
      password,
      ...(requestedRoleId ? { requestedRoleId } : {}),
    })
    if (user.status === 'active' && user.role === 'admin') {
      const sessionToken = await createSessionToken(user.email, {
        userId: user.id,
        role: user.role,
        sessionVersion: user.sessionVersion,
      })
      const response = staffJson({ ok: true, admin: true }, { status: 201 })
      response.cookies.set(SESSION_COOKIE, sessionToken, SESSION_COOKIE_OPTIONS)
      return response
    }
    return accepted
  } catch (error) {
    if (error instanceof DuplicateStaffAccountError) {
      if (requestedRoleId === OWNER_ROLE_ID) {
        return staffJson({ error: 'このメールアドレスは既に登録されています' }, { status: 409 })
      }
      // 登録済みかどうかを外部から調べられないよう、新規登録と同じ応答を返す。
      return accepted
    }
    if (error instanceof Error && error.message === 'ROLE_NOT_FOUND') {
      return staffJson({ error: '選択した希望役職が見つかりません' }, { status: 400 })
    }
    console.error('[POST /api/auth/register] AUTH_INTERNAL_ERROR')
    return staffJson({ error: 'アカウントを作成できませんでした' }, { status: 503 })
  }
}
