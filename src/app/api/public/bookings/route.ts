import { NextRequest, NextResponse } from 'next/server'
import { createReservation, generateReservationId, ReservationIdempotencyConflictError } from '@/lib/reservations'
import { store } from '@/lib/dataStore'
import { DEFAULT_STATUS_ID, getCourseName } from '@/lib/masters'
import { validateNewReservationInput, ReservationValidationError } from '@/lib/reservationValidation'
import { normalizeReservationInput } from '@/lib/reservationNormalization'
import { generateQuestionnaireToken, getQuestionnaireExpiry } from '@/lib/questionnaireToken'
import { StoreBusyError, withStoreWriteLock } from '@/lib/storeLock'
import type { ReservationInput, ReservationTimeSlot } from '@/types'
import { MSG } from '@/lib/messages'
import { RateLimitedError } from '@/lib/withRetry'
import { containsUrlLikeText, consumePublicQuota, PUBLIC_RATE_LIMITED_MESSAGE, PUBLIC_RATE_LIMITS, rateLimitKey } from '@/lib/publicRateLimit'
import { registrationClientKey } from '@/lib/registerRateLimit'

export const runtime = 'nodejs'

const TIME_SLOTS: ReservationTimeSlot[] = ['morning', 'afternoon', 'full', 'unspecified']

function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

function firstString(values: unknown[], trim = false): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return trim ? value.trim() : value
  }
  return ''
}

