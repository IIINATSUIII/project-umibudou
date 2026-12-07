import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { store } from '@/lib/dataStore'
import { buildVisitHistory } from '@/lib/visitHistory'
import { RateLimitedError } from '@/lib/withRetry'
import { MSG } from '@/lib/messages'

export const dynamic = 'force-dynamic'

/**
 * GET /api/questionnaires/visit-history?id=<問診ID> — 受付画面に出す初回／再来店（Issue #96）。
 * 顧客台帳の中身は返さず、来店回数（今回を除く）と前回のダイブ日だけを返す。
 */
export async function GET(req: NextRequest) {
  const auth = await requirePermission(req, 'questionnaires.read')
  if (!auth.ok) return auth.response

  const id = req.nextUrl.searchParams.get('id')?.trim() ?? ''
  if (!id || id.length > 128) {
    return staffJson({ error: '問診票を指定してください。' }, { status: 400 })
  }

  try {
    const [questionnaires, reservations, customers, roster] = await Promise.all([
      store.getQuestionnaires(),
      store.getReservations(),
      store.getCustomers(),
      store.getRoster(),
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
