import { NextRequest } from 'next/server'
import { requirePermission, staffJson } from '@/lib/staffAuth'
import { hasPermission } from '@/lib/permissions'
import { getAssignableStaffById, StaffAuthDatabaseError } from '@/lib/staffAccounts'
import { store } from '@/lib/dataStore'
import { importGoogleFormBookings } from '@/lib/googleFormImport'
import { getReservationsForList } from '@/lib/listReads'
import { SESSION_COOKIE, verifySessionToken } from '@/lib/session'
import {
  createReservation,
  generateReservationId,
  patchReservation,
  ReservationConflictError,
} from '@/lib/reservations'
import { CONFIRMED_STATUS_ID, STATUSES } from '@/lib/masters'
import { MSG } from '@/lib/messages'
import {
  isNewReservationStatusId,
  validateNewReservationInput,
  ReservationValidationError,
} from '@/lib/reservationValidation'
import { normalizeReservationInput, normalizeReservationPatch } from '@/lib/reservationNormalization'
import {
  cancelledReservationStatus,
  cancellationPhaseForStatus,
  isCancelledReservationStatus,
  isCancellableReservationStatus,
} from '@/lib/reservationStatus'
import { cancellationReasonFromRequest, hasPendingCancellationRequest } from '@/lib/cancellationRequest'
import { appendShopContactLog, ShopContactLogLimitError, validateShopContactLogInput } from '@/lib/shopContactLogs'
import {
  generateQuestionnaireToken,
  getQuestionnaireExpiry,
  isQuestionnaireUrlValid,
} from '@/lib/questionnaireToken'
import { resolveEmailBaseUrl, sendQuestionnaireUrlEmail } from '@/lib/questionnaireEmail'
import { timeSlotLabel } from '@/lib/reservationEmail'
import { RateLimitedError } from '@/lib/withRetry'
import { StoreBusyError, withStoreWriteLock } from '@/lib/storeLock'
import type { Reservation, ReservationInput, ReservationTimeSlot } from '@/types'

export const dynamic = 'force-dynamic'

/** GET /api/reservations — 予約一覧取得 */
export async function GET(req: NextRequest) {
  const auth = await requirePermission(req, 'reservations.read')
  if (!auth.ok) return auth.response

  try {
    const result = await importGoogleFormBookings()
    if (result.errors.length) console.warn('[GET /api/reservations] Googleフォーム取込:', result.errors)
    const fresh = req.nextUrl.searchParams.get('fresh') === '1'
    const reservations = await getReservationsForList({ fresh })
    // Missing credentials may be explicitly revoked. Only the issuance endpoint may fill them;
    // list reads must never overwrite a concurrent revoke or reissue.
    const date = req.nextUrl.searchParams.get('date')
    return staffJson(date ? reservations.filter((r) => r.diveDate === date) : reservations)
  } catch (err) {
    console.error('[GET /api/reservations]', err)
    if (err instanceof RateLimitedError)
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    return staffJson(
      { error: 'Failed to fetch reservations' },
      { status: 500 }
    )
  }
}

/** POST /api/reservations — staff reservation creation */
async function maybeSendQuestionnaireUrlEmail(
  reservation: Reservation,
  requestOrigin: string,
): Promise<{ questionnaireEmail?: { sent: boolean; reason?: 'not_configured' | 'send_failed' } }> {
  const recipientEmail = reservation.guestEmail?.trim() ?? ''
  if (!recipientEmail || !isQuestionnaireUrlValid(reservation) || !reservation.questionnaireToken) {
    return {}
  }
  const baseUrl = resolveEmailBaseUrl(requestOrigin)
  if (!baseUrl) {
    return { questionnaireEmail: { sent: false, reason: 'send_failed' } }
  }
  const questionnaireUrl = `${baseUrl}/questionnaire/${encodeURIComponent(reservation.questionnaireToken)}`
  const result = await sendQuestionnaireUrlEmail({
    to: recipientEmail,
    guestName: reservation.guestName,
    reservationId: reservation.id,
    diveDate: reservation.diveDate,
    timeSlotLabel: timeSlotLabel(reservation.timeSlot ?? 'unspecified'),
    courseName: reservation.courseName,
    questionnaireUrl,
  })
  return {
    questionnaireEmail: result.sent
      ? { sent: true }
      : { sent: false, reason: result.reason },
  }
}

