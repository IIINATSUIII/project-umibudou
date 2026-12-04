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
