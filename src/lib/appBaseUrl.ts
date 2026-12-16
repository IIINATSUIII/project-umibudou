/**
 * 外部へ案内する URL（承認メールのログインリンク、スタッフ登録用 URL など）のオリジンを決める。
 *
 * - `APP_BASE_URL` が正しい http(s) URL なら、そのオリジンを優先する（プレビュー環境や
 *   localhost で管理画面を開いても、本番の URL を案内できるようにするため）。
 * - 未設定・不正な値なら、リクエストを受けたオリジンを使う。
 * - どちらも使えなければ、開発用の既定オリジンを返す。
 */
export const FALLBACK_APP_ORIGIN = 'http://127.0.0.1:3030'

function toHttpOrigin(value: string | null | undefined): string | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.origin
  } catch {
    return null
  }
}

export function resolveAppOrigin(
  requestUrl: string | null | undefined,
  configuredBaseUrl: string | null | undefined = process.env.APP_BASE_URL,
): string {
  return toHttpOrigin(configuredBaseUrl) ?? toHttpOrigin(requestUrl) ?? FALLBACK_APP_ORIGIN
}

/** `path`（先頭スラッシュ付き、クエリ可）を案内用オリジンに付けた完全な URL を返す。 */
export function resolveAppUrl(
  path: string,
  requestUrl: string | null | undefined,
  configuredBaseUrl: string | null | undefined = process.env.APP_BASE_URL,
): string {
  return new URL(path, resolveAppOrigin(requestUrl, configuredBaseUrl)).toString()
}
