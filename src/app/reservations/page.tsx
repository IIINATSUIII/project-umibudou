'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import WeatherWidget from '@/components/WeatherWidget'
import Navigation from '@/components/Navigation'
import { useAuth } from '@/lib/authContext'
import { useReservationLists } from '@/lib/useReservationLists'
import { patchReservation, ApiRequestError } from '@/lib/api'
import { getStatusName } from '@/lib/masters'
import {
  cancellationPhaseFor,
  cancelledReservationStatus,
  confirmedReservationStatus,
  isCancellableReservationStatus,
  isCancelledReservationStatus,
  isPendingReservationStatus,
  reservationMatchesCategory,
  reservationStatusLabel,
  type ReservationCategory,
} from '@/lib/reservationStatus'
import { hasPendingCancellationRequest } from '@/lib/cancellationRequest'
import QuestionnaireUrlButton from '@/components/QuestionnaireUrlButton'
import OtaCsvImport from '@/components/OtaCsvImport'
import { StatusBadge } from '@/components/StatusBadge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useConfirm } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/input'
import { PageLoading } from '@/components/ui/page-loading'
import { cn } from '@/lib/utils'
import {
  AlertCircle, AlertTriangle, Check, CheckCircle2, ClipboardCheck, MessageSquare, Phone, Plus, SearchX, X,
} from 'lucide-react'
import type { Reservation, QuestionnaireData } from '@/types'

const CHANNEL_LABELS: Record<Reservation['channel'], string> = {
  hp: 'HP', email: 'メール', phone: '電話', ota: 'OTA', sns:'SNS',google_form:'Googleフォーム',
}
const TIME_SLOT_LABELS: Record<Reservation['timeSlot'], string> = {
  morning: '午前', afternoon: '午後', full: '1日', unspecified: '指定なし',
}
const TIME_SLOT_ORDER: Record<Reservation['timeSlot'], number> = {
  morning: 0, afternoon: 1, full: 2, unspecified: 3,
}
function displayTime(reservation: Reservation): string {
  return reservation.time || TIME_SLOT_LABELS[reservation.timeSlot] || reservation.timeSlot
}

function statusLabel(status: string): string {
  return status.startsWith('STS-') ? getStatusName(status) : reservationStatusLabel(status)
}

function cancellationLabel(phase: 'before' | 'after'): string {
  return phase === 'after' ? '承認後キャンセル' : '確定前キャンセル／却下'
}

function formatCancellationDate(value?: string): string {
  if (!value) return '日時未登録'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '日時未登録'
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  }).format(date)
}

