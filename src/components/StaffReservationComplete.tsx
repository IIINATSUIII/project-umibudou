'use client'

import { useState } from 'react'
import Link from 'next/link'
import { QRCodeSVG } from 'qrcode.react'
import { CheckCircle2, ClipboardList, Copy, Check, Plus, ArrowLeft } from 'lucide-react'

export type StaffCreatedReservation = {
  id: string
  diveDate: string
  timeSlotLabel: string
  courseName: string
  guestName: string
  guestCount: number
  questionnaireToken?: string
  questionnaireTokenExpiresAt?: string
}

function isTokenActive(token?: string, expiresAt?: string, now = Date.now()): boolean {
  if (!token || !expiresAt) return false
  const expiry = Date.parse(expiresAt)
  return Number.isFinite(expiry) && expiry > now
}

export default function StaffReservationComplete({
  reservation,
  onCreateAnother,
}: {
  reservation: StaffCreatedReservation
  onCreateAnother: () => void
}) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')

  const hasValidToken = isTokenActive(
    reservation.questionnaireToken,
    reservation.questionnaireTokenExpiresAt
  )
  const questionnairePath = hasValidToken
    ? `/questionnaire/${encodeURIComponent(reservation.questionnaireToken!)}`
    : ''
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  const questionnaireUrl = questionnairePath ? `${origin}${questionnairePath}` : ''

  async function handleCopy() {
    if (!questionnaireUrl) return
    setCopyError('')
    try {
      await navigator.clipboard.writeText(questionnaireUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      setCopyError('URLをコピーできませんでした。問診票リンクから直接開いてください。')
    }
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-5">
      <div className="text-center space-y-2">
        <div className="inline-flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
          <CheckCircle2 className="h-6 w-6" />
        </div>
        <h2 className="text-lg font-bold text-gray-800">予約を登録しました</h2>
        <p className="text-sm text-gray-500">
          {hasValidToken
            ? 'このまま問診票を回答するか、URL・QRコードをお客様に共有できます。'
            : '予約の登録が完了しました。'}
        </p>
      </div>

      <div className="rounded-xl border border-gray-200 bg-gray-50 p-5 space-y-4">
        <div className="text-center">
          <p className="text-xs text-gray-500">予約番号</p>
          <p className="font-mono text-sm font-bold text-gray-800 mt-0.5 break-all">{reservation.id}</p>
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm text-gray-700 border-t border-gray-200 pt-3">
          <dt className="text-gray-500">ダイブ日</dt>
          <dd className="font-medium">
            {reservation.diveDate}（{reservation.timeSlotLabel}）
          </dd>
          <dt className="text-gray-500">コース</dt>
          <dd className="font-medium">{reservation.courseName}</dd>
          <dt className="text-gray-500">代表者</dt>
          <dd className="font-medium">
            {reservation.guestName} 様（{reservation.guestCount}名）
          </dd>
        </dl>

        {hasValidToken ? (
          <div className="border-t border-gray-200 pt-4 space-y-3 text-center">
            <div className="inline-block rounded-lg bg-white p-3 border border-gray-200">
              <QRCodeSVG value={questionnaireUrl} size={168} includeMargin />
            </div>
            <p className="text-xs text-gray-500 leading-relaxed">
              このQRコード・URLから問診票を回答できます。問診票の提出により顧客台帳へ自動反映されます。
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <Link
                href={questionnairePath}
                className="flex-1 inline-flex items-center justify-center gap-1.5 bg-ocean-600 text-white py-2.5 px-4 rounded-lg text-sm font-medium hover:bg-ocean-700 transition-colors"
              >
                <ClipboardList className="h-4 w-4" />
                <span>問診票を回答する</span>
              </Link>
              <button
                type="button"
                onClick={handleCopy}
                className="flex-1 inline-flex items-center justify-center gap-1.5 border border-gray-300 bg-white text-gray-700 py-2.5 px-4 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors"
              >
                {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                <span>{copied ? 'URLをコピーしました' : '問診URLをコピー'}</span>
              </button>
            </div>
            {copyError && (
              <p role="alert" className="text-xs text-red-600">
                {copyError}
              </p>
            )}
          </div>
        ) : (
          <div className="border-t border-gray-200 pt-3">
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              問診票URLは有効期限切れまたは未発行のため、この画面からは開けません。必要に応じて予約一覧から再発行してください。
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
        <Link
          href="/reservations"
          className="flex-1 inline-flex items-center justify-center gap-1.5 border border-gray-300 text-gray-700 py-2.5 px-4 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>予約一覧へ戻る</span>
        </Link>
        <button
          type="button"
          onClick={onCreateAnother}
          className="flex-1 inline-flex items-center justify-center gap-1.5 border border-ocean-200 bg-ocean-50 text-ocean-700 py-2.5 px-4 rounded-lg text-sm font-medium hover:bg-ocean-100 transition-colors"
        >
          <Plus className="h-4 w-4" />
          <span>続けて予約を登録する</span>
        </button>
      </div>
    </div>
  )
}
