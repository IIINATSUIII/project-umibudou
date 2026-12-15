'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  BellRing,
  Calendar,
  CalendarCheck2,
  Check,
  ClipboardCheck,
  Monitor,
  Plus,
  QrCode,
  Smartphone,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import AppShell from '@/components/AppShell'
import WindyWidget from '@/components/WindyWidget'
import WeatherWidget from '@/components/WeatherWidget'
import QuestionnaireUrlButton from '@/components/QuestionnaireUrlButton'
import { useAuthUser, usePermission } from '@/lib/authContext'
import { visibleNavItems } from '@/lib/navigation'
import { useReservationLists } from '@/lib/useReservationLists'
import { patchReservation, ApiRequestError } from '@/lib/api'
import { getStatusName } from '@/lib/masters'
import {
  confirmedReservationStatus,
  isPendingReservationStatus,
  reservationStatusLabel,
  reservationStatusStyle,
} from '@/lib/reservationStatus'
import { hasPendingCancellationRequest } from '@/lib/cancellationRequest'
import type { Reservation, QuestionnaireData } from '@/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'

const CHANNEL_LABELS: Record<Reservation['channel'], string> = {
  hp: 'HP',
  email: 'メール',
  phone: '電話',
  ota: 'OTA',
  sns: 'SNS',
  google_form: 'Googleフォーム',
}
const TIME_SLOT_LABELS: Record<Reservation['timeSlot'], string> = {
  morning: '午前',
  afternoon: '午後',
  full: '1日',
  unspecified: '指定なし',
}
const TIME_SLOT_ORDER: Record<Reservation['timeSlot'], number> = {
  morning: 0,
  afternoon: 1,
  full: 2,
  unspecified: 3,
}

function displayTime(reservation: Reservation): string {
  return reservation.time || TIME_SLOT_LABELS[reservation.timeSlot] || reservation.timeSlot
}

function questionnaireIdFor(
  reservation: Reservation,
  questionnaires: QuestionnaireData[]
): string | undefined {
  const parsedIds = (() => {
    try {
      const value: unknown = JSON.parse(reservation.questionnaireIds ?? '[]')
      return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []
    } catch {
      return []
    }
  })()
  return (
    questionnaires.find((q) => q.reservationId === reservation.id)?.id ??
    reservation.questionnaireId ??
    parsedIds[0]
  )
}

function statusLabel(status: string): string {
  return status.startsWith('STS-') ? getStatusName(status) : reservationStatusLabel(status)
}

