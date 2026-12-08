import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { hasPermission } from '@/lib/permissions'
import { store } from '@/lib/dataStore'
import { DataStoreConflictError } from '@/lib/dataStoreErrors'
import { withStoreWriteLock, StoreBusyError } from '@/lib/storeLock'
import { getCustomersForList, getQuestionnairesForList, getRosterForList } from '@/lib/listReads'
import {
  buildVisitCountReview,
  rosterAlignedVisitUpdate,
  rosterSummaryOf,
  validateManualVisit,
  visitCountReviewMark,
} from '@/lib/visitCountReview'
import type { Customer } from '@/types'
import { nextUpdatedAt } from '@/lib/updateVersion'
import { RateLimitedError } from '@/lib/withRetry'
import { MSG } from '@/lib/messages'

export const dynamic = 'force-dynamic'

function forbiddenWithoutRoster(session: Parameters<typeof hasPermission>[0]) {
  return hasPermission(session, 'roster.read')
    ? null
    : staffJson(
      { error: 'この操作を行う権限がありません', requiredPermission: 'roster.read' },
      { status: 403 },
    )
}

/**
 * GET /api/customers/visit-review — 台帳の来店回数と名簿の受付数がずれている顧客の一覧（Issue #147）。
 * 台帳と名簿の両方を突き合わせるため、顧客台帳と名簿の閲覧権限が必要。
 */
export async function GET(req: NextRequest) {
  const auth = await requirePermission(req, 'customers.read')
  if (!auth.ok) return auth.response
  const forbidden = forbiddenWithoutRoster(auth.session)
  if (forbidden) return forbidden

  try {
    const [customers, roster, questionnaires] = await Promise.all([
      getCustomersForList(),
      getRosterForList(),
      getQuestionnairesForList(),
    ])
    return staffJson({ rows: buildVisitCountReview(customers, roster, questionnaires) })
  } catch (error) {
    if (error instanceof RateLimitedError) {
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    }
    console.error('[GET /api/customers/visit-review]', error)
    return staffJson({ error: '見直しリストを読み込めませんでした。' }, { status: 500 })
  }
}

/**
 * POST /api/customers/visit-review — 1人の顧客の来店回数を見直す（Issue #147）。
 * body: { customerId, expectedUpdatedAt, action, visitCount?, lastVisit? }
 * - action 'align'：来店回数・加算済み予約・最終来店日を名簿に合わせる
 * - action 'set'：来店回数・最終来店日を入力した値にする（アプリ導入前の来店を含む回数など）。確認済みとして記録する
 * - action 'keep'：今の回数のままでよいと記録し、どちらかの回数が変わるまで一覧に出さない
 * 一覧を開いた後に台帳が変わっていたら 409 で確認を促す。
 */
export async function POST(req: NextRequest) {
  const auth = await requirePermission(req, 'customers.write')
  if (!auth.ok) return auth.response
  const forbidden = forbiddenWithoutRoster(auth.session)
  if (forbidden) return forbidden

  const body: unknown = await req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return staffJson({ error: 'INVALID_REQUEST', message: '入力内容を確認してください。' }, { status: 400 })
  }
  const { customerId, expectedUpdatedAt, action = 'align' } = body as Record<string, unknown>
  if (typeof customerId !== 'string' || !customerId || customerId.length > 128 || typeof expectedUpdatedAt !== 'string') {
    return staffJson({ error: 'INVALID_REQUEST', message: '顧客を指定してください。' }, { status: 400 })
  }
  if (action !== 'align' && action !== 'set' && action !== 'keep') {
    return staffJson({ error: 'INVALID_REQUEST', message: '操作を指定してください。' }, { status: 400 })
  }
  const reviewedBy = auth.session.displayName
    ? `${auth.session.displayName} (${auth.session.email})`
    : auth.session.email

  try {
    return await withStoreWriteLock(async () => {
      // 書込の判断は最新の台帳・名簿で行う（一覧用のキャッシュは使わない）
      const [customers, roster] = await Promise.all([store.getCustomers(), store.getRoster()])
      const current = customers.find((c) => c.id === customerId)
      if (!current) {
        return staffJson({ error: 'NOT_FOUND', message: '対象の顧客が見つかりません。' }, { status: 404 })
      }
      if (current.mergedIntoCustomerId) {
        return staffJson(
          { error: 'CUSTOMER_MERGED', message: `この顧客は ${current.mergedIntoCustomerId} に統合済みです。` },
          { status: 409 },
        )
      }
      if ((current.updatedAt ?? '') !== expectedUpdatedAt) {
        return staffJson({ error: 'CONFLICT', message: MSG.CONFLICT }, { status: 409 })
      }

      const summary = rosterSummaryOf(current, roster)
      const reviewedAt = new Date().toISOString()
      let delta: Partial<Customer>
      if (action === 'align') {
        delta = rosterAlignedVisitUpdate(current, roster)
      } else if (action === 'set') {
        const input = body as Record<string, unknown>
        const result = validateManualVisit({ visitCount: input.visitCount, lastVisit: input.lastVisit }, summary)
        if (!result.ok) {
          return staffJson(
            { error: 'VALIDATION_ERROR', message: '入力内容を確認してください。', fields: result.errors },
            { status: 400 },
          )
        }
        delta = {
          visitCount: result.visitCount,
          lastVisit: result.lastVisit,
          visitCountReview: visitCountReviewMark(result.visitCount, summary.rosterVisitCount, reviewedBy, reviewedAt),
        }
      } else {
        delta = {
          visitCountReview: visitCountReviewMark(
            Math.max(0, Math.floor(Number(current.visitCount) || 0)),
            summary.rosterVisitCount,
            reviewedBy,
            reviewedAt,
          ),
        }
      }
      try {
        await store.updateCustomer(customerId, { ...delta, updatedAt: nextUpdatedAt(current.updatedAt) }, expectedUpdatedAt)
      } catch (error) {
        if (error instanceof DataStoreConflictError) {
          return staffJson({ error: 'CONFLICT', message: MSG.CONFLICT }, { status: 409 })
        }
        throw error
      }
      return staffJson({
        customerId,
        action,
        visitCount: delta.visitCount ?? current.visitCount,
        lastVisit: delta.lastVisit ?? current.lastVisit,
      })
    })
  } catch (error) {
    if (error instanceof StoreBusyError || error instanceof RateLimitedError) {
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    }
    console.error('[POST /api/customers/visit-review]', error)
    return staffJson({ error: '来店回数を更新できませんでした。' }, { status: 500 })
  }
}
