'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import WeatherWidget from '@/components/WeatherWidget'
import Navigation from '@/components/Navigation'
import PermissionGuard from '@/components/PermissionGuard'
import { useAuth, usePermission } from '@/lib/authContext'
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
import QuestionnaireUrlButton from '@/components/QuestionnaireUrlButton'
import OtaCsvImport from '@/components/OtaCsvImport'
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
  const router = useRouter()
  const [actionError,setActionError]=useState('')
  const [successMessage, setSuccessMessage] = useState('')
  // 空文字 = 全件表示。日付を選ぶとその日のみ表示
  const [dateFilter, setDateFilter] = useState('')
  const [category, setCategory] = useState<ReservationCategory>('all')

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
                        </div>
                        <div className="text-sm text-gray-600">{r.courseName}</div>
                        <div className="text-xs text-gray-400 mt-0.5">📞 {r.guestPhone}</div>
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
                      </div>
                      <div className="flex flex-col gap-1.5 shrink-0">
                        {questionnaireId && canReadQuestionnaires && (
                          <Link href={`/questionnaire/scan?id=${questionnaireId}`}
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
