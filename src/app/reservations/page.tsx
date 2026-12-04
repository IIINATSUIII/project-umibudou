'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardCheck,
  MessageSquare,
  Phone,
  Plus,
  Users,
  X,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import AppShell from '@/components/AppShell'
import QuestionnaireUrlButton from '@/components/QuestionnaireUrlButton'
import OtaCsvImport from '@/components/OtaCsvImport'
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
  reservationStatusStyle,
  type ReservationCategory,
} from '@/lib/reservationStatus'
import { hasPendingCancellationRequest } from '@/lib/cancellationRequest'
import type { Reservation } from '@/types'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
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
import { cn } from '@/lib/utils'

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
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

type ConfirmAction =
  | { type: 'cancel'; reservation: Reservation; isRequestApproval: boolean }
  | { type: 'reject'; reservation: Reservation }

export default function ReservationsPage() {
  const user = useAuth()
  const router = useRouter()
  const [actionError, setActionError] = useState('')
  const [successMessage, setSuccessMessage] = useState('')
  const [dateFilter, setDateFilter] = useState('')
  const [category, setCategory] = useState<ReservationCategory>('all')
  const [pendingAction, setPendingAction] = useState<ConfirmAction | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('category') === 'cancelRequest') setCategory('cancelRequest')
    if (params.get('saved') === '1') {
      setSuccessMessage('保存しました。')
      toast.success('予約を登録しました')
      window.history.replaceState({}, '', '/reservations')
    }
  }, [])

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
  } = useReservationLists(Boolean(user))

  function questionnaireIdFor(reservationId: string): string | undefined {
    return questionnaires.find((q) => q.reservationId === reservationId)?.id
  }

  const filtered = reservations
    .filter((r) => (!dateFilter || r.diveDate === dateFilter) && reservationMatchesCategory(r, category))
    .sort(
      (a, b) =>
        a.diveDate.localeCompare(b.diveDate) ||
        TIME_SLOT_ORDER[a.timeSlot] - TIME_SLOT_ORDER[b.timeSlot] ||
        (a.time ?? '').localeCompare(b.time ?? '')
    )

  const categoryCounts: Record<ReservationCategory, number> = {
    all: reservations.filter((r) => !dateFilter || r.diveDate === dateFilter).length,
    confirmed: reservations.filter(
      (r) => (!dateFilter || r.diveDate === dateFilter) && reservationMatchesCategory(r, 'confirmed')
    ).length,
    progress: reservations.filter(
      (r) => (!dateFilter || r.diveDate === dateFilter) && reservationMatchesCategory(r, 'progress')
    ).length,
    before: reservations.filter(
      (r) => (!dateFilter || r.diveDate === dateFilter) && reservationMatchesCategory(r, 'before')
    ).length,
    after: reservations.filter(
      (r) => (!dateFilter || r.diveDate === dateFilter) && reservationMatchesCategory(r, 'after')
    ).length,
    cancelRequest: reservations.filter((r) => reservationMatchesCategory(r, 'cancelRequest')).length,
  }

  async function executeCancel(reservation: Reservation, isRequestApproval: boolean) {
    if (!isCancellableReservationStatus(reservation.status)) return
    setBusyId(reservation.id)
    try {
      const status = cancelledReservationStatus(reservation)
      await patchReservation(reservation.id, { status }, reservation.updatedAt ?? '')
      await reloadReservationsFresh()
      setActionError('')
      toast.success(
        isRequestApproval
          ? `${reservation.guestName}様のキャンセル申請を承認しました`
          : `${reservation.guestName}様の予約をキャンセルしました`
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存できませんでした'
      setActionError(msg)
      toast.error(msg)
      if (err instanceof ApiRequestError && err.status === 409) await reloadReservationsFresh()
    } finally {
      setBusyId(null)
    }
  }

  async function executeRejectRequest(reservation: Reservation) {
    if (!hasPendingCancellationRequest(reservation)) return
    setBusyId(reservation.id)
    try {
      await patchReservation(
        reservation.id,
        { cancellationRequestStatus: 'rejected' },
        reservation.updatedAt ?? ''
      )
      await reloadReservationsFresh()
      setActionError('')
      toast.success(`${reservation.guestName}様のキャンセル申請を却下しました`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存できませんでした'
      setActionError(msg)
      toast.error(msg)
      if (err instanceof ApiRequestError && err.status === 409) await reloadReservationsFresh()
    } finally {
      setBusyId(null)
    }
  }

  async function handleConfirm(id: string) {
    const reservation = reservations.find((item) => item.id === id)
    if (!reservation || !isPendingReservationStatus(reservation.status)) return
    setBusyId(id)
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
      setBusyId(null)
    }
  }

  async function reloadAfterImport() {
    try {
      await reloadReservationsFresh()
    } catch {
      /* 次回の自動更新で反映される */
    }
  }

  if (loading) {
    return (
      <AppShell title="予約管理">
        <Skeleton className="h-10 w-full rounded-xl" />
        <Skeleton className="h-80 w-full rounded-xl" />
      </AppShell>
    )
  }

  const tabs: { value: ReservationCategory; label: string; count: number; alert?: boolean }[] = [
    { value: 'all', label: 'すべて', count: categoryCounts.all },
    { value: 'confirmed', label: '承認済み', count: categoryCounts.confirmed },
    { value: 'progress', label: '進行中', count: categoryCounts.progress },
    {
      value: 'cancelRequest',
      label: 'キャンセル申請',
      count: categoryCounts.cancelRequest,
      alert: categoryCounts.cancelRequest > 0,
    },
    { value: 'before', label: '確定前キャンセル', count: categoryCounts.before },
    { value: 'after', label: '承認後キャンセル', count: categoryCounts.after },
  ]

  return (
    <AppShell
      title="予約管理"
      subtitle={`${filtered.length}件表示`}
      actions={
        <Button asChild size="sm">
          <Link href="/reservations/new">
            <Plus className="h-4 w-4" />
            <span>予約追加</span>
          </Link>
        </Button>
      }
    >
      {/* 通知 */}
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
      {successMessage && (
        <Alert variant="success" role="status">
          <CheckCircle2 className="h-4 w-4" />
          <AlertDescription>{successMessage}</AlertDescription>
        </Alert>
      )}

      {/* ツールバー（タブ + 日付フィルタ + CSV取込） */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
              aria-label="ダイブ日で絞り込み"
              className="w-40"
            />
            {dateFilter && (
              <Button type="button" variant="outline" size="sm" onClick={() => setDateFilter('')}>
                <X className="h-3.5 w-3.5" />
                <span>すべて表示</span>
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <OtaCsvImport onImported={reloadAfterImport} />
          </div>
        </div>

        {/* Cal.com 風アンダーラインタブ */}
        <div
          role="group"
          aria-label="予約ステータスで絞り込み"
          className="flex gap-1 overflow-x-auto border-b border-slate-200 pb-px"
        >
          {tabs.map((tab) => {
            const active = category === tab.value
            return (
              <button
                key={tab.value}
                type="button"
                aria-pressed={active}
                onClick={() => setCategory(tab.value)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs sm:text-sm font-medium transition-colors',
                  active
                    ? tab.alert
                      ? 'border-rose-600 text-rose-700'
                      : 'border-ocean-600 text-ocean-700'
                    : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'
                )}
              >
                <span>{tab.label}</span>
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.5 text-[10px] font-semibold',
                    tab.alert
                      ? 'bg-rose-100 text-rose-700'
                      : active
                        ? 'bg-ocean-50 text-ocean-700'
                        : 'bg-slate-100 text-slate-500'
                  )}
                >
                  {tab.count}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* 予約一覧（PC: 業務テーブル / モバイル: カード） */}
      <Card className="overflow-hidden rounded-xl shadow-none">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-14 text-center">
            <Calendar className="h-6 w-6 text-slate-300" />
            <p className="text-sm font-medium text-slate-600">
              絞り込み条件に一致する予約はありません
            </p>
            {(dateFilter || category !== 'all') && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setDateFilter('')
                  setCategory('all')
                }}
              >
                条件をリセット
              </Button>
            )}
          </div>
        ) : (
          <>
            {/* デスクトップテーブル */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-500">
                    <th className="py-2.5 pl-4 pr-3 font-medium">日時</th>
                    <th className="px-3 py-2.5 font-medium">お客様</th>
                    <th className="px-3 py-2.5 font-medium">コース・経由</th>
                    <th className="px-3 py-2.5 font-medium">ステータス</th>
                    <th className="py-2.5 pl-3 pr-4 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((r) => {
                    const questionnaireId = questionnaireIdFor(r.id)
                    const pendingCancelReq = hasPendingCancellationRequest(r)
                    const isBusy = busyId === r.id
                    return (
                      <tr
                        key={r.id}
                        className={cn(
                          'align-top transition-colors hover:bg-slate-50/80',
                          pendingCancelReq && 'bg-amber-50/40'
                        )}
                      >
                        <td className="whitespace-nowrap py-3.5 pl-4 pr-3">
                          <div className="font-mono text-xs font-semibold text-slate-800">
                            {r.diveDate.slice(5).replace('-', '/')}
                          </div>
                          <div className="mt-0.5 font-mono text-xs text-ocean-700 font-medium">
                            {displayTime(r)}
                          </div>
                        </td>

                        <td className="px-3 py-3.5">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900">{r.guestName}</span>
                            <span className="inline-flex items-center gap-0.5 text-xs text-slate-500">
                              <Users className="h-3 w-3 text-slate-400" />
                              {r.guestCount}名
                            </span>
                          </div>
                          <div className="mt-0.5 flex items-center gap-1 font-mono text-xs text-slate-400">
                            <Phone className="h-3 w-3" />
                            <span>{r.guestPhone}</span>
                          </div>
                          {pendingCancelReq && (
                            <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                              <span className="font-semibold">キャンセル申請あり</span>（
                              {formatCancellationDate(r.cancellationRequestedAt)}）
                              {r.cancellationRequestNote && ` · ${r.cancellationRequestNote}`}
                            </div>
                          )}
                          {r.cancellationRequestStatus === 'rejected' &&
                            !isCancelledReservationStatus(r.status) && (
                              <p className="mt-1 text-xs text-slate-400">
                                申請却下済（{formatCancellationDate(r.cancellationRequestResolvedAt)}）
                              </p>
                            )}
                          {isCancelledReservationStatus(r.status) && (
                            <p className="mt-1 text-xs text-rose-700">
                              {cancellationPhaseFor(r)
                                ? cancellationLabel(cancellationPhaseFor(r) as 'before' | 'after')
                                : 'キャンセル履歴未登録'}
                              {' · '}
                              {formatCancellationDate(r.cancelledAt)}
                              {r.cancellationReason && ` · ${r.cancellationReason}`}
                            </p>
                          )}
                          {r.staffNote && (
                            <div className="mt-1.5 inline-flex items-start gap-1 rounded bg-slate-100 px-2 py-1 text-xs text-slate-600">
                              <MessageSquare className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                              <span>{r.staffNote}</span>
                            </div>
                          )}
                        </td>

                        <td className="px-3 py-3.5">
                          <div className="text-sm text-slate-800">{r.courseName}</div>
                          <Badge variant="outline" className="mt-1 text-[10px]">
                            {CHANNEL_LABELS[r.channel]}
                          </Badge>
                        </td>

                        <td className="whitespace-nowrap px-3 py-3.5">
                          <span
                            className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${reservationStatusStyle(r.status)}`}
                          >
                            {statusLabel(r.status)}
                          </span>
                        </td>

                        <td className="py-3.5 pl-3 pr-4">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {questionnaireId && (
                              <Button asChild variant="tealSoft" size="xs">
                                <Link href={`/questionnaire/scan?id=${questionnaireId}`}>
                                  <ClipboardCheck className="h-3.5 w-3.5" />
                                  <span>問診確認</span>
                                </Link>
                              </Button>
                            )}
                            <QuestionnaireUrlButton reservationId={r.id} onError={setActionError} />
                            {isPendingReservationStatus(r.status) && (
                              <Button
                                type="button"
                                variant="success"
                                size="xs"
                                disabled={isBusy}
                                onClick={() => handleConfirm(r.id)}
                              >
                                <Check className="h-3.5 w-3.5" />
                                <span>確定</span>
                              </Button>
                            )}
                            {isCancellableReservationStatus(r.status) && (
                              <Button
                                type="button"
                                variant="destructiveOutline"
                                size="xs"
                                disabled={isBusy}
                                onClick={() =>
                                  setPendingAction({
                                    type: 'cancel',
                                    reservation: r,
                                    isRequestApproval: pendingCancelReq,
                                  })
                                }
                              >
                                <XCircle className="h-3.5 w-3.5" />
                                <span>{pendingCancelReq ? '承認キャンセル' : 'キャンセル'}</span>
                              </Button>
                            )}
                            {pendingCancelReq && (
                              <Button
                                type="button"
                                variant="outline"
                                size="xs"
                                disabled={isBusy}
                                onClick={() =>
                                  setPendingAction({
                                    type: 'reject',
                                    reservation: r,
                                  })
                                }
                              >
                                却下
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* モバイルカード一覧 */}
            <div className="divide-y divide-slate-100 md:hidden">
              {filtered.map((r) => {
                const questionnaireId = questionnaireIdFor(r.id)
                const pendingCancelReq = hasPendingCancellationRequest(r)
                const isBusy = busyId === r.id
                return (
                  <div
                    key={r.id}
                    className={cn('space-y-2.5 p-4', pendingCancelReq && 'bg-amber-50/30')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700">
                          {r.diveDate.slice(5).replace('-', '/')} {displayTime(r)}
                        </span>
                        <Badge variant="outline" className="text-[10px]">
                          {CHANNEL_LABELS[r.channel]}
                        </Badge>
                      </div>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${reservationStatusStyle(r.status)}`}
                      >
                        {statusLabel(r.status)}
                      </span>
                    </div>

                    <div>
                      <div className="font-semibold text-slate-900">
                        {r.guestName}{' '}
                        <span className="text-xs font-normal text-slate-500">({r.guestCount}名)</span>
                      </div>
                      <div className="text-xs text-slate-600">{r.courseName}</div>
                      <div className="mt-0.5 font-mono text-xs text-slate-400">{r.guestPhone}</div>
                    </div>

                    {pendingCancelReq && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900">
                        キャンセル申請あり（{formatCancellationDate(r.cancellationRequestedAt)}）
                        {r.cancellationRequestNote && ` · ${r.cancellationRequestNote}`}
                      </div>
                    )}

                    {r.staffNote && (
                      <div className="rounded bg-slate-100 px-2.5 py-1.5 text-xs text-slate-600">
                        {r.staffNote}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {questionnaireId && (
                        <Button asChild variant="tealSoft" size="xs">
                          <Link href={`/questionnaire/scan?id=${questionnaireId}`}>
                            <ClipboardCheck className="h-3.5 w-3.5" />
                            <span>問診確認</span>
                          </Link>
                        </Button>
                      )}
                      <QuestionnaireUrlButton reservationId={r.id} onError={setActionError} />
                      {isPendingReservationStatus(r.status) && (
                        <Button
                          type="button"
                          variant="success"
                          size="xs"
                          disabled={isBusy}
                          onClick={() => handleConfirm(r.id)}
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>確定</span>
                        </Button>
                      )}
                      {isCancellableReservationStatus(r.status) && (
                        <Button
                          type="button"
                          variant="destructiveOutline"
                          size="xs"
                          disabled={isBusy}
                          onClick={() =>
                            setPendingAction({
                              type: 'cancel',
                              reservation: r,
                              isRequestApproval: pendingCancelReq,
                            })
                          }
                        >
                          <span>{pendingCancelReq ? '承認キャンセル' : 'キャンセル'}</span>
                        </Button>
                      )}
                      {pendingCancelReq && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={isBusy}
                          onClick={() => setPendingAction({ type: 'reject', reservation: r })}
                        >
                          却下
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}
      </Card>

      {/* キャンセル・申請却下 確認ダイアログ */}
      <AlertDialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pendingAction?.type === 'reject'
                ? 'キャンセル申請を却下しますか？'
                : pendingAction?.isRequestApproval
                  ? 'キャンセル申請を承認しますか？'
                  : 'この予約をキャンセルしますか？'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingAction?.type === 'reject'
                ? `${pendingAction.reservation.guestName}様のキャンセル申請を却下します。予約はそのまま残ります。\nお客様へは電話などで事情をお伝えください。`
                : pendingAction?.isRequestApproval
                  ? `${pendingAction.reservation.guestName}様のキャンセル申請を承認し、予約をキャンセルします。\nお客様へキャンセル成立のご連絡もお願いします。`
                  : `${pendingAction?.reservation.guestName ?? ''}様（${pendingAction?.reservation.diveDate ?? ''}）の予約をキャンセル状態に変更します。`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>戻る</AlertDialogCancel>
            <AlertDialogAction
              className={
                pendingAction?.type === 'reject'
                  ? 'bg-slate-800 text-white hover:bg-slate-900'
                  : 'bg-red-600 text-white hover:bg-red-700'
              }
              onClick={() => {
                if (!pendingAction) return
                const action = pendingAction
                setPendingAction(null)
                if (action.type === 'cancel') {
                  void executeCancel(action.reservation, action.isRequestApproval)
                } else {
                  void executeRejectRequest(action.reservation)
                }
              }}
            >
              {pendingAction?.type === 'reject'
                ? '申請を却下する'
                : pendingAction?.isRequestApproval
                  ? '承認してキャンセル'
                  : 'キャンセルを実行'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  )
}
