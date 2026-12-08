import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { store, USE_POSTGRES } from '@/lib/dataStore'
import { StoreBusyError, withStoreWriteLock } from '@/lib/storeLock'
import {
  newCustomerFromQuestionnaire,
  revertReservationVisit,
  staffConfirmedCustomerUpdate,
} from '@/lib/customerLedger'
import { isReservationRepresentative } from '@/lib/customerMatching'
import { recordCheckinVisitInLock } from '@/lib/visitCount'
import { nextUnusedCustomerId } from '@/lib/questionnaireUtils'
import { nextUpdatedAt } from '@/lib/updateVersion'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function manualFixWarning(previousCustomerId: string): string {
  return `元の顧客（${previousCustomerId}）のプロフィール・申告内容は自動では戻せないため、必要に応じて顧客詳細画面で手修正してください。`
}

/**
 * POST /api/questionnaires/reassign — 確認済み問診票の顧客紐付けを別顧客または新規顧客へ付け替える（Issue #107）
 *
 * body: { questionnaireId: string, customerId: string } | { questionnaireId: string, createCustomer: true }
 */
export async function POST(req: NextRequest) {
  const qAuth = await requirePermission(req, 'questionnaires.write')
  if (!qAuth.ok) return qAuth.response
  const cAuth = await requirePermission(req, 'customers.write')
  if (!cAuth.ok) return cAuth.response

  try {
    const body: unknown = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return staffJson({ error: '入力内容を確認してください' }, { status: 400 })
    }
    const values = body as Record<string, unknown>
    const questionnaireId = typeof values.questionnaireId === 'string' ? values.questionnaireId.trim() : ''
    const createCustomer = values.createCustomer === true
    const customerId = typeof values.customerId === 'string' ? values.customerId.trim() : ''

    if (!questionnaireId || questionnaireId.length > 64 || (!createCustomer && (!customerId || customerId.length > 64))) {
      return staffJson({ error: '問診票IDと付け替え先の顧客IDを指定してください' }, { status: 400 })
    }

    if (USE_POSTGRES) {
      if (!store.reassignQuestionnaireCustomer) {
        throw new Error('PostgreSQL datastore does not provide transactional questionnaire reassignment')
      }
      const result = await store.reassignQuestionnaireCustomer(
        questionnaireId,
        createCustomer ? { createCustomer: true } : { customerId },
      )
      if (result.status === 'not_found') {
        return staffJson({ error: '問診票が見つかりません' }, { status: 404 })
      }
      if (result.status === 'not_linked') {
        return staffJson({ error: 'この問診票はまだ顧客に紐付いていません。本人確認から反映してください。' }, { status: 409 })
      }
      if (result.status === 'same_customer') {
        return staffJson({ error: '現在と同じ顧客IDは指定できません' }, { status: 400 })
      }
      if (result.status === 'customer_not_found') {
        return staffJson({ error: '付け替え先の顧客が見つかりません' }, { status: 404 })
      }
      return staffJson({
        ok: true,
        questionnaire: result.questionnaire,
        previousCustomerId: result.previousCustomerId,
        newCustomerId: result.newCustomerId,
        warning: manualFixWarning(result.previousCustomerId),
      })
    }

    return await withStoreWriteLock(async () => {
      const questionnaires = await store.getQuestionnaires()
      const questionnaire = questionnaires.find((item) => item.id === questionnaireId)
      if (!questionnaire) {
        return staffJson({ error: '問診票が見つかりません' }, { status: 404 })
      }
      const previousCustomerId = questionnaire.customerId
      if (!previousCustomerId) {
        return staffJson({ error: 'この問診票はまだ顧客に紐付いていません。本人確認から反映してください。' }, { status: 409 })
      }
      if (!createCustomer && customerId === previousCustomerId) {
        return staffJson({ error: '現在と同じ顧客IDは指定できません' }, { status: 400 })
      }

      const customers = await store.getCustomers()
      const previousCustomer = customers.find((c) => c.id === previousCustomerId)
      let newCustomerId = customerId
      if (!createCustomer) {
        const target = customers.find((c) => c.id === customerId)
        if (!target) {
          return staffJson({ error: '付け替え先の顧客が見つかりません' }, { status: 404 })
        }
        if (target.mergedIntoCustomerId) {
          return staffJson({ error: '統合済みの顧客には付け替えできません' }, { status: 409 })
        }
      } else {
        newCustomerId = nextUnusedCustomerId(customers, questionnaires)
      }

      const remainingForPrevious = questionnaires.filter(
        (q) => q.customerId === previousCustomerId && q.id !== questionnaire.id,
      )
      const hasOtherInSameReservation = remainingForPrevious.some(
        (q) => q.reservationId === questionnaire.reservationId,
      )

      if (createCustomer) {
        await store.addCustomer(newCustomerFromQuestionnaire({ ...questionnaire, customerId: newCustomerId }, newCustomerId))
      } else {
        const target = customers.find((c) => c.id === newCustomerId)!
        await store.updateCustomer(target.id, {
          ...staffConfirmedCustomerUpdate(target, questionnaire, questionnaires),
          updatedAt: nextUpdatedAt(target.updatedAt),
        })
      }

      if (previousCustomer) {
        const { removedCount, delta } = revertReservationVisit(
          previousCustomer,
          questionnaire.reservationId,
          remainingForPrevious,
          questionnaires,
        )
        if (removedCount) {
          await store.updateCustomer(previousCustomer.id, {
            ...delta,
            updatedAt: nextUpdatedAt(previousCustomer.updatedAt),
          })
        }
      }

      const notes = `顧客の紐付けを ${previousCustomerId} から ${newCustomerId} へ付け替えました。元顧客（${previousCustomerId}）のプロフィール・申告内容は必要に応じて顧客詳細で手修正してください。`
      const updated = await store.updateQuestionnaire(questionnaire.id, {
        customerId: newCustomerId,
        staffReviewStatus: '確認済',
        staffReviewNotes: notes,
      })

      const reservations = await store.getReservations()
      const reservation = reservations.find(
        (item) => item.id === questionnaire.reservationId,
      )
      if (reservation && !reservation.customerIdManual) {
        if (reservation.customerId === previousCustomerId && !hasOtherInSameReservation) {
          const nextRepId = isReservationRepresentative(reservation, questionnaire) ? newCustomerId : ''
          await store.updateReservation(reservation.id, {
            customerId: nextRepId,
            updatedAt: nextUpdatedAt(reservation.updatedAt),
          })
        } else if (!reservation.customerId && isReservationRepresentative(reservation, questionnaire)) {
          await store.updateReservation(reservation.id, {
            customerId: newCustomerId,
            updatedAt: nextUpdatedAt(reservation.updatedAt),
          })
        }
      }

      // すでに名簿へ追加（受付）済みの問診なら、名簿の顧客IDを新顧客へ直し来店回数を1回加算する。
      await recordCheckinVisitInLock(store, updated.id, {
        questionnaires: questionnaires.map((q) => (q.id === updated.id ? updated : q)),
        reservations,
      })

      return staffJson({
        ok: true,
        questionnaire: updated,
        previousCustomerId,
        newCustomerId,
        warning: manualFixWarning(previousCustomerId),
      })
    })
  } catch (err) {
    if (err instanceof StoreBusyError) {
      return staffJson({ error: err.message }, { status: 503 })
    }
    console.error('[POST /api/questionnaires/reassign]', err)
    return staffJson({ error: '顧客の付け替えに失敗しました' }, { status: 500 })
  }
}
