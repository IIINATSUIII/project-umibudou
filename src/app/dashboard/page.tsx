'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import Navigation from '@/components/Navigation'
import WindyWidget from '@/components/WindyWidget'
import WeatherWidget from '@/components/WeatherWidget'
import { useAuth } from '@/lib/authContext'
import { useReservationLists } from '@/lib/useReservationLists'
import { patchReservation, ApiRequestError } from '@/lib/api'
import { getStatusName } from '@/lib/masters'
import {
  confirmedReservationStatus,
  isPendingReservationStatus,
  reservationStatusLabel,
} from '@/lib/reservationStatus'
import { hasPendingCancellationRequest } from '@/lib/cancellationRequest'
import QuestionnaireUrlButton from '@/components/QuestionnaireUrlButton'
import { StatusBadge } from '@/components/StatusBadge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { PageLoading } from '@/components/ui/page-loading'
import { cn } from '@/lib/utils'
import {
  AlertCircle, AlertTriangle, BellRing, CalendarClock, CalendarDays, Check, ChevronRight,
  ClipboardCheck, Monitor, Plus, ScanLine, Smartphone, Users,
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

function questionnaireIdFor(reservation: Reservation, questionnaires: QuestionnaireData[]): string | undefined {
  const parsedIds = (() => {
    try {
      const value: unknown = JSON.parse(reservation.questionnaireIds ?? '[]')
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return []
    }
  })()
  return questionnaires.find((q) => q.reservationId === reservation.id)?.id ??
    reservation.questionnaireId ?? parsedIds[0]
}

function statusLabel(status: string): string {
  return status.startsWith('STS-') ? getStatusName(status) : reservationStatusLabel(status)
}

export default function DashboardPage() {
  const user = useAuth()
  const router = useRouter()
  const [actionError,setActionError]=useState('')

  const today    = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
  const tomorrowDate = new Date()
  tomorrowDate.setDate(tomorrowDate.getDate() + 1)
  const tomorrow = tomorrowDate.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })

  useEffect(() => {
    if (user === null) router.push('/login')
  }, [user, router])

  const { reservations, setReservations, questionnaires, loading, loadError, reloadReservationsFresh } =
    useReservationLists(Boolean(user))

  async function handleConfirm(id: string) {
    const reservation = reservations.find((item) => item.id === id)
    if (!reservation) return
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

  const byTimeSlot = (a: Reservation, b: Reservation) =>
    TIME_SLOT_ORDER[a.timeSlot] - TIME_SLOT_ORDER[b.timeSlot] ||
    (a.time ?? '').localeCompare(b.time ?? '')
  const todayRes    = reservations.filter((r) => r.diveDate === today).sort(byTimeSlot)
  const tomorrowRes = reservations.filter((r) => r.diveDate === tomorrow).sort(byTimeSlot)
  // 未確定の申し込みは日付に関係なくすべて表示する（客側フォームからの申し込みを見逃さないため）
  const pendingRes = reservations
    .filter((r) => isPendingReservationStatus(r.status))
    .sort((a, b) => a.diveDate.localeCompare(b.diveDate) || byTimeSlot(a, b))
  // お客様からのキャンセル申請（Issue #97）。通知の正はこの一覧で、見落とさないよう最上部に出す。
  const cancelRequests = reservations
    .filter(hasPendingCancellationRequest)
    .sort((a, b) => a.diveDate.localeCompare(b.diveDate) || byTimeSlot(a, b))
  const totalGuests = todayRes.reduce((s, r) => s + r.guestCount, 0)
  const withQr = todayRes.filter((r) =>
    r.questionnaireCompleted || r.questionnaireId || r.questionnaireIds || questionnaireIdFor(r, questionnaires)
  ).length

  if (loading) return <PageLoading />

  const stats = [
    { label: '今日の予約', value: todayRes.length, unit: '件', icon: CalendarDays, tone: 'text-ocean-700 bg-ocean-50' },
    { label: '参加者合計', value: totalGuests, unit: '名', icon: Users, tone: 'text-teal-600 bg-teal-50' },
    { label: '問診票提出', value: withQr, unit: `/ ${todayRes.length}`, icon: ClipboardCheck, tone: 'text-violet-700 bg-violet-50' },
  ]

  return (
    <div className="min-h-screen">
      <Navigation />
      <main className="mx-auto max-w-5xl space-y-6 px-4 py-6 pb-24 md:pb-8">
        {actionError && (
          <Alert variant="destructive" role="alert"><AlertCircle aria-hidden /><AlertDescription>{actionError}</AlertDescription></Alert>
        )}
        {loadError && (
          <Alert variant="warning" role="status"><AlertTriangle aria-hidden /><AlertDescription>{loadError}</AlertDescription></Alert>
        )}

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm text-muted-foreground">{formatToday(today)}</p>
            <h1 className="text-2xl font-bold tracking-tight">ダッシュボード</h1>
          </div>
          <Button asChild>
            <Link href="/reservations/new"><Plus aria-hidden />予約を追加</Link>
          </Button>
        </div>

        {cancelRequests.length > 0 && (
          <Card aria-label="キャンセル申請" role="region" className="overflow-hidden border-rose-200">
            <ListHeader
              tone="bg-rose-50 text-rose-900"
              icon={<AlertTriangle className="size-4 text-rose-600" aria-hidden />}
              title={`お客様からのキャンセル申請（${cancelRequests.length}件）`}
              action={<Link href="/reservations?category=cancelRequest" className="inline-flex items-center gap-0.5 text-xs font-medium text-rose-800 hover:underline">予約管理で対応する<ChevronRight className="size-3.5" aria-hidden /></Link>}
            />
            <ul className="divide-y">
              {cancelRequests.map((r) => (
                <li key={r.id} className="flex items-center gap-3 px-4 py-3">
                  <DateTime reservation={r} className="text-rose-900" />
                  <div className="min-w-0 flex-1">
                    <GuestLine reservation={r} />
                    <div className="truncate text-xs text-muted-foreground">
                      {r.courseName}{r.cancellationRequestNote ? ` ／ 理由: ${r.cancellationRequestNote}` : ''}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}

        {pendingRes.length > 0 && (
          <Card aria-label="未確定の申し込み" role="region" className="overflow-hidden border-amber-200">
            <ListHeader
              tone="bg-amber-50 text-amber-900"
              icon={<BellRing className="size-4 text-amber-600" aria-hidden />}
              title={`未確定の申し込み（${pendingRes.length}件）`}
              action={<Link href="/reservations" className="inline-flex items-center gap-0.5 text-xs font-medium text-amber-800 hover:underline">予約管理で見る<ChevronRight className="size-3.5" aria-hidden /></Link>}
            />
            <ul className="divide-y">
              {pendingRes.map((r) => (
                <li key={r.id} className="flex items-center gap-3 px-4 py-3">
                  <DateTime reservation={r} className="text-amber-900" />
                  <div className="min-w-0 flex-1">
                    <GuestLine reservation={r} />
                    <div className="text-xs text-muted-foreground">{r.courseName} ／ {CHANNEL_LABELS[r.channel]}経由</div>
                  </div>
                  <Button size="sm" variant="success" onClick={() => handleConfirm(r.id)} className="shrink-0">
                    <Check aria-hidden />確定する
                  </Button>
                </li>
              ))}
            </ul>
          </Card>
        )}

        <div className="grid grid-cols-3 gap-3 sm:gap-4">
          {stats.map((c) => (
            <Card key={c.label} className="p-3 sm:p-4">
              <div className="flex items-center gap-2 text-xs text-muted-foreground sm:text-sm">
                <span className={cn('hidden size-7 items-center justify-center rounded-md sm:flex', c.tone)}>
                  <c.icon className="size-4" aria-hidden />
                </span>
                {c.label}
              </div>
              <div className="mt-2 flex items-baseline gap-1">
                <span className="text-2xl font-bold tabular-nums sm:text-3xl">{c.value}</span>
                <span className="text-sm text-muted-foreground">{c.unit}</span>
              </div>
            </Card>
          ))}
        </div>

        <Card aria-label="チェックイン受付" role="region">
          <CardHeader className="pb-3 sm:pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><ScanLine className="size-4 text-primary" aria-hidden />チェックイン受付</CardTitle>
            <CardDescription>店舗スマホでお客さんのQRを読み取り、PCで問診を確認して受付します。</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Button asChild size="lg"><Link href="/questionnaire/scan"><Monitor aria-hidden />PCで受付を開く</Link></Button>
            <Button asChild size="lg" variant="outline"><Link href="/checkin/mobile"><Smartphone aria-hidden />このスマホでQRを読み取る</Link></Button>
          </CardContent>
        </Card>

        <Card className="overflow-hidden">
          <ListHeader icon={<CalendarDays className="size-4 text-primary" aria-hidden />} title="今日の予約" />
          {todayRes.length === 0 ? (
            <EmptyState>今日の予約はありません</EmptyState>
          ) : (
            <ul className="divide-y">
              {todayRes.map((r) => {
                const questionnaireId = questionnaireIdFor(r, questionnaires)
                return (
                  <li key={r.id} className="flex flex-col gap-2 px-4 py-3 lg:flex-row lg:items-center lg:gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div className="w-12 shrink-0 font-mono text-sm font-semibold tabular-nums text-primary">{displayTime(r)}</div>
                      <div className="min-w-0 flex-1">
                        <GuestLine reservation={r} />
                        <div className="text-xs text-muted-foreground">{r.courseName}</div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Badge variant="secondary">{CHANNEL_LABELS[r.channel]}</Badge>
                        <StatusBadge status={r.status}>{statusLabel(r.status)}</StatusBadge>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 pl-[3.75rem] lg:pl-0">
                      {questionnaireId && (
                        <Button asChild size="sm" variant="outline" className="h-7 border-teal-200 bg-teal-50 px-2 text-teal-700 hover:bg-teal-100 hover:text-teal-800 [&_svg]:size-3.5">
                          <Link href={`/questionnaire/scan?id=${questionnaireId}`}><ClipboardCheck aria-hidden />問診確認</Link>
                        </Button>
                      )}
                      <QuestionnaireUrlButton reservationId={r.id} onError={setActionError} />
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>

        {tomorrowRes.length > 0 && (
          <Card className="overflow-hidden">
            <ListHeader icon={<CalendarClock className="size-4 text-muted-foreground" aria-hidden />} title="明日の予約" />
            <ul className="divide-y">
              {tomorrowRes.map((r) => (
                <li key={r.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="w-12 shrink-0 font-mono text-sm font-semibold tabular-nums text-muted-foreground">{displayTime(r)}</div>
                  <div className="min-w-0 flex-1">
                    <GuestLine reservation={r} />
                    <div className="text-xs text-muted-foreground">{r.courseName}</div>
                  </div>
                  <StatusBadge status={r.status}>{statusLabel(r.status)}</StatusBadge>
                </li>
              ))}
            </ul>
          </Card>
        )}

        <section aria-label="海況" className="space-y-4">
          <WeatherWidget />
          <WindyWidget />
        </section>
      </main>
    </div>
  )
}

function formatToday(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Intl.DateTimeFormat('ja-JP', { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'UTC' })
    .format(new Date(Date.UTC(y, m - 1, d)))
}

function ListHeader({ icon, title, action, tone }: { icon: React.ReactNode; title: string; action?: React.ReactNode; tone?: string }) {
  return (
    <div className={cn('flex items-center justify-between gap-3 border-b px-4 py-3', tone)}>
      <h2 className="flex items-center gap-2 text-sm font-semibold">{icon}{title}</h2>
      {action}
    </div>
  )
}

function DateTime({ reservation, className }: { reservation: Reservation; className?: string }) {
  return (
    <div className={cn('shrink-0 font-mono text-sm font-semibold tabular-nums', className)}>
      {reservation.diveDate.slice(5).replace('-', '/')} {displayTime(reservation)}
    </div>
  )
}

function GuestLine({ reservation }: { reservation: Reservation }) {
  return (
    <div className="truncate text-sm font-medium">
      {reservation.guestName}
      <span className="ml-1 font-normal text-muted-foreground">{reservation.guestCount}名</span>
    </div>
  )
}

function EmptyState({ children }: { children: React.ReactNode }) {
  return <p className="py-10 text-center text-sm text-muted-foreground">{children}</p>
}
