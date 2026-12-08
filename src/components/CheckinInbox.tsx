'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  Clock,
  Inbox,
  Smartphone,
} from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'

type Item = { id: string; questionnaireId: string; name: string; createdAt: string }

export default function CheckinInbox({
  onSelect,
  disabled,
  refreshKey,
}: {
  onSelect: (id: string) => Promise<void>
  disabled: boolean
  refreshKey: number
}) {
  const [items, setItems] = useState<Item[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [intervalSeconds, setIntervalSeconds] = useState(5)

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let interval = 5000
    async function poll() {
      try {
        if (!document.hidden) {
          const response = await fetch('/api/checkin-handoff', {
            cache: 'no-store',
            signal: controller.signal,
          })
          if (response.redirected || response.status === 401)
            throw new Error('ログインし直してください。')
          if (!response.ok)
            throw new Error('受付待ちを取得できません。通信状態を確認してください。')
          const data = (await response.json()) as { items: Item[]; pollIntervalMs?: number }
          interval = data.pollIntervalMs === 15000 ? 15000 : 5000
          if (!controller.signal.aborted) {
            setItems(data.items)
            setError('')
            setIntervalSeconds(interval / 1000)
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : '受付待ちを取得できません。')
        }
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, interval)
      }
    }
    void poll()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [refreshKey])

  async function select(id: string) {
    setBusy(true)
    try {
      await onSelect(id)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card className="rounded-xl shadow-none" aria-label="スマホからの受付待ち">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 border-b border-slate-100 px-4 py-3">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Inbox className="h-4 w-4 text-ocean-600" />
          <span>スマホからの受付待ち</span>
          <Badge variant={items.length > 0 ? 'ocean' : 'secondary'}>{items.length}件</Badge>
        </CardTitle>
        <Badge variant="outline" className="text-[10px] font-normal text-slate-500">
          {intervalSeconds}秒更新
        </Badge>
      </CardHeader>

      <CardContent className="p-4 space-y-3">
        <p className="text-xs text-slate-500">
          店舗内で共有されます。対象者を選び、問診確認後に名簿へ追加してください。
        </p>

        {error && (
          <Alert variant="destructive" role="alert">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {!error && items.length === 0 && (
          <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 py-5 text-center text-xs text-slate-500">
            現在、受付待ちはありません。
          </div>
        )}

        {items.length > 0 && (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={disabled || busy}
                  onClick={() => void select(item.questionnaireId)}
                  className="group flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-ocean-50/50 disabled:opacity-50"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 group-hover:text-ocean-700">
                      {item.name} 様
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 text-xs text-slate-400">
                      <Clock className="h-3 w-3" />
                      <span>
                        {new Date(item.createdAt).toLocaleTimeString('ja-JP', {
                          timeZone: 'Asia/Tokyo',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-ocean-700">
                    <span>問診を確認</span>
                    <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <Button asChild variant="outline" size="sm" className="w-full justify-center">
          <Link href="/checkin/mobile">
            <Smartphone className="h-3.5 w-3.5 text-ocean-600" />
            <span>店舗スマホ用のQR読取画面を開く</span>
          </Link>
        </Button>
      </CardContent>
    </Card>
  )
}