export default function DashboardPage() {
  const user = useAuthUser()
  const canReadReservations = usePermission('reservations.read')
  const canWriteReservations = usePermission('reservations.write')
  const canReadQuestionnaires = usePermission('questionnaires.read')
  const canUseCheckin = Boolean(user && visibleNavItems(user).some((item) => item.href === '/questionnaire/scan'))
  const router = useRouter()
  const [actionError, setActionError] = useState('')
  const [confirmingId, setConfirmingId] = useState<string | null>(null)

  const now = new Date()
  const today = now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
  const todayFormatted = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(now)
  const tomorrowDate = new Date(now)
  tomorrowDate.setDate(tomorrowDate.getDate() + 1)
  const tomorrow = tomorrowDate.toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })

  useEffect(() => {
    if (user === null) router.push('/login')
  }, [user, router])

  const {
    reservations,
    setReservations,
    questionnaires,
    loading,
    loadError,
    reloadReservationsFresh,
  } = useReservationLists(canReadReservations)

  async function handleConfirm(id: string) {
    const reservation = reservations.find((item) => item.id === id)
    if (!canWriteReservations || !reservation || !isPendingReservationStatus(reservation.status)) return
    setConfirmingId(id)
    try {
      const status = confirmedReservationStatus(reservation)
      const updatedAt = await patchReservation(id, { status }, reservation.updatedAt ?? '')
      setReservations((prev) => prev.map((r) => (r.id === id ? { ...r, status, updatedAt } : r)))
      setActionError('')
      toast.success(`${reservation.guestName}様の予約を確定しました`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存できませんでした'
      setActionError(msg)
      toast.error(msg)
      if (err instanceof ApiRequestError && err.status === 409) await reloadReservationsFresh()
    } finally {
      setConfirmingId(null)
    }
  }

  const byTimeSlot = (a: Reservation, b: Reservation) =>
    TIME_SLOT_ORDER[a.timeSlot] - TIME_SLOT_ORDER[b.timeSlot] ||
    (a.time ?? '').localeCompare(b.time ?? '')
  const todayRes = reservations.filter((r) => r.diveDate === today).sort(byTimeSlot)
  const tomorrowRes = reservations.filter((r) => r.diveDate === tomorrow).sort(byTimeSlot)
  const pendingRes = reservations
    .filter((r) => isPendingReservationStatus(r.status))
    .sort((a, b) => a.diveDate.localeCompare(b.diveDate) || byTimeSlot(a, b))
  const cancelRequests = reservations
    .filter(hasPendingCancellationRequest)
    .sort((a, b) => a.diveDate.localeCompare(b.diveDate) || byTimeSlot(a, b))
  const totalGuests = todayRes.reduce((s, r) => s + r.guestCount, 0)
  const withQr = todayRes.filter(
    (r) =>
      r.questionnaireCompleted ||
      questionnaireIdFor(r, questionnaires)
  ).length
  const qrRate = todayRes.length > 0 ? Math.round((withQr / todayRes.length) * 100) : 0
  const attentionCount = cancelRequests.length + pendingRes.length

  if (canReadReservations && loading) {
    return (
      <AppShell title="ホーム" subtitle={todayFormatted}>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24 rounded-xl" />
          ))}
        </div>
        <div className="grid gap-5 lg:grid-cols-12">
          <Skeleton className="h-80 rounded-xl lg:col-span-8" />
          <Skeleton className="h-80 rounded-xl lg:col-span-4" />
        </div>
      </AppShell>
    )
  }

  return (
    <AppShell
      title="ホーム"
      subtitle={todayFormatted}
      actions={canReadReservations ? (
        <Button asChild variant="outline" size="sm">
          <Link href="/reservations">
            <span>予約一覧</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </Button>
      ) : undefined}
    >
      {actionError && (
        <Alert variant="destructive" role="alert">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}
      {loadError && (
        <Alert variant="warning" role="status">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}

      {canReadReservations && (
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <Card className="rounded-xl shadow-none">
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">今日の予約</span>
                <CalendarCheck2 className="h-4 w-4 text-slate-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-1">
                <span className="text-2xl font-bold tracking-tight text-slate-900">
                  {todayRes.length}
                </span>
                <span className="text-xs text-slate-500">件</span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">明日 {tomorrowRes.length}件予定</p>
            </CardContent>
          </Card>

          <Card className="rounded-xl shadow-none">
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">本日の参加者</span>
                <Users className="h-4 w-4 text-slate-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-1">
                <span className="text-2xl font-bold tracking-tight text-slate-900">
                  {totalGuests}
                </span>
                <span className="text-xs text-slate-500">名</span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">今日の予約合計人数</p>
            </CardContent>
          </Card>

          <Card className="rounded-xl shadow-none">
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">問診票提出</span>
                <ClipboardCheck className="h-4 w-4 text-slate-400" />
              </div>
              <div className="mt-2 flex items-baseline gap-1">
                <span className="text-2xl font-bold tracking-tight text-slate-900">{withQr}</span>
                <span className="text-xs text-slate-400">/ {todayRes.length}件</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-ocean-600 transition-all"
                  style={{ width: `${qrRate}%` }}
                />
              </div>
            </CardContent>
          </Card>

          <Card
            className={`rounded-xl shadow-none ${
              attentionCount > 0 ? 'border-amber-200 bg-amber-50/30' : ''
            }`}
          >
            <CardContent className="p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">要対応</span>
                <BellRing
                  className={`h-4 w-4 ${attentionCount > 0 ? 'text-amber-600' : 'text-slate-400'}`}
                />
              </div>
              <div className="mt-2 flex items-baseline gap-1">
                <span
                  className={`text-2xl font-bold tracking-tight ${
                    attentionCount > 0 ? 'text-amber-700' : 'text-slate-900'
                  }`}
                >
                  {attentionCount}
                </span>
                <span className="text-xs text-slate-500">件</span>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">
                申請 {cancelRequests.length} ・ 未確定 {pendingRes.length}
              </p>
            </CardContent>
          </Card>
        </div>

      )}
      <div className="grid items-start gap-5 lg:grid-cols-12">
        {canReadReservations && (
          <div className={canUseCheckin ? 'space-y-5 lg:col-span-8' : 'space-y-5 lg:col-span-12'}>
            {/* キャンセル申請 */}
            {cancelRequests.length > 0 && (
              <Card
                aria-label="キャンセル申請"
                className="overflow-hidden rounded-xl border-rose-200 shadow-none"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-100 bg-rose-50/70 px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-rose-600" />
                    <h2 className="text-sm font-semibold text-rose-900">
                      お客様からのキャンセル申請
                    </h2>
                    <Badge variant="destructive">{cancelRequests.length}件</Badge>
                  </div>
                  <Button asChild variant="link" size="xs" className="h-auto p-0 text-rose-700">
                    <Link href="/reservations?category=cancelRequest">
                      予約管理で対応する
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  </Button>
                </div>
                <div className="divide-y divide-rose-100/70">
                  {cancelRequests.map((r) => (
                    <div key={r.id} className="flex items-center gap-3 px-4 py-3">
                      <span className="shrink-0 rounded-md bg-rose-50 px-2 py-0.5 font-mono text-xs font-semibold text-rose-800">
                        {r.diveDate.slice(5).replace('-', '/')} {displayTime(r)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-slate-900">
                          {r.guestName}
                          <span className="ml-1.5 text-xs font-normal text-slate-500">
                            {r.guestCount}名
                          </span>
                        </div>
                        <div className="truncate text-xs text-slate-500">
                          {r.courseName}
                          {r.cancellationRequestNote ? ` ／ 理由: ${r.cancellationRequestNote}` : ''}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            )}

            {/* 未確定の申し込み */}
            {pendingRes.length > 0 && (
              <Card className="overflow-hidden rounded-xl border-amber-200 shadow-none">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-100 bg-amber-50/70 px-4 py-2.5">
                  <div className="flex items-center gap-2">
                    <BellRing className="h-4 w-4 text-amber-600" />
                    <h2 className="text-sm font-semibold text-amber-900">未確定の申し込み</h2>
                    <Badge variant="warning">{pendingRes.length}件</Badge>
                  </div>
                  <Button asChild variant="link" size="xs" className="h-auto p-0 text-amber-800">
                    <Link href="/reservations?category=progress">
                      すべて見る
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  </Button>
                </div>
                <div className="divide-y divide-amber-100/70">
                  {pendingRes.map((r) => (
                    <div key={r.id} className="flex items-center gap-3 px-4 py-3">
                      <span className="shrink-0 rounded-md bg-amber-50 px-2 py-0.5 font-mono text-xs font-semibold text-amber-900">
                        {r.diveDate.slice(5).replace('-', '/')} {displayTime(r)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-slate-900">
                          {r.guestName}
                          <span className="ml-1.5 text-xs font-normal text-slate-500">
                            {r.guestCount}名
                          </span>
                        </div>
                        <div className="truncate text-xs text-slate-500">
                          {r.courseName} ・ {CHANNEL_LABELS[r.channel]}
                        </div>
                      </div>
                      {canWriteReservations && <Button
                        type="button"
                        variant="success"
                        size="xs"
                        disabled={confirmingId === r.id}
                        onClick={() => handleConfirm(r.id)}
                        className="shrink-0"
                      >
                        <Check className="h-3.5 w-3.5" />
                        <span>{confirmingId === r.id ? '処理中…' : '確定する'}</span>
                      </Button>}
                    </div>
                  ))}
                </div>
              </Card>
            )}

            {/* 今日の予約 */}
            <Card className="overflow-hidden rounded-xl shadow-none">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-ocean-600" />
                  <h2 className="text-sm font-semibold text-slate-900">今日の予約</h2>
                  <Badge variant="secondary">{todayRes.length}件</Badge>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button asChild size="xs" variant="outline">
                    <Link href={`/reservations?date=${today}`}>今日の予約一覧</Link>
                  </Button>
                  {canWriteReservations && <Button asChild size="xs" variant="outline">
                    <Link href="/reservations/new">
                      <Plus className="h-3.5 w-3.5" />
                      <span>予約追加</span>
                    </Link>
                  </Button>}
                </div>
              </div>
              {todayRes.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                  <Calendar className="h-6 w-6 text-slate-300" />
                  <p className="text-sm text-slate-500">今日の予約はありません</p>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {todayRes.map((r) => {
                    const questionnaireId = questionnaireIdFor(r, questionnaires)
                    return (
                      <div
                        key={r.id}
                        className="flex flex-col gap-2.5 px-4 py-3 transition-colors hover:bg-slate-50/80 sm:flex-row sm:items-center"
                      >
                        <div className="flex flex-1 items-center gap-3 min-w-0">
                          <span className="w-12 shrink-0 rounded-md bg-slate-100 px-1.5 py-1 text-center font-mono text-xs font-semibold text-slate-700">
                            {displayTime(r)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-sm font-semibold text-slate-900">
                                {r.guestName}
                              </span>
                              <span className="text-xs text-slate-500">{r.guestCount}名</span>
                              <Badge variant="outline" className="text-[10px] px-1.5">
                                {CHANNEL_LABELS[r.channel]}
                              </Badge>
                              <span
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${reservationStatusStyle(r.status)}`}
                              >
                                {statusLabel(r.status)}
                              </span>
                            </div>
                            <p className="mt-0.5 truncate text-xs text-slate-500">{r.courseName}</p>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 sm:shrink-0">
                          {canReadQuestionnaires && questionnaireId && (
                            <Button asChild variant="tealSoft" size="xs">
                              <Link href={`/questionnaires/${encodeURIComponent(questionnaireId)}`}>
                                <ClipboardCheck className="h-3.5 w-3.5" />
                                <span>問診確認</span>
                              </Link>
                            </Button>
                          )}
                          {canWriteReservations && (
                            <QuestionnaireUrlButton reservationId={r.id} onError={setActionError} />
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </Card>

            {/* 明日の予約 */}
            {tomorrowRes.length > 0 && (
              <Card className="overflow-hidden rounded-xl shadow-none">
                <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-slate-100 px-4 py-3">
                  <CardTitle className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                    <Calendar className="h-4 w-4 text-slate-400" />
                    明日の予約
                  </CardTitle>
                  <Badge variant="secondary">{tomorrowRes.length}件</Badge>
                </CardHeader>
                <div className="divide-y divide-slate-100">
                  {tomorrowRes.map((r) => (
                    <div
                      key={r.id}
                      className="flex items-center gap-3 px-4 py-2.5 transition-colors hover:bg-slate-50/70"
                    >
                      <span className="w-12 shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-center font-mono text-xs font-medium text-slate-600">
                        {displayTime(r)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <span className="text-sm font-medium text-slate-800">{r.guestName}</span>
                        <span className="ml-1.5 text-xs text-slate-500">{r.guestCount}名</span>
                        <span className="ml-2 hidden text-xs text-slate-400 sm:inline">
                          {r.courseName}
                        </span>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${reservationStatusStyle(r.status)}`}
                      >
                        {statusLabel(r.status)}
                      </span>
                    </div>
                  ))}
                </div>
              </Card>
            )}
          </div>

        )}
        {canUseCheckin && (
          <div className={canReadReservations ? 'space-y-5 lg:col-span-4' : 'space-y-5 lg:col-span-12'}>
            <Card className="rounded-xl shadow-none" aria-label="チェックイン受付">
              <CardHeader className="pb-3">
                <CardTitle className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <QrCode className="h-4 w-4 text-ocean-600" />
                  チェックイン受付
                </CardTitle>
                <p className="text-xs text-slate-500">
                  店舗スマホでお客さんのQRを読み取り、PCで問診を確認して受付します。
                </p>
              </CardHeader>
              <CardContent className="space-y-2">
                <Button asChild className="w-full justify-center" size="default">
                  <Link href="/questionnaire/scan">
                    <Monitor className="h-4 w-4" />
                    <span>PCで受付を開く</span>
                  </Link>
                </Button>
                <Button asChild variant="outline" className="w-full justify-center" size="default">
                  <Link href="/checkin/mobile">
                    <Smartphone className="h-4 w-4 text-ocean-600" />
                    <span>このスマホでQRを読み取る</span>
                  </Link>
                </Button>
              </CardContent>
            </Card>
          </div>
        )}
      </div>

      {/* 海況情報（全幅でゆとりをもって表示） */}
      <WeatherWidget />
      <WindyWidget />
    </AppShell>
  )
}
