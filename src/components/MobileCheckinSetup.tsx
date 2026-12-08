'use client'

import { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { AlertTriangle, ChevronDown, Copy, Smartphone } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'

export default function MobileCheckinSetup() {
  const [url, setUrl] = useState('')
  const [copied, setCopied] = useState('')

  useEffect(() => {
    // localhostはスマホからPCを参照できず、HTTPではカメラが利用できない。
    const { protocol, hostname, origin } = window.location
    if (protocol === 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
      setUrl(`${origin}/checkin/mobile`)
    }
  }, [])

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied('URLをコピーしました。')
      toast.success('スマホ用URLをコピーしました')
    } catch {
      setCopied('コピーできませんでした。下のURLを選択してコピーしてください。')
      toast.error('コピーできませんでした')
    }
  }

  return (
    <details className="group rounded-xl border border-slate-200 bg-white">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-semibold text-slate-800 hover:bg-slate-50/80">
        <span className="flex items-center gap-2">
          <Smartphone className="h-4 w-4 text-ocean-600" />
          <span>店舗スマホを準備する</span>
        </span>
        <ChevronDown className="h-4 w-4 text-slate-400 transition-transform group-open:rotate-180" />
      </summary>

      <div className="space-y-3 border-t border-slate-100 p-4">
        <ol className="list-decimal space-y-1.5 pl-5 text-xs text-slate-600">
          <li>店舗スマホの標準カメラで、下の案内QRを読み取ります。</li>
          <li>スタッフ用アカウントでログインします。</li>
          <li>「カメラを起動」を押し、お客さんの受付QRを読み取ります。</li>
        </ol>

        {url ? (
          <div className="space-y-3 pt-1">
            <div className="flex justify-center rounded-lg border border-slate-100 bg-slate-50 p-3">
              <QRCodeSVG
                value={url}
                size={180}
                includeMargin
                level="M"
                aria-label="スタッフ用QR読取画面を開く案内QR"
              />
            </div>
            <p className="text-xs text-slate-500">
              このQRは読取画面への案内用です。スマホでもスタッフのログインが必要です。
            </p>
            <p className="break-all select-all rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-700">
              {url}
            </p>
            <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
              <Copy className="h-3.5 w-3.5" />
              <span>スマホ用URLをコピー</span>
            </Button>
            {copied && (
              <p role="status" className="text-xs text-slate-600">
                {copied}
              </p>
            )}
          </div>
        ) : (
          <Alert variant="warning">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="text-xs">
              案内QRは店舗のHTTPSサイトで表示されます。ローカルPCのアドレスではスマホから利用できません。公開済みの店舗サイトでこの画面を開いてください。
            </AlertDescription>
          </Alert>
        )}

        <p className="text-[11px] text-slate-400">
          送信後はPCの「スマホからの受付待ち」で確認します。端末を変えても店舗内で同じ一覧を共有します。
        </p>
      </div>
    </details>
  )
}
