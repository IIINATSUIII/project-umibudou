/** 問診票管理画面（Issue #126）。IDは英数字・ハイフン・アンダースコアだけを許可する */
const QUESTIONNAIRE_DETAIL_PATH = /^\/questionnaires\/[A-Za-z0-9_-]{1,64}$/

/** ログイン後の遷移先は受付画面・問診票画面の固定パスだけを許可する。URLやQR資格は引き継がない。 */
export function staffLoginDestination(next: string | null): string {
  if (next === '/checkin/mobile' || next === '/questionnaire/scan' || next === '/questionnaires') return next
  if (next && QUESTIONNAIRE_DETAIL_PATH.test(next)) return next
  return '/dashboard'
}

export function staffLoginUrl(pathname: string): string {
  const next = staffLoginDestination(pathname)
  return next === '/dashboard' ? '/login' : `/login?next=${encodeURIComponent(next)}`
}

export const STAFF_REGISTER_LOGIN_PATH = '/login?mode=register'

/** スタッフ招待・アカウント作成画面の共有 URL を組み立てる。 */
export function staffRegistrationUrl(origin?: string | null): string {
  const normalizedOrigin = origin?.trim().replace(/\/+$/, '')
  return normalizedOrigin ? `${normalizedOrigin}${STAFF_REGISTER_LOGIN_PATH}` : STAFF_REGISTER_LOGIN_PATH
}

/** ログイン画面のクエリ文字列から初期表示モード（ログイン / アカウント作成）を判定する。 */
export function resolveLoginMode(search: string | null | undefined): 'login' | 'register' {
  if (!search) return 'login'
  return new URLSearchParams(search).get('mode') === 'register' ? 'register' : 'login'
}
