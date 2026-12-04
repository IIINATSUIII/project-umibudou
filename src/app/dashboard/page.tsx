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
  reservationStatusStyle,
} from '@/lib/reservationStatus'
import { hasPendingCancellationRequest } from '@/lib/cancellationRequest'
import QuestionnaireUrlButton from '@/components/QuestionnaireUrlButton'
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

  if (loading) return <LoadingScreen />

  return (
    <div className="min-h-screen">
      <Navigation />
      {actionError && <p role="alert" className="p-4 text-red-700">{actionError}</p>}
      {loadError && <p role="status" className="p-4 text-amber-700">{loadError}</p>}
      <main className="max-w-5xl mx-auto px-4 py-6 pb-20 md:pb-6 space-y-6">

        <section className="rounded-xl border border-ocean-200 bg-white p-4 space-y-3" aria-label="チェックイン受付">
          <h2 className="font-bold text-gray-800">チェックイン受付</h2>
          <p className="text-sm text-gray-600">店舗スマホでお客さんのQRを読み取り、PCで問診を確認して受付します。</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Link href="/questionnaire/scan" className="rounded-lg bg-ocean-600 px-4 py-3 text-center font-medium text-white">PCで受付を開く</Link>
            <Link href="/checkin/mobile" className="rounded-lg border border-ocean-600 px-4 py-3 text-center font-medium text-ocean-700">このスマホでQRを読み取る</Link>
          </div>
        </section>

        {cancelRequests.length > 0 && (
          <section aria-label="キャンセル申請" className="bg-rose-50 border border-rose-300 rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-rose-200">
              <h2 className="font-semibold text-rose-900">
                ⚠ お客様からのキャンセル申請（{cancelRequests.length}件）
              </h2>
              <Link href="/reservations?category=cancelRequest" className="text-xs text-rose-800 underline hover:text-rose-950">
                予約管理で対応する
              </Link>
            </div>
            <div className="divide-y divide-rose-100">
              {cancelRequests.map((r) => (
                <div key={r.id} className="px-4 py-3 flex items-center gap-3">
                  <div className="text-sm font-mono font-semibold text-rose-900 shrink-0">
                    {r.diveDate.slice(5).replace('-', '/')} {displayTime(r)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-gray-800 text-sm">{r.guestName}（{r.guestCount}名）</div>
                    <div className="text-xs text-gray-500 truncate">
                      {r.courseName}{r.cancellationRequestNote ? ` ／ 理由: ${r.cancellationRequestNote}` : ''}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {pendingRes.length > 0 && (
          <div className="bg-yellow-50 border border-yellow-300 rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-yellow-200">
              <h2 className="font-semibold text-yellow-800">
                🔔 未確定の申し込み（{pendingRes.length}件）
              </h2>
              <Link href="/reservations" className="text-xs text-yellow-700 underline hover:text-yellow-900">
                予約管理で見る
              </Link>
            </div>
            <div className="divide-y divide-yellow-100">
              {pendingRes.map((r) => (
                <div key={r.id} className="px-4 py-3 flex items-center gap-3">
                  <div className="text-sm font-mono font-semibold text-yellow-800 shrink-0">
                    {r.diveDate.slice(5).replace('-', '/')} {displayTime(r)}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="font-medium text-gray-800 text-sm">{r.guestName}（{r.guestCount}名）</div>
                    <div className="text-xs text-gray-500">{r.courseName} ／ {CHANNEL_LABELS[r.channel]}経由</div>
                  </div>
                  <button onClick={() => handleConfirm(r.id)}
                    className="text-xs bg-green-600 text-white px-3 py-1.5 rounded-lg hover:bg-green-700 shrink-0">
                    ✓ 確定する
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-3 gap-4">
          {[
            { label: '今日の予約', value: `${todayRes.length} 件`, color: 'text-ocean-600' },
            { label: '参加者合計', value: `${totalGuests} 名`, color: 'text-teal-600' },
            { label: '問診票提出', value: `${withQr} / ${todayRes.length}`, color: 'text-purple-600' },
          ].map((c) => (
            <div key={c.label} className="bg-white rounded-xl border border-gray-200 p-4 text-center">
              <div className={`text-2xl font-bold ${c.color}`}>{c.value}</div>
              <div className="text-xs text-gray-500 mt-1">{c.label}</div>
            </div>
          ))}
        </div>

        <WeatherWidget />
        <WindyWidget />

        <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
            <h2 className="font-semibold text-gray-800">📅 今日の予約</h2>
            <Link href="/reservations/new"
              className="text-xs bg-ocean-600 text-white px-3 py-1.5 rounded-lg hover:bg-ocean-700 transition-colors">
              ＋ 予約追加
            </Link>
          </div>
          {todayRes.length === 0 ? (
            <p className="text-center text-gray-400 py-8 text-sm">今日の予約はありません</p>
          ) : (
            <div className="divide-y divide-gray-50">
              {todayRes.map((r) => {
                const questionnaireId = questionnaireIdFor(r, questionnaires)
                return (
                  <div key={r.id} className="px-4 py-3 flex items-center gap-3">
                    <div className="text-sm font-mono font-semibold text-ocean-600 w-12">{displayTime(r)}</div>
                    <div className="flex-1 min-w-0">
                      <div className="font-medium text-gray-800 text-sm">{r.guestName}（{r.guestCount}名）</div>
                      <div className="text-xs text-gray-500">{r.courseName}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded">
                        {CHANNEL_LABELS[r.channel]}
                      </span>
                      <span className={`text-xs px-2 py-0.5 rounded ${reservationStatusStyle(r.status)}`}>
                        {statusLabel(r.status)}
                      </span>
                      {questionnaireId && (
                        <Link href={`/questionnaires/${encodeURIComponent(questionnaireId)}`}
                          className="text-xs bg-teal-50 text-teal-700 border border-teal-200 px-2 py-0.5 rounded hover:bg-teal-100">
                          📋 問診確認
                        </Link>
                      )}
                      <QuestionnaireUrlButton reservationId={r.id} onError={setActionError} />
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {tomorrowRes.length > 0 && (
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-4 py-3 border-b border-gray-100">
              <h2 className="font-semibold text-gray-800">📅 明日の予約</h2>
            </div>
            <div className="divide-y divide-gray-50">
              {tomorrowRes.map((r) => (
                <div key={r.id} className="px-4 py-3 flex items-center gap-3">
                  <div className="text-sm font-mono font-semibold text-gray-500 w-12">{displayTime(r)}</div>
                  <div className="flex-1">
                    <div className="font-medium text-gray-700 text-sm">{r.guestName}（{r.guestCount}名）</div>
                    <div className="text-xs text-gray-400">{r.courseName}</div>
                  </div>
                  <span className={`text-xs px-2 py-0.5 rounded ${reservationStatusStyle(r.status)}`}>
                    {statusLabel(r.status)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  )
}

function LoadingScreen() {
  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="text-gray-400 text-sm">読み込み中…</div>
    </div>
  )
}

