import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { listAssignableStaff, StaffAuthDatabaseError } from '@/lib/staffAccounts'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

/** GET /api/reservations/staff — 予約の担当スタッフ選択肢（承認済み・有効スタッフのIDと氏名のみ） */
export async function GET(req: NextRequest) {
  const auth = await requirePermission(req, 'reservations.write')
  if (!auth.ok) return auth.response

  try {
    const staff = await listAssignableStaff()
    return staffJson({ staff })
  } catch (error) {
    if (error instanceof StaffAuthDatabaseError) {
      return staffJson({ error: 'AUTH_UNAVAILABLE' }, { status: 503 })
    }
    console.error('[GET /api/reservations/staff]', error)
    return staffJson({ error: '担当スタッフ一覧を取得できませんでした' }, { status: 503 })
  }
}
