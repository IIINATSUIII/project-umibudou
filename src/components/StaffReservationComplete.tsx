'use client'

import { useState } from 'react'
import Link from 'next/link'
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  Mail,
  Plus,
} from 'lucide-react'
import { toast } from 'sonner'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertDescription } from '@/components/ui/alert'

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
}: {
  reservation: StaffCreatedReservation
  onCreateAnother: () => void
}) {
  const [sendingEmail, setSendingEmail] = useState(false)
  const [emailSent, setEmailSent] = useState(reservation.questionnaireEmail?.sent === true)
  const [emailError, setEmailError] = useState(
    reservation.questionnaireEmail?.sent === false
      ? reservation.questionnaireEmail.reason === 'not_configured'
        ? 'メール送信設定（EMAIL_WEBHOOK_URL または RESEND_API_KEY）が未設定のため自動送信されませんでした。'
        : '問診票メールの自動送信に失敗しました。下のボタンから再送信してください。'
      : ''
  )

  const diveDateExpired = isDiveDateExpired(reservation.diveDate)
  const hasValidToken = isTokenActive(
    reservation.questionnaireToken,
    reservation.questionnaireTokenExpiresAt,
    reservation.diveDate
  )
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
        const msg =
          typeof data.error === 'string' ? data.error : '問診票メールの送信に失敗しました'
        setEmailError(msg)
        toast.error(msg)
        return
      }
      setEmailSent(true)
      toast.success('登録されたメールアドレスへ問診票を送信しました')
    } catch {
      const msg = '通信エラーにより問診票メールを送信できませんでした'
      setEmailError(msg)
      toast.error(msg)
    } finally {
      setSendingEmail(false)
    }
  }

  return (
    <Card>
      <CardHeader className="items-center border-b border-border/70 pb-5 text-center">
        <div className="mb-1 inline-flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 ring-1 ring-emerald-200/70">
          <CheckCircle2 className="h-6 w-6" />
        </div>
        <CardTitle className="text-lg font-bold text-foreground">予約が完了しました</CardTitle>
        <CardDescription>
          {hasValidToken
            ? '登録されたメールアドレスへ問診票を送信できます。'
            : '予約内容をご確認ください。'}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-5 pt-5">
        <div className="space-y-4 rounded-lg border border-border bg-muted/50 p-4 sm:p-5">
          <div className="flex flex-col items-center gap-1 text-center">
            <span className="text-xs text-muted-foreground">予約番号</span>
            <Badge variant="outline" className="px-3 py-1 font-mono text-xs font-semibold">
              {reservation.id}
            </Badge>
          </div>

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 border-t border-border pt-3.5 text-sm">
            <dt className="text-xs font-medium text-muted-foreground">ダイブ日</dt>
            <dd className="font-medium text-foreground">
              {reservation.diveDate}（{reservation.timeSlotLabel}）
            </dd>
            <dt className="text-xs font-medium text-muted-foreground">コース</dt>
            <dd className="font-medium text-foreground">{reservation.courseName}</dd>
            <dt className="text-xs font-medium text-muted-foreground">代表者</dt>
            <dd className="font-medium text-foreground">
              {reservation.guestName} 様（{reservation.guestCount}名）
            </dd>
          </dl>

          {hasValidToken ? (
            <div className="space-y-3 border-t border-border pt-4">
              <Button
                type="button"
                size="lg"
                onClick={handleSendEmail}
                disabled={!hasGuestEmail || sendingEmail}
                className="w-full"
              >
                {sendingEmail ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Mail className="h-4 w-4" />
                )}
                <span>
                  {sendingEmail
                    ? '送信中...'
                    : emailSent
                      ? '問診票を再送信'
                      : hasGuestEmail
                        ? '問診票を送信'
                        : '登録メールアドレス未入力のため送信不可'}
                </span>
              </Button>
              {emailSent && (
                <Alert variant="success" role="status" className="py-2.5">
                  <CheckCircle2 className="h-4 w-4" />
                  <AlertDescription className="text-xs">
                    登録されたメールアドレスへ問診票を送信しました。
                  </AlertDescription>
                </Alert>
              )}
              {emailError && (
                <Alert variant="destructive" role="alert" className="py-2.5">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription className="text-xs">{emailError}</AlertDescription>
                </Alert>
              )}
            </div>
          ) : (
            <div className="border-t border-border pt-3.5">
              <Alert variant="warning" className="py-2.5">
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription className="text-xs">
                  {diveDateExpired
                    ? 'ダイブ日を過ぎているため、問診票URLは有効期限切れです。'
                    : '問診票URLが未発行または利用できない状態です。必要に応じて予約一覧から発行してください。'}
                </AlertDescription>
              </Alert>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2.5 sm:flex-row">
          <Button asChild variant="outline" size="lg" className="flex-1">
            <Link href="/reservations">
              <ArrowLeft className="h-4 w-4" />
              <span>予約一覧へ戻る</span>
            </Link>
          </Button>
          <Button
            type="button"
            variant="soft"
            size="lg"
            onClick={onCreateAnother}
            className="flex-1"
          >
            <Plus className="h-4 w-4" />
            <span>続けて予約を登録する</span>
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
