import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { store, USE_POSTGRES } from '@/lib/dataStore'
import { StoreBusyError, withStoreWriteLock } from '@/lib/storeLock'
import { buildMergedCustomerUpdate, buildMergedSourcePatch } from '@/lib/customerMerge'
import { nextUpdatedAt } from '@/lib/updateVersion'
import { redactCustomerHealth } from '@/lib/customerHealthAccess'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * POST /api/customers/merge — 重複した顧客を1人に統合する（Issue #106）
 *
 * body: { targetCustomerId: string, sourceCustomerId: string }
 * - targetCustomerId: 残す顧客ID
 * - sourceCustomerId: 統合元（無効化される）顧客ID
 */
export async function POST(req: NextRequest) {
  const auth = await requirePermission(req, 'customers.write')
  if (!auth.ok) return auth.response

  try {
    const body: unknown = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return staffJson({ error: '入力内容を確認してください' }, { status: 400 })
    }
    const values = body as Record<string, unknown>
    const targetCustomerId = typeof values.targetCustomerId === 'string' ? values.targetCustomerId.trim() : ''
    const sourceCustomerId = typeof values.sourceCustomerId === 'string' ? values.sourceCustomerId.trim() : ''
    if (!targetCustomerId || !sourceCustomerId || targetCustomerId.length > 64 || sourceCustomerId.length > 64) {
      return staffJson({ error: '残す顧客IDと統合元の顧客IDを指定してください' }, { status: 400 })
    }
    if (targetCustomerId === sourceCustomerId) {
      return staffJson({ error: '同じ顧客同士は統合できません' }, { status: 400 })
    }

    const mergedBy = auth.session.displayName
      ? `${auth.session.displayName} (${auth.session.email})`
      : auth.session.email

    if (USE_POSTGRES) {
      if (!store.mergeCustomers) {
        throw new Error('PostgreSQL datastore does not provide transactional customer merge')
      }
      const result = await store.mergeCustomers(targetCustomerId, sourceCustomerId, mergedBy)
      if (result.status === 'same_customer') {
        return staffJson({ error: '同じ顧客同士は統合できません' }, { status: 400 })
      }
      if (result.status === 'not_found') {
        return staffJson({ error: '指定された顧客が見つかりません' }, { status: 404 })
      }
      if (result.status === 'already_merged') {
        return staffJson({ error: 'すでに統合済みの顧客が含まれています' }, { status: 409 })
      }
      return staffJson({
        ok: true,
        target: redactCustomerHealth(result.target, auth.session),
        source: redactCustomerHealth(result.source, auth.session),
        movedQuestionnaires: result.movedQuestionnaires,
        movedReservations: result.movedReservations,
      })
    }

    return await withStoreWriteLock(async () => {
      const customers = await store.getCustomers()
      const target = customers.find((c) => c.id === targetCustomerId)
      const source = customers.find((c) => c.id === sourceCustomerId)
      if (!target || !source) {
        return staffJson({ error: '指定された顧客が見つかりません' }, { status: 404 })
      }
      if (target.mergedIntoCustomerId || source.mergedIntoCustomerId) {
        return staffJson({ error: 'すでに統合済みの顧客が含まれています' }, { status: 409 })
      }

      const [questionnaires, reservations, roster] = await Promise.all([
        store.getQuestionnaires(),
        store.getReservations(),
        store.getRoster(),
      ])

      const sourceQuestionnaires = questionnaires.filter((q) => q.customerId === sourceCustomerId)
      for (const q of sourceQuestionnaires) {
        await store.updateQuestionnaire(q.id, { customerId: targetCustomerId })
      }

      const sourceReservations = reservations.filter((r) => r.customerId === sourceCustomerId)
      for (const r of sourceReservations) {
        await store.updateReservation(r.id, {
          customerId: targetCustomerId,
          updatedAt: nextUpdatedAt(r.updatedAt),
        })
      }

      const sourceRoster = roster.filter((entry) => entry.customerId === sourceCustomerId)
      for (const entry of sourceRoster) {
        await store.updateRoster(entry.id, { customerId: targetCustomerId })
      }

      const targetQuestionnairesAfterMerge = questionnaires.filter(
        (q) => q.customerId === targetCustomerId || q.customerId === sourceCustomerId,
      )
      const { delta: targetDelta } = buildMergedCustomerUpdate(
        target,
        source,
        targetQuestionnairesAfterMerge,
        questionnaires,
      )

      const now = nextUpdatedAt(target.updatedAt)
      const updatedTarget = { ...target, ...targetDelta, updatedAt: now }
      await store.updateCustomer(targetCustomerId, { ...targetDelta, updatedAt: now })

      const sourcePatch = buildMergedSourcePatch(targetCustomerId, mergedBy, now)
      const updatedSource = { ...source, ...sourcePatch }
      await store.updateCustomer(sourceCustomerId, sourcePatch)

      return staffJson({
        ok: true,
        target: redactCustomerHealth(updatedTarget, auth.session),
        source: redactCustomerHealth(updatedSource, auth.session),
        movedQuestionnaires: sourceQuestionnaires.length,
        movedReservations: sourceReservations.length,
      })
    })
  } catch (err) {
    if (err instanceof StoreBusyError) {
      return staffJson({ error: err.message }, { status: 503 })
    }
    console.error('[POST /api/customers/merge]', err)
    return staffJson({ error: '顧客の統合に失敗しました' }, { status: 500 })
  }
}
