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
import { nextCustomerId } from './customerRegistration'
import {
  isCustomerOfQuestionnaire,
  isReservationRepresentative,
  takenCustomerIdNote,
  matchCustomer,
  profileChangeNote,
  reviewNote,
  type MatchSource,
} from './customerMatching'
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
 * 顧客との照合は docs/12 の共通ルール（customerMatching）で初回保存時に決め、問診票へ記録する。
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
      const match = matchCustomer(customers, answers as unknown as MatchSource)
      const needsReview = match.kind === 'review' || (match.kind === 'auto' && match.profileChanges.length > 0)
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
        'guardianConsentStatus',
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
        customerId: match.kind === 'auto'
          ? match.customer.id
          : match.kind === 'new'
            ? nextCustomerId(customers)
            : undefined,
        consentAt: submittedAt,
        qrToken: generateQrToken(),
        qrIssuedAt: submittedAt,
        qrExpiresAt: getQuestionnaireExpiry(reservation.diveDate),
        qrUsed: false,
        doctorClearance: '',
        staffCheckStatus: '未確認',
        staffCheckNote: '',
        staffReviewStatus: needsReview ? '要対応' : '未確認',
        staffReviewNotes: match.kind === 'review'
          ? reviewNote(match)
          : match.kind === 'auto' && needsReview
            ? profileChangeNote(match.customer.id, match.profileChanges)
            : '',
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
    // 顧客IDのない保存済み問診（旧データ・途中保存）は、照合ルールで反映先を決めて先に問診へ記録する。
    // 再試行しても同じ顧客IDで再開できるようにするため。本人確認待ちの問診はスタッフが受付画面で選ぶ。
    if (!q.customerId && q.staffReviewStatus !== '要対応') {
      const match = matchCustomer(customers, q as unknown as MatchSource)
      const link: Partial<QuestionnaireData> = match.kind === 'review'
        ? { staffReviewStatus: '要対応', staffReviewNotes: reviewNote(match) }
        : {
            customerId: match.kind === 'auto' ? match.customer.id : nextCustomerId(customers),
            ...(match.kind === 'auto' && match.profileChanges.length > 0
              ? {
                  staffReviewStatus: '要対応',
                  staffReviewNotes: profileChangeNote(match.customer.id, match.profileChanges),
                }
              : {}),
          }
      await store.updateQuestionnaire(q.id, link)
      q = { ...q, ...link }
    }
    // 本人確認待ち（顧客ID空欄）の問診は、スタッフが反映先を決めるまで台帳を変更しない。
    let customerId = q.customerId
    if (customerId) {
      const customer = customers.find((c) => c.id === customerId)
      if (!customer) {
        await store.addCustomer(newCustomerFromQuestionnaire(q, customerId))
      } else if (!alreadyApplied && q.staffReviewStatus !== '確認済' && !isCustomerOfQuestionnaire(customer, q)) {
        // 途中で失敗した間に、記録した番号が別の人の行になっていた。その台帳は変えない（Issue #115）。
        const unlink: Partial<QuestionnaireData> = {
          customerId: '',
          staffReviewStatus: '要対応',
          staffReviewNotes: takenCustomerIdNote(customer.id),
        }
        await store.updateQuestionnaire(q.id, unlink)
        q = { ...q, ...unlink }
        customerId = undefined
      } else if (!alreadyApplied) {
        await store.updateCustomer(customer.id, {
          ...autoLinkedCustomerUpdate(customer, q, all),
          updatedAt: nextUpdatedAt(customer.updatedAt),
        })
      }
    }
    const representative =
      !reservation.customerId && !reservation.customerIdManual && customerId && isReservationRepresentative(reservation, q)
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
