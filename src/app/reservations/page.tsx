'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import WeatherWidget from '@/components/WeatherWidget'
import Navigation from '@/components/Navigation'
import PermissionGuard from '@/components/PermissionGuard'
import { useAuth, usePermission } from '@/lib/authContext'
import { useReservationLists } from '@/lib/useReservationLists'
import { fetchCustomers, patchReservation, addReservationShopContactLog, ApiRequestError } from '@/lib/api'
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
  CONTACT_CHANNEL_LABELS,
  CONTACT_RESULT_LABELS,
  DECISION_LABELS,
  hasAlreadyContactedForDecision,
  latestShopContactLog,
  needsShopContactFollowUp,
  parseShopContactLogs,
  type ShopContactChannel,
  type ShopContactDecision,
  type ShopContactResult,
} from '@/lib/shopContactLogs'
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
  // 空文字 = 全件表示。日付を選ぶとその日のみ表示
  const [dateFilter, setDateFilter] = useState('')
  const [category, setCategory] = useState<ReservationCategory>('all')
  const [customers, setCustomers] = useState<Customer[]>([])
  const [editingRepReservationId, setEditingRepReservationId] = useState<string | null>(null)
  const [repSearch, setRepSearch] = useState('')
  const [repSaving, setRepSaving] = useState(false)
  const [contactLogReservationId, setContactLogReservationId] = useState<string | null>(null)
  const [contactDecision, setContactDecision] = useState<ShopContactDecision>('cancel')
  const [contactChannel, setContactChannel] = useState<ShopContactChannel>('phone')
  const [contactResult, setContactResult] = useState<ShopContactResult>('contacted')
  const [contactNextAction, setContactNextAction] = useState('')
  const [contactSaving, setContactSaving] = useState(false)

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

  useEffect(() => {
    if (!user || !canReadCustomers) return
    fetchCustomers().then(setCustomers).catch(() => undefined)
  }, [user, canReadCustomers])

  const { reservations, setReservations, questionnaires, roster, loading, loadError, reloadReservationsFresh } =
    useReservationLists(Boolean(user), { withRoster: canReadRoster })
  const progress = buildReservationProgress(reservations, questionnaires, roster)
  // 名簿を読める人は名簿で数える。まだ読めていない（読込失敗）ときは、QRを読んだだけの人を数えないよう受付を出さない
  const showCheckedIn = !canReadRoster || roster !== null
  const today = todayInJapan()

  function questionnaireIdFor(reservationId: string): string | undefined {
    return questionnaires.find((q) => q.reservationId === reservationId)?.id
  }

  const filtered = reservations
    .filter((r) => (!dateFilter || r.diveDate === dateFilter) && reservationMatchesCategory(r, category))
    .sort((a, b) => a.diveDate.localeCompare(b.diveDate) ||
      TIME_SLOT_ORDER[a.timeSlot] - TIME_SLOT_ORDER[b.timeSlot] ||
      (a.time ?? '').localeCompare(b.time ?? ''))

  const cancelRequestCount = reservations.filter((r) => reservationMatchesCategory(r, 'cancelRequest')).length

  async function handleSaveContactLog(reservation: Reservation) {
    setContactSaving(true)
    setActionError('')
    setSuccessMessage('')
    try {
      const { updatedAt, shopContactLogs } = await addReservationShopContactLog(
        reservation.id,
        reservation.updatedAt,
        {
          decision: contactDecision,
          channel: contactChannel,
          result: contactResult,
          nextAction: contactNextAction,
        },
      )
      setReservations((prev) =>
        prev.map((item) =>
          item.id === reservation.id
            ? { ...item, updatedAt, shopContactLogs }
            : item,
        ),
      )
      setContactNextAction('')
      setSuccessMessage('連絡結果を記録しました。')
    } catch (err) {
      setActionError(err instanceof ApiRequestError ? err.message : '連絡結果の記録に失敗しました。')
      if (err instanceof ApiRequestError && err.status === 409) {
        await reloadReservationsFresh()
      }
    } finally {
      setContactSaving(false)
    }
  }

  async function handleCancel(id: string) {
    const reservation = reservations.find((item) => item.id === id)
    if (!reservation || !isCancellableReservationStatus(reservation.status)) return
    const message = hasPendingCancellationRequest(reservation)
      ? 'お客様のキャンセル申請を承認し、この予約をキャンセルしますか？\nお客様へキャンセル成立のご連絡もお願いします。'
      : 'この予約をキャンセルしますか？'
    if (!confirm(message)) return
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
    if (!confirm('キャンセル申請を却下しますか？予約はそのまま残ります。\nお客様へは電話などで事情をお伝えください。')) return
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

  if (loading) return <div className="min-h-screen flex items-center justify-center text-gray-400 text-sm">読み込み中…</div>

  return (
    <div className="min-h-screen">
      <Navigation />
      <WeatherWidget />
      {actionError && <p role="alert" className="p-4 text-red-700">{actionError}</p>}
      {loadError && <p role="status" className="p-4 text-amber-700">{loadError}</p>}
      <main className="max-w-5xl mx-auto px-4 py-6 pb-20 md:pb-6 space-y-4">

        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-bold text-gray-800 flex-1">📅 予約管理</h1>
          <input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="border border-gray-300 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500"
          />
          {dateFilter && (
            <button onClick={() => setDateFilter('')}
              className="text-sm border border-gray-300 rounded-lg px-3 py-1.5 hover:bg-gray-50 transition-colors">
              すべて表示
            </button>
          )}
          {canWriteReservations && (
            <>
              <Link href="/reservations/new"
                className="bg-ocean-600 text-white text-sm px-4 py-1.5 rounded-lg hover:bg-ocean-700 transition-colors">
                ＋ 予約追加
              </Link>
              {/* 取込結果パネルは basis-full で操作行の下に折り返す */}
              <OtaCsvImport onImported={reloadAfterImport} />
            </>
          )}
        </div>

        <div role="group" aria-label="予約ステータスで絞り込み" className="flex flex-wrap gap-2">
          {([['all', 'すべて'], ['confirmed', '承認済み（確定）'],
            ['progress', '進行中（受付・確認中）'], ['before', 'キャンセル／却下（確定前）'],
            ['after', '承認後キャンセル'],
            ['cancelRequest', `キャンセル申請（対応待ち ${cancelRequestCount}件）`]] as const).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={category === value}
              onClick={() => setCategory(value)}
              className={`rounded-lg border px-3 py-1.5 text-sm ${category === value ? 'bg-ocean-600 text-white border-ocean-600' : 'bg-white text-gray-700 border-gray-300'}`}>
              {label}
            </button>
          ))}
        </div>

        {successMessage && (
          <div role="status" className="rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm text-green-700">
            {successMessage}
          </div>
        )}

        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          {filtered.length === 0 ? (
            <p className="text-center text-gray-400 py-12 text-sm">
              絞り込み条件に一致する予約はありません
            </p>
          ) : (
            <div className="divide-y divide-gray-100">
              {filtered.map((r) => {
                const questionnaireId = questionnaireIdFor(r.id)
                const contactLogs = parseShopContactLogs(r.shopContactLogs)
                const latestContact = latestShopContactLog(r)
                const followUpNeeded = needsShopContactFollowUp(r)
                return (
                  <div key={r.id} className="px-4 py-4">
                    <div className="flex items-start gap-3">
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
                          {latestContact && (
                            <span
                              className={`text-xs px-2 py-0.5 rounded border ${
                                followUpNeeded
                                  ? 'bg-amber-50 text-amber-900 border-amber-300'
                                  : 'bg-sky-50 text-sky-800 border-sky-200'
                              }`}
                            >
                              {DECISION_LABELS[latestContact.decision]}: {CONTACT_RESULT_LABELS[latestContact.result]}
                            </span>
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
                        {contactLogReservationId === r.id && (
                          <div className="mt-2 p-3 bg-gray-50 border border-gray-200 rounded-lg space-y-2">
                            <div className="flex items-center justify-between">
                              <p className="text-xs font-medium text-gray-800">
                                店舗都合の中止・変更 連絡記録（予約ステータスとは別に記録されます）
                              </p>
                              <button
                                type="button"
                                onClick={() => setContactLogReservationId(null)}
                                className="text-xs text-gray-500 hover:text-gray-700"
                              >
                                閉じる
                              </button>
                            </div>
                            {contactLogs.length > 0 ? (
                              <ul className="space-y-1">
                                {contactLogs.map((log) => (
                                  <li key={log.id} className="text-xs bg-white border border-gray-200 rounded px-2.5 py-1.5 text-gray-700">
                                    <span className="font-medium">{DECISION_LABELS[log.decision]}</span>
                                    {' / '}{CONTACT_CHANNEL_LABELS[log.channel]}
                                    {' / '}
                                    <span className={log.result === 'contacted' ? 'text-green-700 font-medium' : 'text-amber-800 font-medium'}>
                                      {CONTACT_RESULT_LABELS[log.result]}
                                    </span>
                                    <span className="text-gray-400 ml-1.5">
                                      ({formatCancellationDate(log.recordedAt)}・{log.staffName})
                                    </span>
                                    {log.nextAction && (
                                      <div className="text-[11px] text-gray-600 mt-0.5">次回対応: {log.nextAction}</div>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="text-xs text-gray-400">連絡記録はまだありません。</p>
                            )}
                            {canWriteReservations && (
                              <div className="pt-2 border-t border-gray-200 space-y-2">
                                {hasAlreadyContactedForDecision(contactLogs, contactDecision) && (
                                  <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                                    ⚠ この予約は「{DECISION_LABELS[contactDecision]}」について連絡済みです。二重連絡にならないか確認してください。
                                  </p>
                                )}
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                  <select
                                    aria-label="対応区分"
                                    value={contactDecision}
                                    onChange={(e) => setContactDecision(e.target.value as ShopContactDecision)}
                                    className="border border-gray-300 rounded px-2 py-1 text-xs bg-white"
                                  >
                                    <option value="cancel">店舗都合中止</option>
                                    <option value="reschedule">日時・コース変更</option>
                                    <option value="notice">事前案内・確認</option>
                                  </select>
                                  <select
                                    aria-label="連絡手段"
                                    value={contactChannel}
                                    onChange={(e) => setContactChannel(e.target.value as ShopContactChannel)}
                                    className="border border-gray-300 rounded px-2 py-1 text-xs bg-white"
                                  >
                                    <option value="phone">電話</option>
                                    <option value="email">メール</option>
                                    <option value="ota">予約サイト</option>
                                    <option value="sms_line">SMS / LINE</option>
                                    <option value="in_person">対面</option>
                                  </select>
                                  <select
                                    aria-label="連絡結果"
                                    value={contactResult}
                                    onChange={(e) => setContactResult(e.target.value as ShopContactResult)}
                                    className="border border-gray-300 rounded px-2 py-1 text-xs bg-white"
                                  >
                                    <option value="contacted">連絡済み</option>
                                    <option value="no_answer">不通（要再連絡）</option>
                                    <option value="send_failed">送信失敗（要再連絡）</option>
                                    <option value="pending">未連絡（要対応）</option>
                                  </select>
                                </div>
                                <div className="flex gap-2">
                                  <input
                                    type="text"
                                    value={contactNextAction}
                                    onChange={(e) => setContactNextAction(e.target.value)}
                                    maxLength={200}
                                    placeholder="次回対応・引継ぎメモ（任意・200文字以内）"
                                    className="flex-1 border border-gray-300 rounded px-2.5 py-1.5 text-xs bg-white"
                                  />
                                  <button
                                    type="button"
                                    disabled={contactSaving}
                                    onClick={() => void handleSaveContactLog(r)}
                                    className="text-xs px-3 py-1.5 rounded bg-ocean-600 text-white hover:bg-ocean-700 disabled:opacity-50 shrink-0"
                                  >
                                    記録する
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-col gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setContactLogReservationId((prev) => (prev === r.id ? null : r.id))}
                          className="text-xs px-2 py-1 rounded border border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100"
                        >
                          📞 連絡記録{contactLogs.length > 0 ? ` (${contactLogs.length})` : ''}
                        </button>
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
                          <button onClick={() => handleCancel(r.id)}
                            className="text-xs text-red-500 hover:text-red-700 px-2 py-1 border border-red-200 rounded hover:bg-red-50">
                            {hasPendingCancellationRequest(r) ? '申請を承認してキャンセル' : 'キャンセル'}
                          </button>
                        )}
                        {canWriteReservations && hasPendingCancellationRequest(r) && (
                          <button onClick={() => handleRejectRequest(r.id)}
                            className="text-xs text-gray-600 hover:text-gray-800 px-2 py-1 border border-gray-300 rounded hover:bg-gray-50">
                            申請を却下
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