export async function POST(req: NextRequest) {
  const auth = await requirePermission(req, 'reservations.write')
  if (!auth.ok) return auth.response

  try {
    const body: unknown = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return staffJson({ error: '入力内容を確認してください' }, { status: 400 })
    }
    const values = body as Record<string, unknown>
    const hasExactLegacyTime = typeof values.time === 'string' && values.time.trim() !== ''
    const isNewForm = typeof values.courseId === 'string' && typeof values.guestEmail === 'string' && !hasExactLegacyTime
    if (isNewForm) {
      const rawStaffId = typeof values.staffId === 'string' ? values.staffId.trim() : ''
      const assignedStaff =
        rawStaffId && rawStaffId.length <= 50 ? await getAssignableStaffById(rawStaffId) : null
      const validation = validateNewReservationInput(body, {
        allowOta: false,
        ...(rawStaffId ? { validStaffIds: assignedStaff ? [assignedStaff.id] : [] } : {}),
      })
      if (!validation.ok) {
        return staffJson({
          error: 'VALIDATION_ERROR',
          message: validation.message,
          fields: validation.fields,
        }, { status: 400 })
      }
      const reservation = await createReservation(
        {
          ...validation.data,
          status: validation.data.status ?? CONFIRMED_STATUS_ID,
        },
        assignedStaff ? { resolvedStaffName: assignedStaff.displayName } : {},
      )
      const questionnaireFields = isQuestionnaireUrlValid(reservation)
        ? {
            questionnaireToken: reservation.questionnaireToken,
            questionnaireTokenExpiresAt: reservation.questionnaireTokenExpiresAt,
          }
        : {}
      const emailFields = await maybeSendQuestionnaireUrlEmail(reservation, req.nextUrl.origin)
      return staffJson({
        ok: true,
        id: reservation.id,
        ...questionnaireFields,
        ...emailFields,
      })
    }

    // Issue #5 and older clients may send date/course/phone/notes and an exact HH:MM.
    const diveDate = typeof values.diveDate === 'string' ? values.diveDate : values.date
    const courseName = typeof values.courseName === 'string' ? values.courseName : values.course
    const guestPhone = typeof values.guestPhone === 'string' ? values.guestPhone : values.phone
    const staffNote = typeof values.staffNote === 'string' ? values.staffNote : values.notes
    const guestName = typeof values.guestName === 'string' ? values.guestName.trim() : ''
    const slot = values.timeSlot ?? 'unspecified'
    const guestCount = Number(values.guestCount)
    const guestEmail = typeof values.guestEmail === 'string' ? values.guestEmail.trim() : ''
    if (typeof diveDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(diveDate) || !Number.isFinite(Date.parse(`${diveDate}T00:00:00Z`))) {
      return staffJson({ error: 'ダイブ日を正しく入力してください' }, { status: 400 })
    }
    if (typeof courseName !== 'string' || !courseName.trim() || courseName.length > 200 || !guestName || guestName.length > 50 || typeof guestPhone !== 'string' || !guestPhone.trim() || guestPhone.length > 20) {
      return staffJson({ error: '必須項目が未入力です' }, { status: 400 })
    }
    if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 20 || !['morning', 'afternoon', 'full', 'unspecified'].includes(String(slot))) {
      return staffJson({ error: '人数または時間帯を確認してください' }, { status: 400 })
    }
    if (guestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) {
      return staffJson({ error: 'メールアドレスの形式が正しくありません' }, { status: 400 })
    }
    if (typeof values.time === 'string' && values.time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(values.time)) {
      return staffJson({ error: '時間が不正です' }, { status: 400 })
    }
    if (values.status !== undefined && !isNewReservationStatusId(values.status)) {
      return staffJson({ error: '予約ステータスが不正です' }, { status: 400 })
    }
    let legacyAssignedStaff: { id: string; displayName: string } | null = null
    if (values.staffId !== undefined && values.staffId !== null && values.staffId !== '') {
      if (typeof values.staffId !== 'string') {
        return staffJson({ error: '担当スタッフが不正です' }, { status: 400 })
      }
      const targetStaffId = values.staffId.trim()
      if (targetStaffId) {
        if (targetStaffId.length > 50) {
          return staffJson({ error: '担当スタッフIDは50文字以内で入力してください' }, { status: 400 })
        }
        legacyAssignedStaff = await getAssignableStaffById(targetStaffId)
        if (!legacyAssignedStaff) {
          return staffJson({ error: '担当スタッフが不正です' }, { status: 400 })
        }
      }
    }
    const { staffId: _ignoredStaffId, staffName: _ignoredStaffName, ...safeLegacyValues } = values
    void _ignoredStaffId
    void _ignoredStaffName
    const now = new Date().toISOString()
    const input: ReservationInput = {
      ...safeLegacyValues,
      id: await generateReservationId(diveDate),
      createdAt: now,
      updatedAt: now,
      diveDate,
      courseName: courseName.trim(),
      guestName,
      guestPhone: guestPhone.trim(),
      ...(guestEmail ? { guestEmail } : {}),
      guestCount,
      timeSlot: slot as ReservationTimeSlot,
      channel: typeof values.channel === 'string' ? values.channel as ReservationInput['channel'] : 'hp',
      status: typeof values.status === 'string' ? values.status : CONFIRMED_STATUS_ID,
      ...(legacyAssignedStaff
        ? { staffId: legacyAssignedStaff.id, staffName: legacyAssignedStaff.displayName }
        : {}),
      questionnaireCompleted: false,
      questionnaireToken: generateQuestionnaireToken(),
      questionnaireTokenExpiresAt: getQuestionnaireExpiry(diveDate),
      ...(typeof values.time === 'string' && values.time ? { time: values.time, legacyTime: values.time } : {}),
      ...(typeof staffNote === 'string' ? { staffNote } : {}),
    }
    const reservation = normalizeReservationInput(input)
    const saved = await withStoreWriteLock(() => store.addReservation(reservation))
    const questionnaireFields = isQuestionnaireUrlValid(saved)
      ? {
          questionnaireToken: saved.questionnaireToken,
          questionnaireTokenExpiresAt: saved.questionnaireTokenExpiresAt,
        }
      : {}
    const emailFields = await maybeSendQuestionnaireUrlEmail(saved, req.nextUrl.origin)
    return staffJson({
      ok: true,
      id: saved.id,
      ...questionnaireFields,
      ...emailFields,
    })
  } catch (err) {
    if (err instanceof ReservationValidationError) {
      return staffJson({ error: 'VALIDATION_ERROR', message: err.message, fields: err.fields }, { status: 400 })
    }
    if (err instanceof StaffAuthDatabaseError) {
      return staffJson({ error: 'AUTH_UNAVAILABLE' }, { status: 503 })
    }
    if (err instanceof RateLimitedError) {
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    }
    if (err instanceof StoreBusyError) {
      return staffJson({ error: '保存処理中です。時間をおいて再度お試しください。' }, { status: 503 })
    }
    console.error('[POST /api/reservations]', err)
    return staffJson({ error: 'Failed to add reservation' }, { status: 500 })
  }
}

