/**
 * ログイン失敗の回数制限（プロセス内メモリ）。
 *
 * - メールアドレスごと：15分に5回失敗すると、その15分が終わるまで拒否する（総当たり対策）
 * - 送信元ごと：信頼できる送信元IPが取れる場合（Vercel）だけ、15分に30回失敗すると拒否する
 *   （多数のアカウントに同じパスワードを試す攻撃への対策）
 * - 記録数が上限に達したら、最も古い記録から消す。
 *   以前は上限に達すると記録のない全員を拒否していたため、存在しないメールアドレスで失敗を
 *   積み上げるだけで、正しいスタッフ全員がログインできなくなった。
 *
 * 複数インスタンス間では共有されない。共有が必要になったら DB などの共有保存先へ移す。
 */
const WINDOW_MS = 15 * 60 * 1000
const MAX_FAILURES_PER_EMAIL = 5
const MAX_FAILURES_PER_CLIENT = 30
const MAX_TRACKED_KEYS = 10_000

type FailureState = { count: number; firstFailureAt: number; blockedUntil: number }

// Map は追加順を保つので、先頭が最も古い記録になる
const failures = new Map<string, FailureState>()

function emailKey(email: string): string {
  return `email:${email.trim().toLowerCase()}`
}

function clientKey(client: string): string {
  return `client:${client}`
}

function pruneExpired(now: number): void {
  for (const [key, state] of failures) {
    if (now - state.firstFailureAt >= WINDOW_MS) failures.delete(key)
  }
}

function isBlocked(key: string, now: number): boolean {
  const state = failures.get(key)
  return Boolean(state && state.blockedUntil > now)
}

function record(key: string, limit: number, now: number): void {
  const current = failures.get(key)
  if (!current || now - current.firstFailureAt >= WINDOW_MS) {
    failures.delete(key)
    while (failures.size >= MAX_TRACKED_KEYS) {
      const oldest = failures.keys().next().value
      if (oldest === undefined) break
      failures.delete(oldest)
    }
    failures.set(key, { count: 1, firstFailureAt: now, blockedUntil: limit <= 1 ? now + WINDOW_MS : 0 })
    return
  }
  const count = current.count + 1
  failures.set(key, {
    count,
    firstFailureAt: current.firstFailureAt,
    blockedUntil: count >= limit ? current.firstFailureAt + WINDOW_MS : 0,
  })
}

/** このメールアドレス、またはこの送信元からのログインを、今は拒否すべきか */
export function isLoginRateLimited(email: string, client: string | null = null, now = Date.now()): boolean {
  pruneExpired(now)
  if (isBlocked(emailKey(email), now)) return true
  return client ? isBlocked(clientKey(client), now) : false
}

export function recordLoginFailure(email: string, client: string | null = null, now = Date.now()): void {
  pruneExpired(now)
  record(emailKey(email), MAX_FAILURES_PER_EMAIL, now)
  if (client) record(clientKey(client), MAX_FAILURES_PER_CLIENT, now)
}

/** ログインに成功したら、そのメールアドレスの失敗記録を消す（送信元の記録は残す） */
export function clearLoginFailures(email: string): void {
  failures.delete(emailKey(email))
}

/** テスト用 */
export function resetLoginFailures(): void {
  failures.clear()
}
