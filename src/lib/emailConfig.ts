const DEFAULT_SHOP_NAME = '沖ダイブ・パートナー'

export const NO_REPLY_NOTICE =
  '※ 本メールは送信専用アドレスから自動送信されています。直接ご返信いただいてもお答えできません。'

export function escapeEmailHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/** メール件名・差出人表示名に使う店舗名。未設定時は既定名を返す。 */
export function getEmailShopName(): string {
  return process.env.SHOP_NAME?.trim() || DEFAULT_SHOP_NAME
}

/** 任意の返信先アドレス（Resend の reply_to / Webhook の replyTo に渡す）。不正形式は無視する。 */
export function getEmailReplyTo(): string | undefined {
  const value = process.env.EMAIL_REPLY_TO?.trim()
  if (!value || /[\r\n]/.test(value) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    return undefined
  }
  return value
}

/** メール本文末尾に出力する店舗問い合わせ先（電話番号・問い合わせメールアドレス等）。 */
export function getShopContactInfo(): string | undefined {
  return process.env.SHOP_CONTACT_INFO?.trim() || undefined
}

export function buildNoReplyFooterLines(): string[] {
  const replyTo = getEmailReplyTo()
  const contactInfo = getShopContactInfo()
  const lines: string[] = []
  if (!replyTo) lines.push(NO_REPLY_NOTICE)
  if (contactInfo) lines.push(`お問い合わせ先: ${contactInfo}`)
  return lines
}

export function buildNoReplyFooterHtml(): string {
  const replyTo = getEmailReplyTo()
  const contactInfo = getShopContactInfo()
  const parts: string[] = []
  if (!replyTo) parts.push(escapeEmailHtml(NO_REPLY_NOTICE))
  if (contactInfo) parts.push(`お問い合わせ先: ${escapeEmailHtml(contactInfo)}`)
  return parts.length > 0 ? `<p>${parts.join('<br>')}</p>` : ''
}
