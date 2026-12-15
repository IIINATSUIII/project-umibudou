import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { getQuestionnairesForList, getReservationsForList } from '@/lib/listReads'
import { toQuestionnaireListItems } from '@/lib/questionnaireList'
import { RateLimitedError } from '@/lib/withRetry'
import { MSG } from '@/lib/messages'
import { USE_POSTGRES } from '@/lib/dataStore'

export const runtime = 'nodejs'

export const dynamic = 'force-dynamic'

/**
 * GET /api/questionnaires/summary — 問診票管理画面の一覧（Issue #126）
 * 予約のダイブ日・コースをサーバー側で結合するため、予約の閲覧権限がない役職でも一覧を使える。
 * 健康情報は要注意の件数だけを返し、申告の中身・住所・緊急連絡先は返さない。
 * ?id= を付けると、その問診票1件だけを（配列で）返す。?fresh=1 はキャッシュを使わず最新を読む。
 */
export async function GET(req: NextRequest) {
  const auth = await requirePermission(req, 'questionnaires.read')
  if (!auth.ok) return auth.response

  try {
    const id = req.nextUrl.searchParams.get('id')?.trim() ?? ''
    if (id.length > 200) return staffJson({ error: '問診票IDが不正です' }, { status: 400 })
    const fresh = req.nextUrl.searchParams.get('fresh') === '1'
    const [questionnaires, reservations] = await Promise.all([
      getQuestionnairesForList({ fresh }),
      getReservationsForList({ fresh }),
    ])
    const targets = id ? questionnaires.filter((questionnaire) => questionnaire.id === id) : questionnaires
    return staffJson(toQuestionnaireListItems(targets, reservations, { includePending: USE_POSTGRES }))
  } catch (err) {
    console.error('[GET /api/questionnaires/summary]', err)
    if (err instanceof RateLimitedError)
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    return staffJson({ error: 'Failed to fetch questionnaires' }, { status: 500 })
  }
}
