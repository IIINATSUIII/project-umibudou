'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { QRCodeSVG } from 'qrcode.react'
import { CheckCircle2, ClipboardList, Copy, Check, Mail, Plus, ArrowLeft } from 'lucide-react'

export type StaffCreatedReservation = {
  id: string
  diveDate: string
  timeSlotLabel: string
  courseName: string
  guestName: string
  guestCount: number
  guestEmail?: string
  questionnaireToken?: string
  questionnaireTokenExpiresAt?: string
  questionnaireEmail?: {
    sent: boolean
    reason?: 'not_configured' | 'send_failed'
  }
}

function isDiveDateExpired(diveDate: string, now = Date.now()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(diveDate)) return false
  const expiry = Date.parse(`${diveDate}T00:00:00+09:00`) + 86400000
  return Number.isFinite(expiry) && expiry <= now
}

function isTokenActive(
  token?: string,
  expiresAt?: string,
  diveDate?: string,
  now = Date.now()
): boolean {
  if (!token || !expiresAt) return false
  const expiry = Date.parse(expiresAt)
  if (!Number.isFinite(expiry) || expiry <= now) return false
  if (diveDate && isDiveDateExpired(diveDate, now)) return false
  return true
}

export default function StaffReservationComplete({
  reservation,
  onCreateAnother,
  origin: initialOrigin,
}: {
  reservation: StaffCreatedReservation
  onCreateAnother: () => void
  origin?: string
}) {
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [sendingEmail, setSendingEmail] = useState(false)
  const [emailSent, setEmailSent] = useState(reservation.questionnaireEmail?.sent === true)
  const [emailError, setEmailError] = useState(
    reservation.questionnaireEmail?.sent === false
      ? reservation.questionnaireEmail.reason === 'not_configured'
        ? 'メール送信設定（RESEND_API_KEY / EMAIL_FROM）が未設定のため自動送信されませんでした。'
        : '問診票URLメールの自動送信に失敗しました。下のボタンから再送信してください。'
      : '',
  )
  const [clientOrigin, setClientOrigin] = useState('')
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!initialOrigin && typeof window !== 'undefined') {
      setClientOrigin(window.location.origin)
    }
  }, [initialOrigin])

  const origin = initialOrigin || clientOrigin

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current)
      }
    }
  }, [])

  const diveDateExpired = isDiveDateExpired(reservation.diveDate)
  const hasValidToken = isTokenActive(
    reservation.questionnaireToken,
    reservation.questionnaireTokenExpiresAt,
    reservation.diveDate
  )
  const questionnairePath = hasValidToken
    ? `/questionnaire/${encodeURIComponent(reservation.questionnaireToken!)}`
    : ''
  const questionnaireUrl = origin && questionnairePath ? `${origin}${questionnairePath}` : ''
  const hasGuestEmail = Boolean(reservation.guestEmail?.trim())

  async function handleSendEmail() {
    if (!hasGuestEmail || sendingEmail) return
    setSendingEmail(true)
    setEmailSent(false)
    setEmailError('')
    try {
      const res = await fetch('/api/reservations/questionnaire-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: reservation.id }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setEmailError(
          typeof data.error === 'string'
            ? data.error
            : '問診票URLメールの送信に失敗しました',
        )
        return
      }
      setEmailSent(true)
    } catch {
      setEmailError('通信エラーにより問診票URLメールを送信できませんでした')
    } finally {
      setSendingEmail(false)
    }
  }

  async function handleCopy() {
    if (!questionnaireUrl) return
    setCopyError('')
    try {
      await navigator.clipboard.writeText(questionnaireUrl)
      setCopied(true)
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current)
      }
      copyTimerRef.current = setTimeout(() => {
        setCopied(false)
        copyTimerRef.current = null
      }, 2500)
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
            {questionnaireUrl && (
              <div className="inline-block rounded-lg bg-white p-3 border border-gray-200">
                <QRCodeSVG value={questionnaireUrl} size={168} includeMargin />
              </div>
            )}
            <p className="text-xs text-gray-500 leading-relaxed">
              このQRコード・URLから問診票を回答できます。問診票の提出後、顧客台帳へ反映（要確認の場合は本人確認待ちとして登録）されます。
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
                disabled={!questionnaireUrl}
                className="flex-1 inline-flex items-center justify-center gap-1.5 border border-gray-300 bg-white text-gray-700 py-2.5 px-4 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors disabled:opacity-50"
              >
                {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                <span>{copied ? 'URLをコピーしました' : '問診URLをコピー'}</span>
              </button>
            </div>
            <button
              type="button"
              onClick={handleSendEmail}
              disabled={!hasGuestEmail || sendingEmail}
              className="w-full inline-flex items-center justify-center gap-1.5 border border-ocean-300 bg-white text-ocean-700 py-2.5 px-4 rounded-lg text-sm font-medium hover:bg-ocean-50 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Mail className="h-4 w-4" />
              <span>
                {sendingEmail
                  ? '送信中...'
                  : emailSent
                    ? '登録メールアドレスへ問診URLを再送信'
                    : hasGuestEmail
                      ? '登録メールアドレスへ問診URLを送信'
                      : '登録メールアドレス未入力のため送信不可'}
              </span>
            </button>
            {emailSent && (
              <p role="status" className="text-xs text-emerald-700">
                登録されたメールアドレスへ問診票URLを送信しました。
              </p>
            )}
            {emailError && (
              <p role="alert" className="text-xs text-red-600">
                {emailError}
              </p>
            )}
            {copyError && (
              <p role="alert" className="text-xs text-red-600">
                {copyError}
              </p>
            )}
          </div>
        ) : (
          <div className="border-t border-gray-200 pt-3">
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              {diveDateExpired
                ? 'ダイブ日を過ぎているため、問診票URLは有効期限切れです。'
                : '問診票URLが未発行または利用できない状態です。必要に応じて予約一覧から発行してください。'}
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
