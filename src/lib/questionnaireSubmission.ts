import { nextUpdatedAt } from './updateVersion'
import { randomUUID } from 'crypto'
import { store } from './dataStore'
import { withStoreWriteLock } from './storeLock'
import { HEADERS } from './storeSchema'
import { validateQuestionnaire } from './questionnaireValidation'
import {
  validateQuestionnaireExperience,
  normalizeQuestionnaireExperience,
} from './questionnaireExperience'
import { findExistingCustomer, nextCustomerId, type CustomerSource } from './customerRegistration'
import { isReservationRepresentative } from './customerMatching'
import {
  autoLinkedCustomerUpdate,
  newCustomerFromQuestionnaire,
} from './customerLedger'
import { getQuestionnaireExpiry, generateQrToken } from './questionnaireToken'
import type { QuestionnaireData, Reservation } from '@/types'

export function validateSubmission(value: unknown): Record<string, string> {
  const errors = {
    ...validateQuestionnaire(value),
    ...validateQuestionnaireExperience(value),
  }
  const data =
    value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  if (data.agreeRisk !== true) errors.agreeRisk = 'リスクへの同意が必要です'
  if (data.agreeMedical !== true)
    errors.agreeMedical = '医療処置への同意が必要です'
  if (typeof data.agreePhoto !== 'boolean')
    errors.agreePhoto = '写真利用の可否を選択してください'
  return errors
}
export class SubmissionValidationError extends Error {
  constructor(readonly fields: Record<string, string>) {
    super('入力内容を確認してください')
  }
}
/**
 * 問診の保存済みスナップショットから不足する処理を再開する。
 * 台帳へ反映する内容は docs/12 の更新ルール（customerLedger）に従う。
 * 来店回数は問診では加算せず、当日受付（名簿追加）で加算する（docs/13、Issue #96）。
 * 途中で失敗した問診（submissionState が complete でない）は、再試行で台帳への反映をやり直す。
 * 顧客に紐付いて完了済みの問診を再保存しても台帳は変えない（スタッフが直した値を古い問診で戻さないため）。
 */
export async function saveSubmission(
  reservation: Reservation,
  input: Record<string, unknown>
): Promise<QuestionnaireData> {
  return withStoreWriteLock(async () => {
    const all = await store.getQuestionnaires()
    const existingQ = all.find((q) => q.reservationId === reservation.id)
    if (!existingQ) {
      const fields = validateSubmission(input)
      if (Object.keys(fields).length)
        throw new SubmissionValidationError(fields)
    }
    let customers = await store.getCustomers()
    const alreadyApplied = existingQ?.submissionState === 'complete' && Boolean(existingQ.customerId)
    let q = existingQ
    if (!q) {
      const answers = normalizeQuestionnaireExperience(input)
      const existingCustomer = findExistingCustomer(customers, answers as unknown as CustomerSource)
      const submittedAt = new Date().toISOString()
      const automatic = [
        'id',
        'reservationId',
        'submittedAt',
        'customerId',
        'consentAt',
        'qrToken',
        'qrIssuedAt',
        'qrExpiresAt',
        'qrUsed',
        'doctorClearance',
        'staffCheckStatus',
        'staffCheckNote',
        'submissionState',
      ]
      const values = Object.fromEntries(
        HEADERS.QUESTIONNAIRES.filter((h) => !automatic.includes(h)).map(
          (h) => [h, answers[h]]
        )
      )
      q = {
        ...values,
        id: `M-${randomUUID()}`,
        reservationId: reservation.id,
        submittedAt,
        customerId: existingCustomer?.id || nextCustomerId(customers),
        consentAt: submittedAt,
        qrToken: generateQrToken(),
        qrIssuedAt: submittedAt,
        qrExpiresAt: getQuestionnaireExpiry(reservation.diveDate),
        qrUsed: false,
        doctorClearance: '',
        staffCheckStatus: '未確認',
        staffCheckNote: '',
        submissionState: 'pending',
      } as unknown as QuestionnaireData
      await store.addQuestionnaire(q)
    }
    // 元37列や途中保存の回答にも受付トークンを発行する。回答・問診IDは変更しない。
    if (!q.qrToken || !Number.isFinite(Date.parse(q.qrExpiresAt || ''))) {
      const qr = {
        qrToken: q.qrToken || generateQrToken(),
        qrIssuedAt: q.qrIssuedAt || new Date().toISOString(),
        qrExpiresAt: getQuestionnaireExpiry(reservation.diveDate),
      }
      await store.updateQuestionnaire(q.id, qr)
      q = { ...q, ...qr }
    }
    // 顧客IDのない保存済み問診（旧データ・途中保存）は、ここで反映先を決めて先に問診へ記録する。
    // 再試行しても同じ顧客IDで再開できるようにするため。本人確認待ちの問診はスタッフが受付画面で選ぶ。
    if (!q.customerId && q.staffReviewStatus !== '要対応') {
      const linkedId =
        findExistingCustomer(customers, q as unknown as CustomerSource)?.id || nextCustomerId(customers)
      await store.updateQuestionnaire(q.id, { customerId: linkedId })
      q = { ...q, customerId: linkedId }
    }
    const customerId = q.customerId
    if (customerId) {
      const customer = customers.find((c) => c.id === customerId)
      if (!customer) {
        await store.addCustomer(newCustomerFromQuestionnaire(q, customerId))
      } else if (!alreadyApplied) {
        await store.updateCustomer(customer.id, {
          ...autoLinkedCustomerUpdate(customer, q, all),
          updatedAt: nextUpdatedAt(customer.updatedAt),
        })
      }
    }
    const representative =
      !reservation.customerId && customerId && isReservationRepresentative(reservation, q)
        ? { customerId }
        : {}
    await store.updateReservation(reservation.id, {
      ...representative,
      questionnaireId: q.id,
      questionnaireCompleted: true,
      updatedAt: nextUpdatedAt(reservation.updatedAt),
    })
    // 成功応答の前に顧客・予約の両関連保存を確認する。
    customers = await store.getCustomers()
    const savedCustomer = customerId ? customers.find((c) => c.id === customerId) : undefined
    const savedReservation = (await store.getReservations()).find(
      (r) => r.id === reservation.id
    )
    if (
      (customerId && !savedCustomer) ||
      savedReservation?.questionnaireId !== q.id
    )
      throw new Error('関連保存が未完了です')
    await store.updateQuestionnaire(q.id, { submissionState: 'complete' })
    return { ...q, submissionState: 'complete' }
  })
}
