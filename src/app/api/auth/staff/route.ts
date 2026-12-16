import { NextRequest } from 'next/server'
import { resolveAppUrl } from '@/lib/appBaseUrl'
import { STAFF_REGISTER_LOGIN_PATH } from '@/lib/staffLoginDestination'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { sendStaffApprovalEmail } from '@/lib/staffEmail'
import { getStaffRoleById } from '@/lib/staffRoles'
import {
  deletePendingStaffUser,
  getStaffUserById,
  hasStaffDatabase,
  listStaffUsers,
  LastAdminError,
  updateStaffUser,
} from '@/lib/staffAccounts'
import type { StaffRole } from '@/lib/session'
import type { StaffStatus } from '@/lib/staffAccounts'
import { DEFAULT_STAFF_ROLE_ID, hasPermission, type PermissionKey } from '@/lib/permissions'

export const dynamic = 'force-dynamic'

/** 操作するスタッフが、指定した権限をすべて持っているか */
function coversPermissions(actor: Parameters<typeof hasPermission>[0], permissions: readonly PermissionKey[]): boolean {
  return permissions.every((permission) => hasPermission(actor, permission))
}
export const runtime = 'nodejs'

function getLoginUrl(req: NextRequest): string {
  return resolveAppUrl('/login', req.url)
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission(req, 'staff.manage')
  if (!auth.ok) return auth.response
  if (!hasStaffDatabase()) return staffJson({ error: 'AUTH_UNAVAILABLE' }, { status: 503 })
  try {
    return staffJson({
      staff: await listStaffUsers(),
      // 承認メールのログインリンクと同じく APP_BASE_URL を優先して、共有用の登録 URL を返す。
      registrationUrl: resolveAppUrl(STAFF_REGISTER_LOGIN_PATH, req.url),
    })
  }
  catch { return staffJson({ error: 'スタッフ一覧を取得できませんでした' }, { status: 503 }) }
}

export async function PATCH(req: NextRequest) {
  const auth = await requirePermission(req, 'staff.manage')
  if (!auth.ok) return auth.response
  let body: unknown
  try { body = await req.json() } catch { return staffJson({ error: '入力形式が不正です' }, { status: 400 }) }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return staffJson({ error: '入力形式が不正です' }, { status: 400 })
  const input = body as Record<string, unknown>
  const id = typeof input.id === 'string' ? input.id : ''
  const role = input.role
  const roleId = typeof input.roleId === 'string' ? input.roleId.trim() : undefined
  const status = input.status
  if (
    !id ||
    (role !== undefined && role !== 'admin' && role !== 'staff') ||
    (input.roleId !== undefined && !roleId) ||
    (status !== undefined && status !== 'active' && status !== 'suspended')
  ) {
    return staffJson({ error: '更新内容が不正です' }, { status: 400 })
  }

  // オーナー以外のスタッフ管理者は、オーナー権限の付与や既存オーナーの変更を行えない（権限昇格防止）。
  // さらに、自分自身の変更と、自分が持っていない権限を含む役職の付与・自分より強い権限を持つスタッフの変更も行えない。
  if (auth.session.role !== 'admin') {
    if (role === 'admin') {
      return staffJson({ error: 'オーナー権限の付与はオーナーのみが行えます' }, { status: 403 })
    }
    if (auth.session.userId && id === auth.session.userId) {
      return staffJson({ error: '自分自身の役職・利用状態は変更できません。オーナーに依頼してください' }, { status: 403 })
    }
    try {
      const existing = await getStaffUserById(id)
      if (existing?.role === 'admin') {
        return staffJson({ error: 'オーナーアカウントの変更はオーナーのみが行えます' }, { status: 403 })
      }
      if (existing && existing.status === 'active' && !coversPermissions(auth.session, existing.permissions ?? [])) {
        return staffJson({ error: '自分より多くの権限を持つスタッフは変更できません' }, { status: 403 })
      }
      // 役職を変える・利用を開始（承認・再開）すると、その役職の権限が付く。付く権限が自分の範囲内か確かめる。
      if (roleId !== undefined || role !== undefined || status === 'active') {
        const nextRoleId = roleId ?? (role !== undefined ? DEFAULT_STAFF_ROLE_ID : existing?.roleId || DEFAULT_STAFF_ROLE_ID)
        const targetRole = await getStaffRoleById(nextRoleId)
        if (!targetRole) return staffJson({ error: '指定された役職が見つかりません' }, { status: 400 })
        if (targetRole.isAdmin) {
          return staffJson({ error: 'オーナー権限の付与はオーナーのみが行えます' }, { status: 403 })
        }
        if (!coversPermissions(auth.session, targetRole.permissions)) {
          return staffJson({ error: '自分が持っていない権限を含む役職は付与できません' }, { status: 403 })
        }
      }
    } catch {
      return staffJson({ error: 'スタッフを更新できませんでした' }, { status: 503 })
    }
  }

  try {
    const { staff, approved } = await updateStaffUser({
      id,
      role: role as StaffRole | undefined,
      roleId,
      status: status as StaffStatus | undefined,
    })
    if (!approved) return staffJson({ staff })
    const mail = await sendStaffApprovalEmail({
      to: staff.email,
      displayName: staff.displayName,
      role: staff.role,
      roleName: staff.roleName,
      loginUrl: getLoginUrl(req),
    })
    if (!mail.sent) console.warn(`[PATCH /api/auth/staff] approval email was not sent: ${mail.reason}`)
    return staffJson({ staff, approved, mail })
  } catch (error) {
    if (error instanceof LastAdminError) return staffJson({ error: '最後のオーナーは停止・降格できません' }, { status: 409 })
    if (error instanceof Error && error.message === 'STAFF_NOT_FOUND') return staffJson({ error: 'スタッフが見つかりません' }, { status: 404 })
    if (error instanceof Error && error.message === 'ROLE_NOT_FOUND') return staffJson({ error: '指定された役職が見つかりません' }, { status: 400 })
    return staffJson({ error: 'スタッフを更新できませんでした' }, { status: 503 })
  }
}

/** DELETE /api/auth/staff — 承認待ちの登録を却下して削除する（スタッフ管理権限が必要）。 */
export async function DELETE(req: NextRequest) {
  const auth = await requirePermission(req, 'staff.manage')
  if (!auth.ok) return auth.response
  let body: unknown
  try { body = await req.json() } catch { return staffJson({ error: '入力形式が不正です' }, { status: 400 }) }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return staffJson({ error: '入力形式が不正です' }, { status: 400 })
  const id = typeof (body as Record<string, unknown>).id === 'string' ? (body as Record<string, string>).id : ''
  if (!id) return staffJson({ error: '削除対象が不正です' }, { status: 400 })
  if (!hasStaffDatabase()) return staffJson({ error: 'AUTH_UNAVAILABLE' }, { status: 503 })
  try {
    if (!await deletePendingStaffUser(id)) {
      return staffJson({ error: '承認待ちのアカウントが見つかりません' }, { status: 404 })
    }
    return staffJson({ ok: true })
  } catch {
    console.error('[DELETE /api/auth/staff] AUTH_INTERNAL_ERROR')
    return staffJson({ error: '登録を却下できませんでした' }, { status: 503 })
  }
}
