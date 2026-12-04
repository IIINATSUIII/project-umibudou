import { NextRequest } from 'next/server'
import { requireAdminSession, requireAnyPermission, staffJson } from '@/lib/staffAuth'
import { hasStaffDatabase } from '@/lib/staffAccounts'
import {
  isValidRoleColor,
  isValidRoleDescription,
  isValidRoleName,
  normalizePermissions,
} from '@/lib/permissions'
import {
  createStaffRole,
  deleteStaffRole,
  DuplicateRoleNameError,
  listStaffRoles,
  RoleInUseError,
  RoleNotFoundError,
  SystemRoleProtectedError,
  updateStaffRole,
} from '@/lib/staffRoles'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** GET /api/auth/roles — 役職一覧と所属人数を取得（スタッフ管理または役職管理権限が必要）。 */
export async function GET(req: NextRequest) {
  const auth = await requireAnyPermission(req, ['staff.manage', 'roles.manage'])
  if (!auth.ok) return auth.response
  if (!hasStaffDatabase()) return staffJson({ error: 'AUTH_UNAVAILABLE' }, { status: 503 })
  try {
    return staffJson({ roles: await listStaffRoles() })
  } catch {
    console.error('[GET /api/auth/roles] AUTH_INTERNAL_ERROR')
    return staffJson({ error: '役職一覧を取得できませんでした' }, { status: 503 })
  }
}

/** POST /api/auth/roles — 新しいカスタム役職を作成（オーナーのみ）。 */
export async function POST(req: NextRequest) {
  const auth = await requireAdminSession(req)
  if (!auth.ok) return auth.response
  if (!hasStaffDatabase()) return staffJson({ error: 'AUTH_UNAVAILABLE' }, { status: 503 })

  let body: unknown
  try { body = await req.json() } catch { return staffJson({ error: '入力形式が不正です' }, { status: 400 }) }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return staffJson({ error: '入力形式が不正です' }, { status: 400 })
  }
  const input = body as Record<string, unknown>
  if (!isValidRoleName(input.name)) {
    return staffJson({ error: '役職名は1文字以上40文字以内で入力してください' }, { status: 400 })
  }
  if (input.description !== undefined && !isValidRoleDescription(input.description)) {
    return staffJson({ error: '説明は200文字以内で入力してください' }, { status: 400 })
  }
  if (input.color !== undefined && !isValidRoleColor(input.color)) {
    return staffJson({ error: 'カラーは #RRGGBB 形式で指定してください' }, { status: 400 })
  }

  try {
    const role = await createStaffRole({
      name: input.name,
      description: typeof input.description === 'string' ? input.description : '',
      color: typeof input.color === 'string' ? input.color : '#64748b',
      permissions: normalizePermissions(input.permissions),
    })
    return staffJson({ role }, { status: 201 })
  } catch (error) {
    if (error instanceof DuplicateRoleNameError) {
      return staffJson({ error: '同じ名前の役職がすでに存在します' }, { status: 409 })
    }
    console.error('[POST /api/auth/roles] AUTH_INTERNAL_ERROR')
    return staffJson({ error: '役職を作成できませんでした' }, { status: 503 })
  }
}

/** PATCH /api/auth/roles — 役職の名前・説明・カラー・権限を更新（オーナーのみ）。 */
export async function PATCH(req: NextRequest) {
  const auth = await requireAdminSession(req)
  if (!auth.ok) return auth.response
  if (!hasStaffDatabase()) return staffJson({ error: 'AUTH_UNAVAILABLE' }, { status: 503 })

  let body: unknown
  try { body = await req.json() } catch { return staffJson({ error: '入力形式が不正です' }, { status: 400 }) }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return staffJson({ error: '入力形式が不正です' }, { status: 400 })
  }
  const input = body as Record<string, unknown>
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  if (!id) return staffJson({ error: '役職IDが不正です' }, { status: 400 })
  if (input.name !== undefined && !isValidRoleName(input.name)) {
    return staffJson({ error: '役職名は1文字以上40文字以内で入力してください' }, { status: 400 })
  }
  if (input.description !== undefined && !isValidRoleDescription(input.description)) {
    return staffJson({ error: '説明は200文字以内で入力してください' }, { status: 400 })
  }
  if (input.color !== undefined && !isValidRoleColor(input.color)) {
    return staffJson({ error: 'カラーは #RRGGBB 形式で指定してください' }, { status: 400 })
  }

  try {
    const role = await updateStaffRole({
      id,
      ...(input.name !== undefined ? { name: input.name as string } : {}),
      ...(input.description !== undefined ? { description: input.description as string } : {}),
      ...(input.color !== undefined ? { color: input.color as string } : {}),
      ...(input.permissions !== undefined ? { permissions: normalizePermissions(input.permissions) } : {}),
    })
    return staffJson({ role })
  } catch (error) {
    if (error instanceof RoleNotFoundError) return staffJson({ error: '役職が見つかりません' }, { status: 404 })
    if (error instanceof DuplicateRoleNameError) return staffJson({ error: '同じ名前の役職がすでに存在します' }, { status: 409 })
    console.error('[PATCH /api/auth/roles] AUTH_INTERNAL_ERROR')
    return staffJson({ error: '役職を更新できませんでした' }, { status: 503 })
  }
}

/** DELETE /api/auth/roles — カスタム役職を削除（オーナーのみ）。 */
export async function DELETE(req: NextRequest) {
  const auth = await requireAdminSession(req)
  if (!auth.ok) return auth.response
  if (!hasStaffDatabase()) return staffJson({ error: 'AUTH_UNAVAILABLE' }, { status: 503 })

  let body: unknown
  try { body = await req.json() } catch { return staffJson({ error: '入力形式が不正です' }, { status: 400 }) }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return staffJson({ error: '入力形式が不正です' }, { status: 400 })
  }
  const input = body as Record<string, unknown>
  const id = typeof input.id === 'string' ? input.id.trim() : ''
  const fallbackRoleId = typeof input.fallbackRoleId === 'string' ? input.fallbackRoleId.trim() : undefined
  if (!id) return staffJson({ error: '削除対象が不正です' }, { status: 400 })

  try {
    await deleteStaffRole({ id, fallbackRoleId })
    return staffJson({ ok: true })
  } catch (error) {
    if (error instanceof RoleNotFoundError) return staffJson({ error: '役職が見つかりません' }, { status: 404 })
    if (error instanceof SystemRoleProtectedError) {
      return staffJson({ error: 'システム標準の役職は削除できません' }, { status: 409 })
    }
    if (error instanceof RoleInUseError) {
      return staffJson({ error: 'この役職が割り当てられているスタッフがいます。移行先の役職を指定してください' }, { status: 409 })
    }
    console.error('[DELETE /api/auth/roles] AUTH_INTERNAL_ERROR')
    return staffJson({ error: '役職を削除できませんでした' }, { status: 503 })
  }
}
