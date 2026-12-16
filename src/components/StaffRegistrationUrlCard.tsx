'use client'

import { useEffect, useRef, useState } from 'react'

type Props = {
  /**
   * サーバー（`GET /api/auth/staff`）が `APP_BASE_URL` を優先して組み立てた共有用の登録 URL。
   * `undefined` は読み込み中、`null` は取得失敗。ブラウザで開いているオリジンからは組み立てない
   * （プレビュー環境や localhost の URL を新人スタッフへ渡してしまうのを防ぐため）。
   */
  url: string | null | undefined
}

const COPIED_MESSAGE_MS = 2500

export default function StaffRegistrationUrlCard({ url }: Props) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const timerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current)
  }, [])

  const ready = typeof url === 'string' && url.length > 0
  const placeholder = url === undefined ? '読み込み中…' : 'URL を取得できませんでした'

  async function handleCopy() {
    if (!ready) return
    setCopyError('')
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url)
      } else {
        throw new Error('clipboard unavailable')
      }
      setCopied(true)
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        setCopied(false)
      }, COPIED_MESSAGE_MS)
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
          value={ready ? url : ''}
          placeholder={placeholder}
          onFocus={(e) => e.currentTarget.select()}
          className="w-full flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-700"
        />
        <button
          type="button"
          onClick={handleCopy}
          disabled={!ready}
          className="shrink-0 rounded-lg bg-ocean-600 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-ocean-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {copied ? 'コピーしました' : 'URL をコピー'}
        </button>
      </div>
      {url === null && (
        <p role="alert" className="mt-2 text-xs text-red-700">
          スタッフ登録用 URL を取得できませんでした。画面を再読み込みしてください。
        </p>
      )}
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
