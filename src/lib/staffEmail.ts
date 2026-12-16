import { escapeEmailHtml, getEmailReplyTo, getEmailShopName } from '@/lib/emailConfig'

export type StaffApprovalEmailResult =
  | { sent: true; provider: 'resend' }
  | { sent: false; reason: 'not_configured' | 'send_failed' }

type StaffApprovalEmailInput = {
  to: string
  displayName: string
  role: 'admin' | 'staff'
  roleName?: string
  loginUrl: string
}

function roleLabel(role: StaffApprovalEmailInput['role'], roleName?: string): string {
  if (roleName?.trim()) return roleName.trim()
  return role === 'admin' ? 'オーナー' : 'スタッフ'
}

/**
 * Resend経由で、管理者がスタッフアカウントを承認したことを本人へ知らせる。
 * 登録申請の時点では送らない（本人確認なしの宛先へメールを送れてしまうため）。
 * パスワードはメールに含めない。
 */
export async function sendStaffApprovalEmail(
  input: StaffApprovalEmailInput,
): Promise<StaffApprovalEmailResult> {
  const apiKey = process.env.RESEND_API_KEY?.trim()
  const from = process.env.EMAIL_FROM?.trim()
  if (!apiKey || !from) return { sent: false, reason: 'not_configured' }

  const shopName = getEmailShopName()
  const replyTo = getEmailReplyTo()
  const safeShopName = escapeEmailHtml(shopName)
  const safeName = escapeEmailHtml(input.displayName)
  const safeEmail = escapeEmailHtml(input.to)
  const safeLoginUrl = escapeEmailHtml(input.loginUrl)
  const safeRole = escapeEmailHtml(roleLabel(input.role, input.roleName))
  const text = [
    `${input.displayName} 様`,
    '',
    `${shopName}のスタッフアカウントが管理者に承認され、ログインできるようになりました。`,
    `登録メールアドレス: ${input.to}`,
    `役職: ${roleLabel(input.role, input.roleName)}`,
    '',
    `ログイン: ${input.loginUrl}`,
    '',
    'このメールにパスワードは記載していません。',
    '登録に心当たりがない場合は管理者へ連絡してください。',
  ].join('\n')
  const html = `
    <p>${safeName} 様</p>
    <p>${safeShopName}のスタッフアカウントが管理者に承認され、ログインできるようになりました。</p>
    <p>登録メールアドレス: ${safeEmail}</p>
    <p>権限: ${safeRole}</p>
    <p><a href="${safeLoginUrl}">ログイン画面を開く</a></p>
    <p>このメールにパスワードは記載していません。登録に心当たりがない場合は管理者へ連絡してください。</p>
  `

  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [input.to],
        ...(replyTo ? { reply_to: replyTo } : {}),
        subject: `【${shopName}】スタッフアカウントが承認されました`,
        text,
        html,
      }),
      signal: AbortSignal.timeout(10_000),
    })

    if (!response.ok) {
      console.error('[staff email] provider rejected message', { status: response.status })
      return { sent: false, reason: 'send_failed' }
    }
    return { sent: true, provider: 'resend' }
  } catch (error) {
    console.error('[staff email] provider request failed', error instanceof Error ? error.message : 'unknown error')
    return { sent: false, reason: 'send_failed' }
  }
}


