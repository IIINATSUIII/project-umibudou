/**
 * 公開API（ログイン不要）の回数制限。
 *
 * 公開予約は受付メールを送るため、制限がないと他人のメールアドレス宛てのスパムに使われ、
 * 送信元ドメインの評判低下・送信枠の消費・偽予約による一覧の汚染が起こる。
 *
 * - 送信元ごと：信頼できる送信元IPが取れる場合（Vercel）だけ数える（registrationClientKey）
 * - 全体：送信元に関係なく数える（ヘッダーを偽装しても超えられない）
 * - 宛先ごと：同じメールアドレスへの受付メールの数
 *
 * PostgreSQL（DATA_STORE=postgres）では public_rate_limits テーブルで全インスタンス共通に数え、
 * それ以外（開発の JSON / Sheets）はプロセス内メモリで数える。
 */
import { createHash } from 'node:crypto'
import { NextResponse, type NextRequest } from 'next/server'
import { registrationClientKey } from './registerRateLimit'

export type PublicRateLimitRule = { limit: number; windowMs: number }

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

/**
 * 同じメールアドレスで受け付ける公開予約（＝受付メール）の、24時間あたりの上限。
 * 数は「実際にできた予約」で数える（入力ミスや、同じ Idempotency-Key での再送は数えない）。
 */
export const RECEIPTS_PER_RECIPIENT_PER_DAY = 5
export const RECEIPT_WINDOW_MS = DAY

export const PUBLIC_RATE_LIMITS = {
  /** 公開予約：同じ送信元から1時間に10件 */
  bookingPerClient: { limit: 10, windowMs: HOUR },
  /**
   * 受付メール：全体で1時間に120通。超えても予約は受け付け、メールだけを送らずに保留する
   * （攻撃でこの上限を使い切られても、予約の受付は止めない。スタッフは受付メールの再送で後から送れる）。
   */
  receiptGlobal: { limit: 120, windowMs: HOUR },
  /**
   * 問診・下書き・キャンセル申請・受付QR：同じ送信元から1時間に600回。
   * ショップの Wi-Fi から団体のお客様がまとめて問診を入力しても止まらないよう、多めにしている。
   */
  guestPerClient: { limit: 600, windowMs: HOUR },
} as const satisfies Record<string, PublicRateLimitRule>

type Window = { count: number; startedAt: number }
const memory = new Map<string, Window>()
const MAX_TRACKED_KEYS = 20_000

function windowStart(now: number, windowMs: number): number {
  return Math.floor(now / windowMs) * windowMs
}

/** 宛先などの個人情報をそのまま保存しないよう、キーはハッシュにする */
export function rateLimitKey(kind: string, value: string): string {
  return `${kind}:${createHash('sha256').update(value.trim().toLowerCase()).digest('base64url').slice(0, 32)}`
}

function consumeInMemory(key: string, rule: PublicRateLimitRule, now: number): boolean {
  const start = windowStart(now, rule.windowMs)
  const current = memory.get(key)
  const window = current && current.startedAt === start ? current : { count: 0, startedAt: start }
  if (window.count >= rule.limit) return true
  window.count += 1
  memory.delete(key)
  while (memory.size >= MAX_TRACKED_KEYS) {
    const oldest = memory.keys().next().value
    if (oldest === undefined) break
    memory.delete(oldest)
  }
  memory.set(key, window)
  return false
}

async function consumeInDatabase(key: string, rule: PublicRateLimitRule, now: number): Promise<boolean> {
  const { query } = await import('./db')
  const start = new Date(windowStart(now, rule.windowMs)).toISOString()
  // 上限に達していなければ1つ数える。上限に達していれば行を返さない（数えない）
  const result = await query<{ count: number }>(
    `INSERT INTO public_rate_limits (key, window_start, count)
       VALUES ($1, $2, 1)
     ON CONFLICT (key, window_start) DO UPDATE
       SET count = public_rate_limits.count + 1
       WHERE public_rate_limits.count < $3
     RETURNING count`,
    [key, start, rule.limit],
  )
  // ときどき古い記録を消す（2日より前の窓）
  if (Math.random() < 0.01) {
    await query("DELETE FROM public_rate_limits WHERE window_start < now() - interval '2 days'").catch(() => undefined)
  }
  return (result.rowCount ?? 0) === 0
}

