'use client'

import { useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  ChevronDown,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Mail,
  QrCode,
  RefreshCw,
} from 'lucide-react'
import { toast } from 'sonner'
import { issueQuestionnaireUrl } from '@/lib/api'
import { buildCheckinPath } from '@/lib/checkinLink'
import { buttonVariants } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'

export default function QuestionnaireUrlButton({
  reservationId,
  onError,
}: {
  reservationId: string
  onError: (message: string) => void
}) {
  const router = useRouter()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const reissueRequested = useRef(false)
  const [busy, setBusy] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [confirmReissueOpen, setConfirmReissueOpen] = useState(false)

  async function issue(action: 'open' | 'copy' | 'reissue' | 'checkin') {
    if (busy) return
    setBusy(true)
    try {
      const issued = await issueQuestionnaireUrl(reservationId, action === 'reissue')
      if (!issued.questionnaireToken) {
        throw new Error('URLの発行結果を確認できませんでした')
      }
      const url =
        action === 'checkin'
          ? `${window.location.origin}${buildCheckinPath(reservationId, issued.questionnaireToken)}`
          : `${window.location.origin}/questionnaire/${encodeURIComponent(issued.questionnaireToken)}`

      if (action === 'open') {
        router.push(url)
      } else {
        await navigator.clipboard.writeText(url)
        const text =
          action === 'reissue'
            ? '問診URLを再発行してコピーしました'
            : action === 'checkin'
              ? '受付QRリンクをコピーしました'
              : '問診URLをコピーしました'
        toast.success(text)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'URLを発行できませんでした'
      onError(msg)
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  async function sendEmail() {
    if (busy) return
    setBusy(true)
    try {
      const res = await fetch('/api/reservations/questionnaire-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: reservationId }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(
          typeof data.error === 'string' ? data.error : '問診票URLメールを送信できませんでした',
        )
      }
      toast.success('登録メールアドレスへ問診URLを送信しました')
    } catch (err) {
      const msg = err instanceof Error ? err.message : '問診票URLメールを送信できませんでした'
      onError(msg)
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <DropdownMenu
        open={menuOpen}
        onOpenChange={(open) => {
          if (!open || !busy) setMenuOpen(open)
        }}
      >
        <DropdownMenuTrigger
          ref={triggerRef}
          type="button"
          aria-disabled={busy}
          className={buttonVariants({ variant: 'outline', size: 'xs', className: 'aria-disabled:opacity-50' })}
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Link2 className="h-3.5 w-3.5 text-ocean-600" />
          )}
          <span>問診リンク</span>
          <ChevronDown className="h-3 w-3 text-slate-400" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (!reissueRequested.current) return
            // ドロップダウンを閉じてからダイアログにフォーカスを渡す。
            event.preventDefault()
            reissueRequested.current = false
            setConfirmReissueOpen(true)
          }}
        >
          <DropdownMenuLabel>問診・受付リンク</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => issue('open')}>
            <ExternalLink className="h-3.5 w-3.5 text-ocean-600" />
            <span>問診ページを開く</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => issue('copy')}>
            <Copy className="h-3.5 w-3.5 text-slate-500" />
            <span>問診URLをコピー</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={sendEmail}>
            <Mail className="h-3.5 w-3.5 text-ocean-600" />
            <span>メールで問診URLを送信</span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => issue('checkin')}>
            <QrCode className="h-3.5 w-3.5 text-teal-600" />
            <span>受付QRリンクをコピー</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => { reissueRequested.current = true }}
            className="text-amber-700 focus:bg-amber-50 focus:text-amber-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>URLを再発行する</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <AlertDialog open={confirmReissueOpen} onOpenChange={setConfirmReissueOpen}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            triggerRef.current?.focus()
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>問診URLを再発行しますか？</AlertDialogTitle>
            <AlertDialogDescription>
              新しい問診URLを発行してクリップボードにコピーします。以前のURLは無効になり、使用できなくなります。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>キャンセル</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => issue('reissue')}
              className="bg-amber-600 text-white hover:bg-amber-700"
            >
              再発行してコピー
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