export default function ReservationsPage() {
  const user = useAuth()
  const router = useRouter()
  const [actionError,setActionError]=useState('')
  const [successMessage, setSuccessMessage] = useState('')
  // 空文字 = 全件表示。日付を選ぶとその日のみ表示
  const [dateFilter, setDateFilter] = useState('')
  const [category, setCategory] = useState<ReservationCategory>('all')
  const [confirm, confirmDialog] = useConfirm()

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('category') === 'cancelRequest') setCategory('cancelRequest')
    if (params.get('saved') === '1') {
      setSuccessMessage('保存しました。')
      window.history.replaceState({}, '', '/reservations')
    }
  }, [])

  useEffect(() => {
    if (user === null) router.push('/login')
  }, [user, router])

  const { reservations, setReservations, questionnaires, loading, loadError, reloadReservationsFresh } =
    useReservationLists(Boolean(user))

  function questionnaireIdFor(reservationId: string): string | undefined {
    return questionnaires.find((q) => q.reservationId === reservationId)?.id
  }

  const filtered = reservations
    .filter((r) => (!dateFilter || r.diveDate === dateFilter) && reservationMatchesCategory(r, category))
    .sort((a, b) => a.diveDate.localeCompare(b.diveDate) ||
      TIME_SLOT_ORDER[a.timeSlot] - TIME_SLOT_ORDER[b.timeSlot] ||
      (a.time ?? '').localeCompare(b.time ?? ''))

  const cancelRequestCount = reservations.filter((r) => reservationMatchesCategory(r, 'cancelRequest')).length

  async function handleCancel(id: string) {
    const reservation = reservations.find((item) => item.id === id)
    if (!reservation || !isCancellableReservationStatus(reservation.status)) return
    const ok = await confirm(hasPendingCancellationRequest(reservation)
      ? {
          title: 'キャンセル申請を承認しますか？',
          description: `${reservation.guestName}様の予約をキャンセルします。\nお客様へキャンセル成立のご連絡もお願いします。`,
          confirmLabel: '承認してキャンセル',
          destructive: true,
        }
      : {
          title: 'この予約をキャンセルしますか？',
          description: `${reservation.guestName}様（${reservation.diveDate} ${displayTime(reservation)}）`,
          confirmLabel: 'キャンセルする',
          destructive: true,
        })
    if (!ok) return
    try {
      const status = cancelledReservationStatus(reservation)
      await patchReservation(id, { status }, reservation.updatedAt ?? '')
      await reloadReservationsFresh()
      setActionError('')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '保存できませんでした')
      if (err instanceof ApiRequestError && err.status === 409) await reloadReservationsFresh()
    }
  }

  async function handleRejectRequest(id: string) {
    const reservation = reservations.find((item) => item.id === id)
    if (!reservation || !hasPendingCancellationRequest(reservation)) return
    const ok = await confirm({
      title: 'キャンセル申請を却下しますか？',
      description: '予約はそのまま残ります。\nお客様へは電話などで事情をお伝えください。',
      confirmLabel: '申請を却下',
    })
    if (!ok) return
    try {
      await patchReservation(id, { cancellationRequestStatus: 'rejected' }, reservation.updatedAt ?? '')
      await reloadReservationsFresh()
      setActionError('')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '保存できませんでした')
      if (err instanceof ApiRequestError && err.status === 409) await reloadReservationsFresh()
    }
  }

  async function handleConfirm(id: string) {
    const reservation = reservations.find((item) => item.id === id)
    if (!reservation || !isPendingReservationStatus(reservation.status)) return
    try {
      const status = confirmedReservationStatus(reservation)
      const updatedAt = await patchReservation(id, { status }, reservation.updatedAt ?? '')
      setReservations((prev) => prev.map((r) => r.id === id ? { ...r, status, updatedAt } : r))
      setActionError('')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '保存できませんでした')
      if (err instanceof ApiRequestError && err.status === 409) await reloadReservationsFresh()
    }
  }

  async function reloadAfterImport() {
    try { await reloadReservationsFresh() } catch { /* 次回の自動更新で反映される */ }
  }

  if (loading) return <PageLoading />

  const categories = [
    ['all', 'すべて'],
    ['confirmed', '承認済み（確定）'],
    ['progress', '進行中（受付・確認中）'],
    ['before', 'キャンセル／却下（確定前）'],
    ['after', '承認後キャンセル'],
    ['cancelRequest', `キャンセル申請（対応待ち ${cancelRequestCount}件）`],
  ] as const

  return (
    <div className="min-h-screen">
      <Navigation />
      {confirmDialog}
      <main className="mx-auto max-w-5xl space-y-4 px-4 py-6 pb-24 md:pb-8">
        <WeatherWidget />

        {actionError && (
          <Alert variant="destructive" role="alert"><AlertCircle aria-hidden /><AlertDescription>{actionError}</AlertDescription></Alert>
        )}
        {loadError && (
          <Alert variant="warning" role="status"><AlertTriangle aria-hidden /><AlertDescription>{loadError}</AlertDescription></Alert>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <h1 className="basis-full text-2xl font-bold tracking-tight sm:flex-1 sm:basis-auto">予約管理</h1>
          <Input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            aria-label="潜水日で絞り込み"
            className="w-auto"
          />
          {dateFilter && (
            <Button variant="outline" onClick={() => setDateFilter('')}>
              <X aria-hidden />すべて表示
            </Button>
          )}
          <Button asChild>
            <Link href="/reservations/new"><Plus aria-hidden />予約追加</Link>
          </Button>
          {/* 取込結果パネルは basis-full で操作行の下に折り返す */}
          <OtaCsvImport onImported={reloadAfterImport} />
        </div>

        <div role="group" aria-label="予約ステータスで絞り込み" className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
          {categories.map(([value, label]) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={category === value ? 'default' : 'outline'}
              aria-pressed={category === value}
              onClick={() => setCategory(value)}
              className={cn('shrink-0 rounded-full', value === 'cancelRequest' && cancelRequestCount > 0 && category !== value && 'border-amber-300 text-amber-900')}
            >
              {label}
            </Button>
          ))}
        </div>

        {successMessage && (
          <Alert variant="success" role="status"><CheckCircle2 aria-hidden /><AlertDescription>{successMessage}</AlertDescription></Alert>
        )}

        <Card className="overflow-hidden">
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center gap-2 py-14 text-sm text-muted-foreground">
              <SearchX className="size-6" aria-hidden />
              絞り込み条件に一致する予約はありません
            </div>
          ) : (
            <ul className="divide-y">
              {filtered.map((r) => {
                const questionnaireId = questionnaireIdFor(r.id)
                const cancelled = isCancelledReservationStatus(r.status)
                return (
                  <li key={r.id} className={cn('px-4 py-4', cancelled && 'bg-muted/40')}>
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <div className="w-14 shrink-0 pt-0.5 tabular-nums">
                          {!dateFilter && (
                            <div className="text-xs text-muted-foreground">{r.diveDate.slice(5).replace('-', '/')}</div>
                          )}
                          <div className="font-mono text-sm font-bold text-primary">{displayTime(r)}</div>
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className={cn('font-semibold', cancelled && 'text-muted-foreground line-through decoration-1')}>{r.guestName}</span>
                            <span className="text-sm text-muted-foreground">{r.guestCount}名</span>
                            <Badge variant="secondary">{CHANNEL_LABELS[r.channel]}</Badge>
                            <StatusBadge status={r.status}>{statusLabel(r.status)}</StatusBadge>
                          </div>
                          <div className="text-sm text-foreground/80">{r.courseName}</div>
                          <div className="flex items-center gap-1 text-xs text-muted-foreground">
                            <Phone className="size-3" aria-hidden />{r.guestPhone}
                          </div>
                          {hasPendingCancellationRequest(r) && (
                            <Alert variant="warning" className="px-3 py-2 text-xs [&>svg]:left-3 [&>svg]:top-2.5 [&>svg]:size-3.5 [&>svg~*]:pl-5">
                              <AlertTriangle aria-hidden />
                              <AlertDescription className="text-xs">
                                <p className="font-medium">
                                  お客様からキャンセル申請あり（{formatCancellationDate(r.cancellationRequestedAt)}）
                                  {r.cancellationRequestNote && ` · 理由: ${r.cancellationRequestNote}`}
                                </p>
                                <p>確認後、「申請を承認してキャンセル」か「申請を却下」を選んでください。</p>
                              </AlertDescription>
                            </Alert>
                          )}
                          {r.cancellationRequestStatus === 'rejected' && !cancelled && (
                            <div className="text-xs text-muted-foreground">キャンセル申請を却下済み（{formatCancellationDate(r.cancellationRequestResolvedAt)}）</div>
                          )}
                          {cancelled && (
                            <div className="text-xs text-red-700">
                              {cancellationPhaseFor(r)
                                ? cancellationLabel(cancellationPhaseFor(r) as 'before' | 'after')
                                : 'キャンセル履歴未登録'}
                              {' · '}{formatCancellationDate(r.cancelledAt)}
                              {r.cancellationReason && ` · 理由: ${r.cancellationReason}`}
                            </div>
                          )}
                          {r.staffNote && (
                            <div className="flex items-start gap-1.5 rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
                              <MessageSquare className="mt-0.5 size-3 shrink-0" aria-hidden />{r.staffNote}
                            </div>
                          )}
                          <div className="-ml-2 pt-1">
                            <QuestionnaireUrlButton reservationId={r.id} onError={setActionError} />
                          </div>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2 pl-[4.25rem] sm:w-48 sm:flex-col sm:pl-0">
                        {isPendingReservationStatus(r.status) && (
                          <Button size="sm" variant="success" onClick={() => handleConfirm(r.id)}>
                            <Check aria-hidden />確定する
                          </Button>
                        )}
                        {questionnaireId && (
                          <Button asChild size="sm" variant="outline" className="border-teal-200 bg-teal-50 text-teal-700 hover:bg-teal-100 hover:text-teal-800">
                            <Link href={`/questionnaire/scan?id=${questionnaireId}`}><ClipboardCheck aria-hidden />問診確認</Link>
                          </Button>
                        )}
                        {isCancellableReservationStatus(r.status) && (
                          <Button size="sm" variant="destructive-outline" onClick={() => handleCancel(r.id)}>
                            {hasPendingCancellationRequest(r) ? '申請を承認してキャンセル' : 'キャンセル'}
                          </Button>
                        )}
                        {hasPendingCancellationRequest(r) && (
                          <Button size="sm" variant="outline" onClick={() => handleRejectRequest(r.id)}>
                            申請を却下
                          </Button>
                        )}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
      </main>
    </div>
  )
}
