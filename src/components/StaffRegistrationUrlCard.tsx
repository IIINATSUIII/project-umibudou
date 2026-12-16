'use client'

import { useEffect, useRef, useState } from 'react'
import { staffRegistrationUrl } from '@/lib/staffLoginDestination'

type Props = {
  /** テストや SSR 向けに明示指定できるオリジン。未指定時はブラウザの `window.location.origin` を使う。 */
  origin?: string
}

export default function StaffRegistrationUrlCard({ origin }: Props) {
  const [resolvedOrigin, setResolvedOrigin] = useState(origin ?? '')
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const copyTimerRef = useRef<number | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (origin !== undefined) {
      setResolvedOrigin(origin)
      return
    }
    if (typeof window !== 'undefined' && window.location.origin) {
      setResolvedOrigin(window.location.origin)
    }
  }, [origin])

  const url = staffRegistrationUrl(resolvedOrigin)

  async function handleCopy() {
    setCopyError('')
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url)
      } else {
        throw new Error('clipboard unavailable')
      }
      setCopied(true)
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false)
        copyTimerRef.current = null
      }, 2500)
    } catch {
      setCopied(false)
      setCopyError('自動コピーできませんでした。URL欄を選択してコピーしてください。')
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="mb-1 font-semibold text-slate-800">スタッフ登録用 URL</h2>
      <p className="mb-3 text-xs text-slate-500">
        新しいスタッフへこの URL を共有すると、アカウント作成画面が直接開きます。登録申請が届いたら下の「承認待ち」から承認してください。
      </p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          type="text"
          readOnly
          aria-label="スタッフ登録用 URL"
          value={url}
          onFocus={(e) => e.currentTarget.select()}
          className="w-full flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700"
        />
        <button
          type="button"
          onClick={handleCopy}
          className="shrink-0 rounded-lg bg-ocean-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-ocean-700"
        >
          {copied ? 'コピーしました' : 'URL をコピー'}
        </button>
      </div>
      {copied && (
        <p role="status" className="mt-2 text-xs font-medium text-green-700">
          スタッフ登録用 URL をクリップボードにコピーしました。
        </p>
      )}
      {copyError && (
        <p role="alert" className="mt-2 text-xs text-red-700">
          {copyError}
        </p>
      )}
    </section>
  )
}
