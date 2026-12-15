'use client'

import Link from 'next/link'
import { useState } from 'react'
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
import type { useCheckinInbox } from '@/lib/useCheckinInbox'

export default function CheckinInbox({
  onSelect,
  disabled,
  items,
  error,
  intervalSeconds,
}: {
  onSelect: (id: string) => Promise<void>
  disabled: boolean
} & ReturnType<typeof useCheckinInbox>) {
  const [busyId, setBusyId] = useState('')

  async function select(id: string) {
    setBusyId(id)
    try {
      await onSelect(id)
    } finally {
      setBusyId('')
    }
  }

  return (
    <Card className="rounded-xl shadow-none" aria-label="スマホからの受付待ち">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 border-b border-slate-100 px-4 py-3">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Inbox className="h-4 w-4 text-ocean-600" />
          <span>スマホからの受付待ち</span>
          {!error && items && <Badge variant={items.length > 0 ? 'ocean' : 'secondary'}>{items.length}件</Badge>}
        </CardTitle>
        <Badge variant="outline" className="text-[10px] font-normal text-slate-500">
          {intervalSeconds}秒更新
        </Badge>
      </CardHeader>

      <CardContent className="p-4 space-y-3">
        <p className="text-xs text-slate-500">
          対象者を選んで問診を確認し、名簿へ追加すると受付が完了します。
        </p>

        {error && (
          <Alert variant="destructive" role="alert">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {!error && items === null && <p role="status" className="text-xs text-slate-500">受付待ちを確認中…</p>}
        {!error && items?.length === 0 && (
          <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 py-5 text-center text-xs text-slate-500">
            現在、受付待ちはありません。
          </div>
        )}

        {items && items.length > 0 && (
          <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
            {items.map((item) => {
              const rowClass = 'group flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-ocean-50/50 disabled:opacity-50'
              const content = <>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-slate-900 group-hover:text-ocean-700">
                      {item.name} 様
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      {item.held ? <Badge variant="warning">受付保留</Badge>
                        : item.manual ? <Badge variant="warning">QR使用済み・名簿未登録</Badge>
                        : <Badge variant="ocean">受付待ち</Badge>}
                    </div>
                    <div className="mt-1 flex items-center gap-1 text-xs text-slate-500">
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
                    <span>{busyId === item.questionnaireId ? '照合中…' : item.held ? '保留の詳細' : item.manual ? '手動で照合' : '問診を確認'}</span>
                    <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
                  </span>
              </>
              return (
                <li key={item.id}>
                  {item.held && !disabled && !busyId ? (
                    <Link href={`/questionnaires/${encodeURIComponent(item.questionnaireId)}?from=scan`} className={rowClass}>
                      {content}
                    </Link>
                  ) : (
                    <button type="button" disabled={disabled || Boolean(busyId)} onClick={() => void select(item.questionnaireId)} className={rowClass}>
                      {content}
                    </button>
                  )}
                </li>
              )
            })}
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
