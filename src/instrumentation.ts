/**
 * サーバーの起動時に一度だけ実行される（Next.js の instrumentation。ビルド時には実行されない）。
 * 本番で保存先が決まらない設定なら、ここでエラーにする（Issue #209）。Next.js はサーバーの準備に失敗したとして
 * ログに理由を出し、すべての画面・API が 500 を返すため、デプロイ直後のヘルスチェックで気付ける
 * （何もしないと、ヘルスチェックは通るのに保存・読み取りだけが失敗し、気付きにくい）。
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { selectDataStore } = await import('./lib/dataStoreSelection')
  const selection = selectDataStore(process.env)
  if (selection.kind === 'misconfigured') {
    throw new Error(`[dataStore] ${selection.reason}`)
  }
  // スタッフアカウントは PostgreSQL に保存する。本番で DATABASE_URL がないと、登録・承認・役職の管理ができず、
  // 環境変数 STAFF_CREDENTIALS のアカウントだけでログインする（ローカルのファイルは使わない）
  if (process.env.NODE_ENV === 'production' && !process.env.DATABASE_URL?.trim()) {
    console.warn('[staffAccounts] DATABASE_URL がないため、スタッフは STAFF_CREDENTIALS のアカウントだけでログインします（登録・承認・役職の管理はできません）。')
  }
}
