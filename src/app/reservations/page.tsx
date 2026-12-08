'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import AppShell from '@/components/AppShell'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import PermissionGuard from '@/components/PermissionGuard'
import { useAuth, usePermission } from '@/lib/authContext'
import { useReservationLists } from '@/lib/useReservationLists'
import { fetchCustomers, patchReservation, ApiRequestError } from '@/lib/api'
import { matchesCustomer } from '@/lib/customerSearch'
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
import QuestionnaireUrlButton from '@/components/QuestionnaireUrlButton'
import OtaCsvImport from '@/components/OtaCsvImport'
import { buildReservationProgress, isProgressComplete, isProgressOver } from '@/lib/reservationProgress'
import {
  DUPLICATE_KIND_LABELS,
  DUPLICATE_REASON_LABELS,
  findDuplicateReservationCandidates,
} from '@/lib/reservationDuplicates'
import type { Customer, Reservation, QuestionnaireData } from '@/types'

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

function todayInJapan(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
}

/** 「問診 N/人数」「受付 N/人数」のバッジ（Issue #96）。揃ったら緑、途中は黄色、人数より多いと赤（要確認） */
function ProgressBadge({ label, count, guestCount }: { label: string; count: number; guestCount: number }) {
  const over = isProgressOver(count, guestCount)
  const style = over
    ? 'bg-red-50 text-red-700 border-red-200'
    : isProgressComplete(count, guestCount)
      ? 'bg-green-50 text-green-700 border-green-200'
      : 'bg-amber-50 text-amber-800 border-amber-200'
  return (
    <span
      className={`text-xs px-2 py-0.5 rounded border ${style}`}
      title={over ? '人数より多くなっています。二重送信や人数の入力を確認してください' : undefined}
    >
      {label} {count}/{guestCount || '-'}{over && ' 要確認'}
    </span>
  )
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
  return (
    <PermissionGuard permission="reservations.read" title="予約管理の閲覧権限がありません">
      <ReservationsContent />
    </PermissionGuard>
  )
}