/** POST /api/public/bookings — public booking request; old date/course aliases remain accepted. */
export async function POST(req: NextRequest) {
  try {
    const body: unknown = await req.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: '入力内容を確認してください' }, { status: 400 })
    }
    const values = body as Record<string, unknown>
    const diveDate = firstString([values.diveDate, values.date], true)
    const exactTime = firstString([values.time], true)
    const courseName = firstString([values.courseName, values.course], true)
    const guestName = firstString([values.guestName], true)
    const guestPhone = firstString([values.guestPhone, values.phone], true)
    const guestEmail = firstString([values.guestEmail], true)
    const staffNote = firstString([values.staffNote, values.notes])
    const courseId = firstString([values.courseId], true)
    const guestCount = Number(values.guestCount)
    const timeSlot = values.timeSlot === undefined || values.timeSlot === null || values.timeSlot === ''
      ? 'unspecified'
      : values.timeSlot

    // 受付メールの本文に氏名が載るため、URLのような文字列は受け付けない（リンクとしての悪用防止）
    if (containsUrlLikeText(guestName)) {
      return NextResponse.json({
        error: 'VALIDATION_ERROR',
        message: '入力内容を確認してください。',
        fields: { guestName: 'お名前にURLは入力できません。' },
      }, { status: 400 })
    }

    // 回数制限（送信元ごと・全体・受付メールの宛先ごと）。上限を超えたら保存もメール送信もしない
    const client = registrationClientKey(req)
    const limited = await consumePublicQuota([
      ...(client ? [{ key: rateLimitKey('booking-client', client), rule: PUBLIC_RATE_LIMITS.bookingPerClient }] : []),
      { key: 'booking-global', rule: PUBLIC_RATE_LIMITS.bookingGlobal },
      ...(guestEmail ? [{ key: rateLimitKey('receipt-recipient', guestEmail), rule: PUBLIC_RATE_LIMITS.receiptPerRecipient }] : []),
    ])
    if (limited) {
      return NextResponse.json({ error: PUBLIC_RATE_LIMITED_MESSAGE }, { status: 429, headers: { 'Retry-After': '3600' } })
    }

    const isNewForm = Boolean(courseId && guestEmail)
    const validated = isNewForm
      ? validateNewReservationInput({
          ...values,
          diveDate,
          guestName,
          guestPhone,
          guestEmail,
          courseId,
          guestCount,
          timeSlot,
          channel: 'hp',
          status: DEFAULT_STATUS_ID,
        }, { allowOta: false, allowPastDate: false })
      : undefined

    // Use the shared reservation service for the current form contract. The legacy
    // alias path below remains for clients that still submit date/course/phone.
    if (validated?.ok && !exactTime) {
      const requestKey = req.headers.get('idempotency-key')?.trim() ?? ''
      if (!requestKey || !/^[A-Za-z0-9._:-]{1,128}$/.test(requestKey))
        return NextResponse.json({ error: 'Idempotency-Key が不正です' }, { status: 400 })
      const saved = await createReservation({
        ...validated.data,
        channel: 'hp',
        status: DEFAULT_STATUS_ID,
      }, { sendReceipt: true, requestKey })
      return NextResponse.json({
        ok: true,
        id: saved.id,
        questionnaireToken: saved.questionnaireToken,
        questionnaireTokenExpiresAt: saved.questionnaireTokenExpiresAt,
      })
    }

    if (validated && !validated.ok) {
      return NextResponse.json({
        error: 'VALIDATION_ERROR',
        message: validated.message,
        fields: validated.fields,
      }, { status: 400 })
    }

    if (!isDate(diveDate))
      return NextResponse.json({ error: '日付が不正です' }, { status: 400 })
    if (diveDate < new Date().toISOString().slice(0, 10))
      return NextResponse.json({ error: '過去の日付は指定できません' }, { status: 400 })
    if (exactTime && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(exactTime))
      return NextResponse.json({ error: '時間が不正です' }, { status: 400 })
    if (!courseName && !(validated?.ok && getCourseName(validated.data.courseId)))
      return NextResponse.json({ error: 'コースを選択してください' }, { status: 400 })
    if (!guestName || guestName.length > 50 || !guestPhone || guestPhone.length > 20)
      return NextResponse.json({ error: '必須項目が未入力です' }, { status: 400 })
    if (typeof timeSlot !== 'string' || !TIME_SLOTS.includes(timeSlot as ReservationTimeSlot))
      return NextResponse.json({ error: '時間帯が不正です' }, { status: 400 })
    if (staffNote.length > 500 || guestEmail.length > 254 || (guestEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)))
      return NextResponse.json({ error: '入力内容を確認してください' }, { status: 400 })
    if (!Number.isInteger(guestCount) || guestCount < 1 || guestCount > 20)
      return NextResponse.json({ error: '人数は1〜20名で指定してください' }, { status: 400 })

    const now = new Date().toISOString()
    const input: ReservationInput = {
      id: await generateReservationId(diveDate),
      createdAt: now,
      updatedAt: now,
      diveDate,
      ...(exactTime ? { time: exactTime, legacyTime: exactTime } : {}),
      timeSlot: timeSlot as ReservationTimeSlot,
      ...(courseId ? { courseId } : {}),
      courseName: courseName || (validated?.ok ? getCourseName(validated.data.courseId) : ''),
      guestName,
      guestPhone,
      ...(guestEmail ? { guestEmail } : {}),
      guestCount,
      channel: 'hp',
      status: DEFAULT_STATUS_ID,
      questionnaireCompleted: false,
      questionnaireToken: generateQuestionnaireToken(),
      questionnaireTokenExpiresAt: getQuestionnaireExpiry(diveDate),
      staffNote,
    }
    const reservation = normalizeReservationInput(input)
    const saved = await withStoreWriteLock(() => store.addReservation(reservation))
    return NextResponse.json({
      ok: true,
      id: saved.id,
      questionnaireToken: saved.questionnaireToken,
      questionnaireTokenExpiresAt: saved.questionnaireTokenExpiresAt,
    })
  } catch (err) {
    if (err instanceof ReservationIdempotencyConflictError)
      return NextResponse.json({ error: err.message }, { status: 409 })
    console.error('[POST /api/public/bookings]', err)
    if (err instanceof ReservationValidationError) {
      return NextResponse.json({
        error: 'VALIDATION_ERROR',
        message: err.message,
        fields: err.fields,
      }, { status: 400 })
    }
    if (err instanceof RateLimitedError) {
      return NextResponse.json({ error: MSG.RATE_LIMITED }, { status: 503 })
    }
    if (err instanceof StoreBusyError) {
      return NextResponse.json({ error: '保存処理中です。時間をおいて再度お試しください。' }, { status: 503 })
    }
    return NextResponse.json({ error: 'Failed to create booking' }, { status: 500 })
  }
}
