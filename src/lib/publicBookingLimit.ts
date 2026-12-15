/**
 * 公開予約の回数制限（Issue #206）。入力チェックを通った後、保存の直前に呼ぶ。
 *
 * - 同じ Idempotency-Key の再送（通信エラー後の再試行）は、すでにできた予約を返すだけなので数えない
 * - 同じメールアドレスの予約は、実際にできた予約の数で判定する（入力ミスで弾かれた送信は数えない）
 * - 送信元ごと・全体の回数は、上の確認を通った後に数える
 */
import { NextResponse, type NextRequest } from 'next/server'
import { store } from './dataStore'
import {
  consumePublicQuota,
  PUBLIC_RATE_LIMITED_MESSAGE,
  PUBLIC_RATE_LIMITS,
  rateLimitKey,
  RECEIPT_WINDOW_MS,
  RECEIPTS_PER_RECIPIENT_PER_DAY,
} from './publicRateLimit'
import { registrationClientKey } from './registerRateLimit'
import type { Reservation } from '@/types'

export const RECIPIENT_LIMITED_MESSAGE =
  '同じメールアドレスからのお申し込みが多いため、受け付けられませんでした。ショップへお電話でお問い合わせください。'

const normalizeEmail = (value: string) => value.trim().toLowerCase()

async function isReplay(requestKey: string): Promise<boolean> {
  if (!requestKey) return false
  if (store.findReservationByPublicRequestKey) return Boolean(await store.findReservationByPublicRequestKey(requestKey))
  return (await store.getReservations()).some((reservation) => reservation.publicRequestKey === requestKey)
}

/** 指定の時刻以降に、公開予約フォームから同じメールアドレスでできた予約の数 */
export function countRecentPublicReservations(reservations: Reservation[], email: string, sinceIso: string): number {
  const target = normalizeEmail(email)
  return reservations.filter((reservation) =>
    reservation.channel === 'hp' &&
    normalizeEmail(reservation.guestEmail ?? '') === target &&
    (reservation.createdAt ?? '') >= sinceIso).length
}

async function recentReservationsByEmail(email: string, sinceIso: string): Promise<number> {
  if (store.countRecentPublicReservationsByEmail) return store.countRecentPublicReservationsByEmail(normalizeEmail(email), sinceIso)
  return countRecentPublicReservations(await store.getReservations(), email, sinceIso)
}

const limitedResponse = (message: string) =>
  NextResponse.json({ error: message }, { status: 429, headers: { 'Retry-After': '3600', 'Cache-Control': 'no-store' } })

export type BookingLimitResult =
  | { response: NextResponse }
  | { response: null; holdReceipt: boolean }

/**
 * 公開予約の回数を確かめる。
 * - 再送：数えない
 * - 同じメールアドレスで24時間に5件：予約ごと受け付けない（429）
 * - 同じ送信元から1時間に10件：予約ごと受け付けない（429）
 * - 全体の受付メールが1時間に120通：予約は受け付け、受付メールだけを保留する（holdReceipt）
 */
export async function checkBookingLimits(
  req: NextRequest,
  { guestEmail, requestKey }: { guestEmail: string; requestKey: string },
  now = Date.now(),
): Promise<BookingLimitResult> {
  if (process.env.NODE_ENV === 'test' && process.env.PUBLIC_RATE_LIMIT_IN_TESTS !== 'true') return { response: null, holdReceipt: false }
  if (await isReplay(requestKey)) return { response: null, holdReceipt: false }
  if (guestEmail) {
    const since = new Date(now - RECEIPT_WINDOW_MS).toISOString()
    if (await recentReservationsByEmail(guestEmail, since) >= RECEIPTS_PER_RECIPIENT_PER_DAY) {
      return { response: limitedResponse(RECIPIENT_LIMITED_MESSAGE) }
    }
  }
  const client = registrationClientKey(req)
  if (client && await consumePublicQuota([{ key: rateLimitKey('booking-client', client), rule: PUBLIC_RATE_LIMITS.bookingPerClient }], now)) {
    return { response: limitedResponse(PUBLIC_RATE_LIMITED_MESSAGE) }
  }
  // 受付メールを送る予約だけ、全体の送信数を数える
  const holdReceipt = Boolean(guestEmail) &&
    await consumePublicQuota([{ key: 'receipt-global', rule: PUBLIC_RATE_LIMITS.receiptGlobal }], now)
  if (holdReceipt) console.warn('[publicBookingLimit] 受付メールの全体の上限に達したため、受付メールを保留しました')
  return { response: null, holdReceipt }
}
