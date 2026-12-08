'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { issueQuestionnaireUrl } from '@/lib/api'
import { buildCheckinPath } from '@/lib/checkinLink'
import { Copy, FileText, QrCode, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'

export default function QuestionnaireUrlButton({
  reservationId,
  onError,
}: {
  reservationId: string
  onError: (message: string) => void
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function issue(action: 'open' | 'copy' | 'reissue' | 'checkin') {
    if (busy) return
    if (
      action === 'reissue' &&
      !confirm('問診URLを再発行します。以前のURLは使えなくなります。')
    )
      return
    setBusy(true)
    try {
      const issued = await issueQuestionnaireUrl(
        reservationId,
        action === 'reissue'
      )
      if (!issued.questionnaireToken)
        throw new Error('URLの発行結果を確認できませんでした')
      const url = action === 'checkin'
        ? `${window.location.origin}${buildCheckinPath(reservationId, issued.questionnaireToken)}`
        : `${window.location.origin}/questionnaire/${encodeURIComponent(issued.questionnaireToken)}`
      if (action === 'open') router.push(url)
      else {
        await navigator.clipboard.writeText(url)
        setMessage(
          action === 'reissue'
            ? '再発行してコピーしました'
            : action === 'checkin'
              ? '受付QRリンクをコピーしました'
              : 'コピーしました'
        )
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'URLを発行できませんでした')
    } finally {
      setBusy(false)
    }
  }
  const actions = [
    { action: 'open', label: '問診を開く', icon: FileText },
    { action: 'copy', label: 'URLコピー', icon: Copy },
    { action: 'reissue', label: '再発行', icon: RefreshCw },
    { action: 'checkin', label: '受付QRリンクをコピー', icon: QrCode },
  ] as const
  return (
    <div className="flex flex-wrap items-center gap-1">
      {actions.map(({ action, label, icon: Icon }) => (
        <Button
          key={action}
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => issue(action)}
          className="h-7 px-2 text-primary hover:text-primary [&_svg]:size-3.5"
        >
          <Icon aria-hidden />
          {label}
        </Button>
      ))}
      {message && <span role="status" className="px-1 text-xs text-green-700">{message}</span>}
    </div>
  )
}