/** PATCH /api/reservations — conflict-checked update with legacy cancellation support */
export async function PATCH(req: NextRequest) {
  const auth = await requirePermission(req, 'reservations.write')
  if (!auth.ok) return auth.response

  try {
    const body: unknown = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return staffJson({ error: '入力形式が不正です' }, { status: 400 })
    }
    const values = body as Record<string, unknown>
    const id = typeof values.id === 'string' ? values.id.trim() : ''
    const expectedUpdatedAt = typeof values.expectedUpdatedAt === 'string' ? values.expectedUpdatedAt : undefined
    if (!id) return staffJson({ error: '予約IDを指定してください' }, { status: 400 })
    if (!expectedUpdatedAt) return staffJson({ error: '読込時の更新日時が必要です' }, { status: 400 })
    const allowed = ['status', 'staffId', 'staffNote', 'divePoint', 'diveDate', 'date', 'time', 'timeSlot', 'courseId', 'courseName', 'course', 'guestName', 'guestPhone', 'phone', 'guestEmail', 'guestCount', 'notes', 'cancellationReason', 'cancellationRequestStatus', 'customerId']
    const rawDelta = Object.fromEntries(Object.entries(values).filter(([key]) => allowed.includes(key)))
    const hasShopContactLog = values.shopContactLog !== undefined
    if (Object.keys(rawDelta).length === 0 && !hasShopContactLog) {
      return staffJson({ error: '更新項目がありません' }, { status: 400 })
    }
    if (Object.entries(rawDelta).some(([key, value]) => key === 'guestCount'
      ? typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 20
      : typeof value !== 'string')) {
      return staffJson({ error: '更新値が不正です' }, { status: 400 })
    }
    let delta = normalizeReservationPatch(rawDelta as ReservationInput)
    if (hasShopContactLog) {
      const validated = validateShopContactLogInput(values.shopContactLog)
      if (!validated.ok) {
        return staffJson({ error: validated.error }, { status: 400 })
      }
      const current = (await store.getReservations()).find((reservation) => reservation.id === id)
      if (!current) return staffJson({ error: '予約が見つかりません' }, { status: 404 })
      const staffLabel = auth.session.email || 'スタッフ'
      try {
        const appended = appendShopContactLog(current.shopContactLogs, validated.data, staffLabel)
        delta = { ...delta, shopContactLogs: appended.serialized }
      } catch (err) {
        if (err instanceof ShopContactLogLimitError) {
          return staffJson({ error: err.message }, { status: 409 })
        }
        throw err
      }
    }
    if (delta.staffId !== undefined) {
      const targetStaffId = delta.staffId.trim()
      if (!targetStaffId) {
        delta = { ...delta, staffId: '', staffName: '' }
      } else if (targetStaffId.length > 50) {
        return staffJson({ error: '担当スタッフIDは50文字以内で入力してください' }, { status: 400 })
      } else {
        const assignedStaff = await getAssignableStaffById(targetStaffId)
        if (!assignedStaff) {
          return staffJson({ error: '担当スタッフが不正です' }, { status: 400 })
        }
        delta = { ...delta, staffId: assignedStaff.id, staffName: assignedStaff.displayName }
      }
    }
    if (delta.customerId !== undefined) {
      const targetCustomerId = delta.customerId.trim()
      if (targetCustomerId) {
        const customer = (await store.getCustomers()).find((c) => c.id === targetCustomerId)
        if (!customer) {
          return staffJson({ error: '指定された顧客が見つかりません' }, { status: 404 })
        }
        if (customer.mergedIntoCustomerId) {
          return staffJson({ error: '統合済みの顧客は代表者に指定できません' }, { status: 409 })
        }
      }
      // スタッフが予約編集で代表者顧客を指定・解除した場合は手動設定として保護し、後の自動判定で上書きしない（Issue #108）
      delta = { ...delta, customerId: targetCustomerId, customerIdManual: true }
    }
    if (typeof delta.status === 'string') {
      const knownStatus = STATUSES.some((status) => status.id === delta.status)
        || ['pending', 'confirmed', 'cancelled', 'canceled'].includes(delta.status)
      if (!knownStatus) return staffJson({ error: 'ステータスが不正です' }, { status: 400 })
    }
    if (delta.cancellationRequestStatus !== undefined) {
      // スタッフが変更できるのは「申請の却下」だけ。承認はキャンセル操作（status）で行う。
      if (delta.cancellationRequestStatus !== 'rejected' || delta.status !== undefined) {
        return staffJson({ error: 'キャンセル申請の更新内容が不正です' }, { status: 400 })
      }
      const current = (await store.getReservations()).find((reservation) => reservation.id === id)
      if (!current) return staffJson({ error: '予約が見つかりません' }, { status: 404 })
      if (!hasPendingCancellationRequest(current)) {
        return staffJson({ error: '対応待ちのキャンセル申請がありません' }, { status: 409 })
      }
      delta = { ...delta, cancellationRequestResolvedAt: new Date().toISOString() }
    }
    if (isCancelledReservationStatus(delta.status ?? '')) {
      const current = (await store.getReservations()).find((reservation) => reservation.id === id)
      if (!current) return staffJson({ error: '予約が見つかりません' }, { status: 404 })
      if (!isCancellableReservationStatus(current.status)) {
        return staffJson({ error: 'この予約はキャンセルできません' }, { status: 409 })
      }
      const cancellationPhase = cancellationPhaseForStatus(current.status)
      if (!cancellationPhase) {
        return staffJson({ error: 'キャンセル時点を判定できません' }, { status: 409 })
      }
      const cancelledAt = new Date().toISOString()
      const staffReason = typeof delta.cancellationReason === 'string' ? delta.cancellationReason.trim() : ''
      const fromRequest = hasPendingCancellationRequest(current)
      delta = {
        ...delta,
        status: cancelledReservationStatus(current),
        cancellationPhase,
        cancelledAt,
        ...(staffReason ? { cancellationReason: staffReason } : {}),
        // お客様の申請中にキャンセルした場合は、申請を承認したものとして記録する。
        ...(fromRequest ? {
          cancellationRequestStatus: 'approved' as const,
          cancellationRequestResolvedAt: cancelledAt,
          cancellationReason: cancellationReasonFromRequest(current, staffReason),
        } : {}),
      }
    }
    const updatedAt = await patchReservation(id, delta, expectedUpdatedAt)
    return staffJson({
      ok: true,
      updatedAt,
      ...(delta.shopContactLogs !== undefined ? { shopContactLogs: delta.shopContactLogs } : {}),
    })
  } catch (err) {
    console.error('[PATCH /api/reservations]', err)
    if (err instanceof ReservationConflictError) {
      return staffJson({ error: err.message, conflict: true }, { status: 409 })
    }
    if (err instanceof StaffAuthDatabaseError) {
      return staffJson({ error: 'AUTH_UNAVAILABLE' }, { status: 503 })
    }
    if (err instanceof RateLimitedError) {
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    }
    if (err instanceof StoreBusyError) {
      return staffJson({ error: '保存処理中です。時間をおいて再度お試しください。' }, { status: 503 })
    }
    return staffJson({ error: 'Failed to update reservation' }, { status: 500 })
  }
}