function ReservationsContent() {
  const user = useAuth()
  const canWriteReservations = usePermission('reservations.write')
  const canReadQuestionnaires = usePermission('questionnaires.read')
  const canReadCustomers = usePermission('customers.read')
  const canReadRoster = usePermission('roster.read')
  const router = useRouter()
  const [actionError,setActionError]=useState('')
  const [successMessage, setSuccessMessage] = useState('')
  const [pendingAction, setPendingAction] = useState<{ type: 'cancel' | 'reject'; reservation: Reservation } | null>(null)
  const [savingAction, setSavingAction] = useState(false)
  const actionTrigger = useRef<HTMLButtonElement>(null)
  const dateInput = useRef<HTMLInputElement>(null)
  // 空文字 = 全件表示。日付を選ぶとその日のみ表示
  const [dateFilter, setDateFilter] = useState('')
  const [category, setCategory] = useState<ReservationCategory>('all')
  const [customers, setCustomers] = useState<Customer[]>([])
  const [editingRepReservationId, setEditingRepReservationId] = useState<string | null>(null)
  const [repSearch, setRepSearch] = useState('')
  const [repSaving, setRepSaving] = useState(false)
  const [onlyDuplicates, setOnlyDuplicates] = useState(false)
  const [expandedDuplicateId, setExpandedDuplicateId] = useState<string | null>(null)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const initialCategory = params.get('category')
    if (initialCategory === 'cancelRequest' || initialCategory === 'progress') setCategory(initialCategory)
    if (params.get('saved') === '1') {
      setSuccessMessage('保存しました。')
      window.history.replaceState({}, '', '/reservations')
    }
  }, [])

  useEffect(() => {
    if (user === null) router.push('/login')
  }, [user, router])

  useEffect(() => {
    if (!user || !canReadCustomers) return
    fetchCustomers().then(setCustomers).catch(() => undefined)
  }, [user, canReadCustomers])

  const { reservations, setReservations, questionnaires, roster, loading, loadError, reloadReservationsFresh } =
    useReservationLists(Boolean(user), { withRoster: canReadRoster })
  const progress = buildReservationProgress(reservations, questionnaires, roster)
  const duplicateCandidates = findDuplicateReservationCandidates(reservations)
  // 名簿を読める人は名簿で数える。まだ読めていない（読込失敗）ときは、QRを読んだだけの人を数えないよう受付を出さない
  const showCheckedIn = !canReadRoster || roster !== null
  const today = todayInJapan()

  function questionnaireIdFor(reservationId: string): string | undefined {
    return questionnaires.find((q) => q.reservationId === reservationId)?.id
  }

  const filtered = reservations
    .filter((r) =>
      (!dateFilter || r.diveDate === dateFilter) &&
      reservationMatchesCategory(r, category) &&
      (!onlyDuplicates || duplicateCandidates.has(r.id)),
    )
    .sort((a, b) => a.diveDate.localeCompare(b.diveDate) ||
      TIME_SLOT_ORDER[a.timeSlot] - TIME_SLOT_ORDER[b.timeSlot] ||
      (a.time ?? '').localeCompare(b.time ?? ''))

  const cancelRequestCount = reservations.filter((r) => reservationMatchesCategory(r, 'cancelRequest')).length

  async function applyPendingAction() {
    if (!pendingAction || savingAction || !canWriteReservations) return
    const { type, reservation } = pendingAction
    setSavingAction(true)
    setActionError('')
    try {
      const patch = type === 'cancel'
        ? { status: cancelledReservationStatus(reservation) }
        : { cancellationRequestStatus: 'rejected' as const }
      await patchReservation(reservation.id, patch, reservation.updatedAt ?? '')
      await reloadReservationsFresh()
      toast.success(type === 'cancel' ? '予約をキャンセルしました' : 'キャンセル申請を却下しました')
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存できませんでした'
      setActionError(message)
      toast.error(message)
      if (err instanceof ApiRequestError && err.status === 409) await reloadReservationsFresh()
    } finally {
      setSavingAction(false)
      setPendingAction(null)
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
      toast.success('予約を確定しました')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '保存できませんでした')
      if (err instanceof ApiRequestError && err.status === 409) await reloadReservationsFresh()
    }
  }

  async function handleSaveRepresentative(reservation: Reservation, customerId: string) {
    setRepSaving(true)
    setActionError('')
    try {
      const updatedAt = await patchReservation(
        reservation.id,
        { customerId },
        reservation.updatedAt ?? ''
      )
      setReservations((prev) =>
        prev.map((r) =>
          r.id === reservation.id
            ? { ...r, customerId: customerId || undefined, customerIdManual: true, updatedAt }
            : r
        )
      )
      setEditingRepReservationId(null)
      setRepSearch('')
      setSuccessMessage(customerId ? `代表者の顧客を ${customerId} に指定しました。` : '代表者の顧客指定を解除しました。')
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '代表者顧客の保存に失敗しました')
      if (err instanceof ApiRequestError && err.status === 409) await reloadReservationsFresh()
    } finally {
      setRepSaving(false)
    }
  }

  async function reloadAfterImport() {
    try { await reloadReservationsFresh() } catch { /* 次回の自動更新で反映される */ }
  }

  if (loading) return (
    <AppShell title="予約管理">
      <div role="status" className="space-y-4">
        <span className="sr-only">読み込み中…</span>
        <Skeleton className="h-10" />
        <Skeleton className="h-56" />
      </div>
    </AppShell>
  )

  return (
    <AppShell title="予約管理">
      {actionError && (
        <Alert variant="destructive" role="alert"><AlertDescription>{actionError}</AlertDescription></Alert>
      )}
      {loadError && (
        <Alert variant="warning" role="status"><AlertDescription>{loadError}</AlertDescription></Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Input
          ref={dateInput}
          type="date"
          aria-label="ダイブ日で絞り込み"
          value={dateFilter}
          onChange={(e) => setDateFilter(e.target.value)}
          className="w-auto"
        />
        {dateFilter && (
          <Button type="button" variant="outline" onClick={() => setDateFilter('')}>
            すべての日付
          </Button>
        )}
        {canWriteReservations && (
          <>
            <Button asChild>
              <Link href="/reservations/new">
                <Plus className="size-4" aria-hidden="true" />
                予約追加
              </Link>
            </Button>
            <OtaCsvImport onImported={reloadAfterImport} />
          </>
        )}
      </div>

      <div role="group" aria-label="予約ステータスで絞り込み" className="flex flex-wrap gap-x-4 border-b border-slate-200">
        {([['all', 'すべて'], ['confirmed', '承認済み（確定）'],
          ['progress', '進行中（受付・確認中）'], ['before', 'キャンセル／却下（確定前）'],
          ['after', '承認後キャンセル'], ['cancelRequest', `キャンセル申請（対応待ち ${cancelRequestCount}件）`]] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={category === value}
            onClick={() => setCategory(value)}
            className={`border-b-2 px-1 py-2.5 text-sm focus-visible:outline-ocean-600 ${category === value
              ? 'border-ocean-600 font-semibold text-ocean-700'
              : 'border-transparent text-slate-600 hover:text-slate-900'}`}
          >
            {label}
          </button>
        ))}
        {duplicateCandidates.size > 0 && (
          <button
            type="button"
            aria-pressed={onlyDuplicates}
            onClick={() => setOnlyDuplicates((prev) => !prev)}
            className={`border-b-2 px-1 py-2.5 text-sm focus-visible:outline-ocean-600 ${onlyDuplicates
              ? 'border-amber-600 font-semibold text-amber-800'
              : 'border-transparent text-amber-700 hover:text-amber-900'}`}
          >
            重複候補あり（{duplicateCandidates.size}件）
          </button>
        )}
      </div>

      {successMessage && (
        <div role="status" className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">
          {successMessage}
        </div>
      )}

      <Card className="overflow-hidden rounded-xl shadow-none">
        {filtered.length === 0 ? (
          <p className="text-center text-gray-400 py-12 text-sm">
            絞り込み条件に一致する予約はありません
          </p>
        ) : (
          <div className="divide-y divide-gray-100">
            {filtered.map((r) => {
              const questionnaireId = questionnaireIdFor(r.id)
              const duplicates = duplicateCandidates.get(r.id) ?? []
              const hasCrossChannelDuplicate = duplicates.some((d) => d.crossChannel)
              return (
                <div key={r.id} className="px-4 py-4">
                  <div className="grid min-w-0 grid-cols-[3.5rem_minmax(0,1fr)] items-start gap-3 md:grid-cols-[5rem_minmax(0,1fr)_auto]">
                    <div className="pt-0.5 w-14 shrink-0">
                      {!dateFilter && (
                        <div className="text-xs text-gray-500">
                          {r.diveDate.slice(5).replace('-', '/')}
                        </div>
                      )}
                      <div className="text-sm font-mono font-bold text-ocean-600">{displayTime(r)}</div>
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 mb-1">
                        <span className="font-semibold text-gray-800">{r.guestName}</span>
                        <span className="text-sm text-gray-500">{r.guestCount}名</span>
                        <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded">{CHANNEL_LABELS[r.channel]}</span>
                        <span className={`text-xs px-2 py-0.5 rounded ${reservationStatusStyle(r.status)}`}>{statusLabel(r.status)}</span>
                        {duplicates.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setExpandedDuplicateId((prev) => (prev === r.id ? null : r.id))}
                            className="text-xs px-2 py-0.5 rounded border bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100"
                          >
                            重複候補 {duplicates.length}件{hasCrossChannelDuplicate ? '（別経路）' : ''}
                          </button>
                        )}
                        {canReadQuestionnaires && !isCancelledReservationStatus(r.status) && (() => {
                          const p = progress.get(r.id)
                          if (!p) return null
                          return (
                            <>
                              <ProgressBadge label="問診" count={p.questionnaires} guestCount={p.guestCount} />
                              {/* 受付は当日に行うので、当日と過去の予約にだけ出す */}
                              {r.diveDate <= today && showCheckedIn && (
                                <ProgressBadge label="受付" count={p.checkedIn} guestCount={p.guestCount} />
                              )}
                            </>
                          )
                        })()}
                      </div>
                      <div className="text-sm text-gray-600">{r.courseName}</div>
                      <div className="text-xs text-gray-400 mt-0.5">📞 {r.guestPhone}</div>
                      {canReadCustomers && (() => {
                        const rep = r.customerId ? customers.find((c) => c.id === r.customerId) : undefined
                        return (
                          <div className="text-xs text-gray-600 mt-1 flex flex-wrap items-center gap-1.5">
                            <span className="text-gray-400">代表者顧客:</span>
                            {r.customerId ? (
                              <Link href={`/customers/${r.customerId}`} className="text-ocean-700 hover:underline font-medium">
                                {r.customerId}{rep ? `（${rep.lastName} ${rep.firstName}）` : ''}
                              </Link>
                            ) : (
                              <span className="text-gray-400">未指定</span>
                            )}
                            {r.customerIdManual && (
                              <span className="text-[11px] bg-ocean-50 text-ocean-700 border border-ocean-200 px-1.5 py-0.5 rounded">手動</span>
                            )}
                            {canWriteReservations && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (editingRepReservationId === r.id) {
                                    setEditingRepReservationId(null)
                                    setRepSearch('')
                                  } else {
                                    setEditingRepReservationId(r.id)
                                    setRepSearch(r.guestName)
                                  }
                                }}
                                className="text-ocean-600 hover:text-ocean-800 underline ml-1"
                              >
                                {editingRepReservationId === r.id ? '閉じる' : r.customerId ? '変更・解除' : '指定する'}
                              </button>
                            )}
                          </div>
                        )
                      })()}
                      {editingRepReservationId === r.id && canWriteReservations && canReadCustomers && (
                        <div className="mt-2 p-3 bg-gray-50 border border-gray-200 rounded-lg space-y-2">
                          <p className="text-xs font-medium text-gray-700">
                            代表者の顧客を顧客台帳から選択（手動指定は自動判定で上書きされません）
                          </p>
                          <div className="flex gap-2">
                            <input
                              type="text"
                              value={repSearch}
                              onChange={(e) => setRepSearch(e.target.value)}
                              placeholder="氏名・カナ・電話番号・メール・顧客IDで検索"
                              className="flex-1 border border-gray-300 rounded px-2.5 py-1.5 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-ocean-500"
                            />
                            {r.customerId && (
                              <button
                                type="button"
                                disabled={repSaving}
                                onClick={() => void handleSaveRepresentative(r, '')}
                                className="text-xs px-2.5 py-1.5 border border-red-200 text-red-600 rounded hover:bg-red-50 disabled:opacity-50 shrink-0"
                              >
                                指定を解除
                              </button>
                            )}
                          </div>
                          <div className="max-h-40 overflow-y-auto divide-y divide-gray-100 bg-white border border-gray-200 rounded">
                            {customers
                              .filter((c) => matchesCustomer(c, repSearch))
                              .slice(0, 20)
                              .map((c) => (
                                <button
                                  key={c.id}
                                  type="button"
                                  disabled={repSaving || r.customerId === c.id}
                                  onClick={() => void handleSaveRepresentative(r, c.id)}
                                  className="w-full text-left px-2.5 py-2 text-xs hover:bg-ocean-50 disabled:opacity-50 flex items-center justify-between gap-2"
                                >
                                  <span>
                                    <span className="font-mono text-gray-500 mr-1.5">{c.id}</span>
                                    <span className="font-medium text-gray-800">{c.lastName} {c.firstName}</span>
                                    <span className="text-gray-400 ml-1.5">{c.phone}</span>
                                  </span>
                                  <span className="text-ocean-600 shrink-0">
                                    {r.customerId === c.id ? '指定中' : '選択'}
                                  </span>
                                </button>
                              ))}
                            {customers.filter((c) => matchesCustomer(c, repSearch)).length === 0 && (
                              <p className="text-xs text-gray-400 px-2.5 py-3 text-center">
                                該当する顧客が見つかりません
                              </p>
                            )}
                          </div>
                        </div>
                      )}
                      {hasPendingCancellationRequest(r) && (
                        <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1 mt-1">
                          ⚠ お客様からキャンセル申請あり（{formatCancellationDate(r.cancellationRequestedAt)}）
                          {r.cancellationRequestNote && ` · 理由: ${r.cancellationRequestNote}`}
                          <div className="text-amber-800">確認後、「申請を承認してキャンセル」か「申請を却下」を選んでください。</div>
                        </div>
                      )}
                      {r.cancellationRequestStatus === 'rejected' && !isCancelledReservationStatus(r.status) && (
                        <div className="text-xs text-gray-500 mt-1">キャンセル申請を却下済み（{formatCancellationDate(r.cancellationRequestResolvedAt)}）</div>
                      )}
                      {isCancelledReservationStatus(r.status) && (
                        <div className="text-xs text-red-700 mt-1">
                          {cancellationPhaseFor(r)
                            ? cancellationLabel(cancellationPhaseFor(r) as 'before' | 'after')
                            : 'キャンセル履歴未登録'}
                          {' · '}{formatCancellationDate(r.cancelledAt)}
                          {r.cancellationReason && ` · 理由: ${r.cancellationReason}`}
                        </div>
                      )}
                      {r.staffNote && <div className="text-xs text-gray-500 mt-1 bg-gray-50 rounded px-2 py-1">💬 {r.staffNote}</div>}
                      {expandedDuplicateId === r.id && duplicates.length > 0 && (
                        <div className="mt-2 p-3 bg-amber-50/70 border border-amber-200 rounded-lg space-y-2">
                          <p className="text-xs font-medium text-amber-900">
                            重複の可能性がある同日予約（自動取消は行いません。原本と照合して対応を確定してください）
                          </p>
                          <ul className="space-y-1.5">
                            {duplicates.map((cand) => (
                              <li key={cand.reservationId} className="text-xs bg-white border border-amber-200 rounded px-2.5 py-2 text-gray-700">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono text-gray-500">{cand.reservationId}</span>
                                  <span className="font-medium text-gray-800">{cand.guestName}</span>
                                  <span>{cand.guestCount}名</span>
                                  <span className="bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded">{CHANNEL_LABELS[cand.channel]}</span>
                                  <span className="bg-amber-100 text-amber-900 px-1.5 py-0.5 rounded">
                                    {DUPLICATE_KIND_LABELS[cand.matchKind]}
                                  </span>
                                </div>
                                <div className="text-[11px] text-gray-500 mt-0.5">
                                  {cand.courseName} / {cand.time || TIME_SLOT_LABELS[cand.timeSlot]} / 一致: {cand.reasons.map((reason) => DUPLICATE_REASON_LABELS[reason]).join('・')}
                                </div>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                    <div className="col-start-2 flex flex-wrap gap-1.5 md:col-start-auto md:flex-col">
                      {questionnaireId && canReadQuestionnaires && (
                        <Link href={`/questionnaires/${encodeURIComponent(questionnaireId)}`}
                          className="text-xs bg-teal-50 text-teal-700 border border-teal-200 px-2 py-1 rounded text-center hover:bg-teal-100">
                          📋 問診確認
                        </Link>
                      )}
                      {canWriteReservations && (
                        <QuestionnaireUrlButton reservationId={r.id} onError={setActionError} />
                      )}
                      {canWriteReservations && isPendingReservationStatus(r.status) && (
                        <button onClick={() => handleConfirm(r.id)}
                          className="text-xs bg-green-600 text-white px-2 py-1 rounded hover:bg-green-700">
                          ✓ 確定する
                        </button>
                      )}
                      {canWriteReservations && isCancellableReservationStatus(r.status) && (
                        <Button
                          type="button"
                          variant="destructiveOutline"
                          size="xs"
                          onClick={(event) => {
                            actionTrigger.current = event.currentTarget
                            setPendingAction({ type: 'cancel', reservation: r })
                          }}
                        >
                          {hasPendingCancellationRequest(r) ? '申請を承認してキャンセル' : 'キャンセル'}
                        </Button>
                      )}
                      {canWriteReservations && hasPendingCancellationRequest(r) && (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={(event) => {
                            actionTrigger.current = event.currentTarget
                            setPendingAction({ type: 'reject', reservation: r })
                          }}
                        >
                          申請を却下
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Card>
      {canWriteReservations && (
        <AlertDialog
          open={pendingAction !== null}
          onOpenChange={(open) => {
            if (!open && !savingAction) setPendingAction(null)
          }}
        >
          <AlertDialogContent onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (actionTrigger.current?.isConnected) actionTrigger.current.focus()
            else dateInput.current?.focus()
          }}>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {pendingAction?.type === 'reject' ? 'キャンセル申請を却下しますか？' : '予約をキャンセルしますか？'}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {pendingAction?.reservation.guestName}様（{pendingAction?.reservation.diveDate}）。
                {pendingAction?.type === 'reject'
                  ? '予約はそのまま残ります。お客様へは電話などで事情をお伝えください。'
                  : pendingAction && hasPendingCancellationRequest(pendingAction.reservation)
                    ? 'お客様の申請を承認します。お客様へのキャンセル成立の連絡もお願いします。'
                    : 'この予約をキャンセル状態に変更します。'}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={savingAction}>戻る</AlertDialogCancel>
              <AlertDialogAction
                disabled={savingAction}
                onClick={(event) => {
                  event.preventDefault()
                  void applyPendingAction()
                }}
              >
                {savingAction ? '処理中…' : pendingAction?.type === 'reject' ? '申請を却下' : 'キャンセルを実行'}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </AppShell>
  )
}
