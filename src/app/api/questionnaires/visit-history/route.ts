import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { hasPermission } from '@/lib/permissions'
import {
  getCustomersForList,
  getQuestionnairesForList,
  getReservationsForList,
  getRosterForList,
} from '@/lib/listReads'
import { buildVisitHistory } from '@/lib/visitHistory'
import { RateLimitedError } from '@/lib/withRetry'
import { MSG } from '@/lib/messages'

export const dynamic = 'force-dynamic'

/**
 * GET /api/questionnaires/visit-history?id=<問診ID> — 受付画面に出す初回／再来店（Issue #96）。
 * 顧客台帳の中身は返さず、来店回数（今回を除く）と前回のダイブ日だけを返す。
 * 台帳由来の情報なので、問診の閲覧権限に加えて顧客台帳の閲覧権限も必要。
 * 受付が混む時間帯に何度も呼ばれるため、Sheetsでは一覧用の短期キャッシュを通して読む。
 */
export async function GET(req: NextRequest) {
  const auth = await requirePermission(req, 'questionnaires.read')
  if (!auth.ok) return auth.response
  if (!hasPermission(auth.session, 'customers.read')) {
    return staffJson(
      { error: 'この操作を行う権限がありません', requiredPermission: 'customers.read' },
      { status: 403 },
    )
  }

  const id = req.nextUrl.searchParams.get('id')?.trim() ?? ''
  if (!id || id.length > 128) {
    return staffJson({ error: '問診票を指定してください。' }, { status: 400 })
  }

  try {
    const [questionnaires, reservations, customers, roster] = await Promise.all([
      getQuestionnairesForList(),
      getReservationsForList(),
      getCustomersForList(),
      getRosterForList(),
    ])
    const questionnaire = questionnaires.find((q) => q.id === id)
    if (!questionnaire) {
      return staffJson({ error: 'MSG-11：該当する問診情報が見つかりません。' }, { status: 404 })
    }
    const reservation = reservations.find((r) => r.id === questionnaire.reservationId)
    return staffJson(buildVisitHistory(questionnaire, reservation, customers, questionnaires, roster))
  } catch (error) {
    if (error instanceof RateLimitedError) {
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    }
    console.error('[GET /api/questionnaires/visit-history]', error)
    return staffJson({ error: '来店履歴を確認できませんでした。' }, { status: 500 })
  }
}