/**
 * DELETE /api/reservations — オーナー・店長のみ、問診票・名簿が未紐付けの予約を完全削除する。
 */
export async function DELETE(req: NextRequest) {
  const auth = await requirePermission(req, 'staff.manage')
  if (!auth.ok) return auth.response
  if (!hasPermission(auth.session, 'reservations.write')) {
    return staffJson({ error: '予約を削除する権限がありません' }, { status: 403 })
  }

  const body: unknown = await req.json().catch(() => null)
  const id =
    body && typeof body === 'object' && !Array.isArray(body) && typeof (body as { id?: unknown }).id === 'string'
      ? (body as { id: string }).id.trim()
      : ''
  if (!id) {
    return staffJson({ error: '予約IDが必要です' }, { status: 400 })
  }

  try {
    const result = await store.deleteReservation(id)
    if (result === 'not_found') {
      return staffJson({ error: '予約が見つかりません' }, { status: 404 })
    }
    if (result === 'has_related_records') {
      return staffJson(
        { error: '問診票または名簿が紐付いているため削除できません。キャンセル処理を行ってください。' },
        { status: 409 },
      )
    }
    return staffJson({ ok: true })
  } catch (err) {
    console.error('[DELETE /api/reservations]', err instanceof Error ? err.message : 'unknown error')
    if (err instanceof RateLimitedError) {
      return staffJson({ error: MSG.RATE_LIMITED }, { status: 503 })
    }
    if (err instanceof StoreBusyError) {
      return staffJson({ error: '保存処理中です。時間をおいて再度お試しください。' }, { status: 503 })
    }
    return staffJson({ error: '予約を削除できませんでした' }, { status: 500 })
  }
}