let warnedMissingTable = false

/**
 * DBで数える。マイグレーション（022_public_rate_limits.sql）を適用し忘れてテーブルがないときは、
 * 予約や問診の受付を止めないよう、警告を出してプロセス内メモリで数える。
 */
async function consumeInDatabaseOrMemory(key: string, rule: PublicRateLimitRule, now: number): Promise<boolean> {
  try {
    return await consumeInDatabase(key, rule, now)
  } catch (error) {
    if ((error as { code?: string }).code !== '42P01') throw error // 42P01: テーブルがない
    if (!warnedMissingTable) {
      warnedMissingTable = true
      console.warn('[publicRateLimit] public_rate_limits テーブルがありません。npm run db:migrate を実行してください。適用するまではプロセス内メモリで数えます。')
    }
    return consumeInMemory(key, rule, now)
  }
}

/**
 * 1回数える。上限に達していれば数えずに true（制限中）を返す。
 * 複数の規則は順に数え、どれかが上限なら true を返す。
 */
export async function consumePublicQuota(
  checks: { key: string; rule: PublicRateLimitRule }[],
  now = Date.now(),
): Promise<boolean> {
  if (process.env.NODE_ENV === 'test' && process.env.PUBLIC_RATE_LIMIT_IN_TESTS !== 'true') return false
  for (const { key, rule } of checks) {
    const limited = process.env.DATA_STORE === 'postgres'
      ? await consumeInDatabaseOrMemory(key, rule, now)
      : consumeInMemory(key, rule, now)
    if (limited) return true
  }
  return false
}

/** テスト用 */
export function resetPublicRateLimits(): void {
  memory.clear()
}

/**
 * 氏名にURLやメールアドレスのような文字列が含まれるか（受付メールの本文に載るため、リンクとして悪用されないようにする）。
 * 「/」「:」「@」と、「英数字.英字2文字以上」（ドメイン名の形。bit.ly・example.shop など）を受け付けない。
 * 「Jr.」「S. Tanaka」のような、点の後に空白が来る書き方は通す。
 */
export function containsUrlLikeText(value: string): boolean {
  const normalized = value.normalize('NFKC')
  return /[/:@\\]/.test(normalized) || /[a-z0-9-]\.[a-z]{2,}/i.test(normalized)
}

export const PUBLIC_RATE_LIMITED_MESSAGE = '短時間に多くのお申し込みがありました。時間をおいてお試しいただくか、ショップへお電話ください。'

/**
 * 問診・キャンセル申請・受付QRの公開APIで、送信元ごとの回数を数える。
 * 上限を超えていれば 429 の応答を返す（送信元が分からない環境では数えない）。
 */
export async function guestRateLimitResponse(req: NextRequest): Promise<NextResponse | null> {
  const client = registrationClientKey(req)
  if (!client) return null
  let limited = false
  try {
    limited = await consumePublicQuota([
      { key: rateLimitKey('guest-client', client), rule: PUBLIC_RATE_LIMITS.guestPerClient },
    ])
  } catch (error) {
    // 回数を数えられない（DB障害など）ときは、お客様の受付を止めない
    console.error('[publicRateLimit] 回数を数えられませんでした', error instanceof Error ? error.name : 'unknown')
  }
  return limited
    ? NextResponse.json({ error: PUBLIC_RATE_LIMITED_MESSAGE }, { status: 429, headers: { 'Retry-After': '3600', 'Cache-Control': 'no-store' } })
    : null
}
