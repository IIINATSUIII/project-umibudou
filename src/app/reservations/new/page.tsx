'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  AlertCircle,
  ArrowLeft,
  CalendarDays,
  ClipboardList,
  Loader2,
  User,
} from 'lucide-react'
import { toast } from 'sonner'
import AppShell from '@/components/AppShell'
import PermissionGuard from '@/components/PermissionGuard'
import StaffReservationComplete, {
  type StaffCreatedReservation,
} from '@/components/StaffReservationComplete'
import { useAuth } from '@/lib/authContext'
import {
  ApiRequestError,
  createReservation,
  fetchAssignableStaff,
  type AssignableStaffOption,
} from '@/lib/api'
import { COURSES, CONFIRMED_STATUS_ID, STATUSES } from '@/lib/masters'
import {
  MANUAL_CHANNEL_LABELS,
  MANUAL_CHANNEL_VALUES,
  NEW_RESERVATION_STATUS_IDS,
} from '@/lib/reservationValidation'
import type { Reservation } from '@/types'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input, Select, Textarea } from '@/components/ui/input'
import { Alert, AlertDescription } from '@/components/ui/alert'

const TIME_SLOTS: [Reservation['timeSlot'], string][] = [
  ['morning', '午前'],
  ['afternoon', '午後'],
  ['full', '1日'],
  ['unspecified', '指定なし'],
]

function createInitialForm() {
  return {
    diveDate: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' }),
    timeSlot: 'morning' as Reservation['timeSlot'],
    courseId: COURSES[0].id,
    guestName: '',
    guestCount: 1,
    guestPhone: '',
    guestEmail: '',
    channel: 'phone' as Reservation['channel'],
    status: CONFIRMED_STATUS_ID,
    staffId: '',
    staffNote: '',
  }
}

export default function NewReservationPage() {
  return (
    <PermissionGuard permission="reservations.write" title="予約を作成する権限がありません">
      <NewReservationContent />
    </PermissionGuard>
  )
}

function NewReservationContent() {
  const user = useAuth()
  const router = useRouter()
  const [form, setForm] = useState(createInitialForm)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [created, setCreated] = useState<StaffCreatedReservation | null>(null)
  const [staffOptions, setStaffOptions] = useState<AssignableStaffOption[]>([])
  const [staffLoadError, setStaffLoadError] = useState(false)

  useEffect(() => {
    if (user === undefined) return
    if (!user) router.push('/login')
  }, [user, router])

  useEffect(() => {
    if (!user) return
    let active = true
    fetchAssignableStaff()
      .then((list) => {
        if (!active) return
        setStaffOptions(list)
        setStaffLoadError(false)
      })
      .catch(() => {
        if (!active) return
        setStaffOptions([])
        setStaffLoadError(true)
      })
    return () => {
      active = false
    }
  }, [user])

  function set<K extends keyof typeof form>(key: K, value: (typeof form)[K]) {
    setForm((f) => ({ ...f, [key]: value }))
  }

  function handleCreateAnother() {
    setCreated(null)
    setForm(createInitialForm())
    setError('')
    setFieldErrors({})
    window.scrollTo(0, 0)
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setError('')
    setFieldErrors({})
    try {
      const result = await createReservation(form)
      if (!result.id) {
        router.push('/reservations?saved=1')
        return
      }
      const courseName = COURSES.find((c) => c.id === form.courseId)?.name ?? ''
      const timeSlotLabel = TIME_SLOTS.find(([v]) => v === form.timeSlot)?.[1] ?? form.timeSlot
      setCreated({
        id: result.id,
        diveDate: form.diveDate,
        timeSlotLabel,
        courseName,
        guestName: form.guestName.trim(),
        guestCount: form.guestCount,
        guestEmail: form.guestEmail.trim() || undefined,
        questionnaireToken: result.questionnaireToken,
        questionnaireTokenExpiresAt: result.questionnaireTokenExpiresAt,
        questionnaireEmail: result.questionnaireEmail,
      })
      toast.success('予約を登録しました')
      window.scrollTo(0, 0)
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message)
        setFieldErrors(err.fields ?? {})
        toast.error(err.message)
      } else {
        const msg = '予約の登録に失敗しました。時間をおいて再度お試しください'
        setError(msg)
        toast.error(msg)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <AppShell
      title={created ? '予約登録完了' : '新規予約登録'}
      subtitle={created ? '予約番号と問診票送信を確認できます' : '電話・メール・SNS等の手動予約を登録します'}
      actions={
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => (created ? router.push('/reservations') : router.back())}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>戻る</span>
        </Button>
      }
    >
      <div className="mx-auto max-w-2xl space-y-5">
        {created ? (
          <StaffReservationComplete
            reservation={created}
            onCreateAnother={handleCreateAnother}
          />
        ) : (
          <form onSubmit={handleSubmit} className="space-y-5">
            {error && (
              <Alert variant="destructive" role="alert">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {/* 日程・コース */}
            <Card>
              <CardHeader className="border-b border-border/70 pb-3.5">
                <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-ocean-50 text-ocean-600">
                    <CalendarDays className="h-4 w-4" />
                  </span>
                  <span>日程・コース</span>
                </CardTitle>
                <CardDescription>ダイブ予定日・時間帯・参加コースを選択します。</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 pt-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="diveDate"
                      className="mb-1.5 block text-xs font-medium text-foreground"
                    >
                      ダイブ日 <span className="text-red-500">*</span>
                    </label>
                    <Input
                      type="date"
                      id="diveDate"
                      value={form.diveDate}
                      onChange={(e) => set('diveDate', e.target.value)}
                      required
                      aria-invalid={Boolean(fieldErrors.diveDate)}
                    />
                    {fieldErrors.diveDate && <p className={fieldError}>{fieldErrors.diveDate}</p>}
                  </div>
                  <div>
                    <label
                      htmlFor="timeSlot"
                      className="mb-1.5 block text-xs font-medium text-foreground"
                    >
                      時間帯 <span className="text-red-500">*</span>
                    </label>
                    <Select
                      id="timeSlot"
                      value={form.timeSlot}
                      onChange={(e) => set('timeSlot', e.target.value as Reservation['timeSlot'])}
                      required
                      aria-invalid={Boolean(fieldErrors.timeSlot)}
                      className="w-full"
                    >
                      {TIME_SLOTS.map(([v, label]) => (
                        <option key={v} value={v}>
                          {label}
                        </option>
                      ))}
                    </Select>
                    {fieldErrors.timeSlot && <p className={fieldError}>{fieldErrors.timeSlot}</p>}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="courseId"
                    className="mb-1.5 block text-xs font-medium text-foreground"
                  >
                    コース <span className="text-red-500">*</span>
                  </label>
                  <Select
                    id="courseId"
                    value={form.courseId}
                    onChange={(e) => set('courseId', e.target.value)}
                    required
                    aria-invalid={Boolean(fieldErrors.courseId)}
                    className="w-full"
                  >
                    {COURSES.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </Select>
                  {fieldErrors.courseId && <p className={fieldError}>{fieldErrors.courseId}</p>}
                </div>
              </CardContent>
            </Card>

            {/* お客様情報 */}
            <Card>
              <CardHeader className="border-b border-border/70 pb-3.5">
                <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-ocean-50 text-ocean-600">
                    <User className="h-4 w-4" />
                  </span>
                  <span>お客様情報</span>
                </CardTitle>
                <CardDescription>
                  代表者のお名前・人数・ご連絡先を入力してください。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 pt-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="guestName"
                      className="mb-1.5 block text-xs font-medium text-foreground"
                    >
                      代表者氏名 <span className="text-red-500">*</span>
                    </label>
                    <Input
                      type="text"
                      id="guestName"
                      value={form.guestName}
                      onChange={(e) => set('guestName', e.target.value)}
                      placeholder="田中 花子"
                      maxLength={50}
                      required
                      aria-invalid={Boolean(fieldErrors.guestName)}
                    />
                    {fieldErrors.guestName && <p className={fieldError}>{fieldErrors.guestName}</p>}
                  </div>
                  <div>
                    <label
                      htmlFor="guestCount"
                      className="mb-1.5 block text-xs font-medium text-foreground"
                    >
                      人数 <span className="text-red-500">*</span>
                    </label>
                    <Input
                      type="number"
                      min={1}
                      max={20}
                      id="guestCount"
                      value={form.guestCount}
                      onChange={(e) => set('guestCount', Number(e.target.value))}
                      required
                      step={1}
                      aria-invalid={Boolean(fieldErrors.guestCount)}
                    />
                    {fieldErrors.guestCount && (
                      <p className={fieldError}>{fieldErrors.guestCount}</p>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="guestPhone"
                      className="mb-1.5 block text-xs font-medium text-foreground"
                    >
                      電話番号 <span className="text-red-500">*</span>
                    </label>
                    <Input
                      type="tel"
                      id="guestPhone"
                      value={form.guestPhone}
                      onChange={(e) => set('guestPhone', e.target.value)}
                      placeholder="090-0000-0000"
                      maxLength={20}
                      pattern="[0-9-]+"
                      required
                      aria-invalid={Boolean(fieldErrors.guestPhone)}
                    />
                    {fieldErrors.guestPhone && (
                      <p className={fieldError}>{fieldErrors.guestPhone}</p>
                    )}
                  </div>
                  <div>
                    <label
                      htmlFor="guestEmail"
                      className="mb-1.5 block text-xs font-medium text-foreground"
                    >
                      メールアドレス <span className="text-red-500">*</span>
                    </label>
                    <Input
                      type="email"
                      id="guestEmail"
                      value={form.guestEmail}
                      onChange={(e) => set('guestEmail', e.target.value)}
                      placeholder="guest@example.com"
                      maxLength={100}
                      required
                      aria-invalid={Boolean(fieldErrors.guestEmail)}
                    />
                    {fieldErrors.guestEmail && (
                      <p className={fieldError}>{fieldErrors.guestEmail}</p>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* 受付・管理情報 */}
            <Card>
              <CardHeader className="border-b border-border/70 pb-3.5">
                <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                  <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-ocean-50 text-ocean-600">
                    <ClipboardList className="h-4 w-4" />
                  </span>
                  <span>受付・管理情報</span>
                </CardTitle>
                <CardDescription>
                  予約の受付経路・ステータス・担当スタッフ・メモを設定します。
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 pt-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label
                      htmlFor="channel"
                      className="mb-1.5 block text-xs font-medium text-foreground"
                    >
                      予約取込元
                    </label>
                    <Select
                      id="channel"
                      value={form.channel}
                      onChange={(e) => set('channel', e.target.value as Reservation['channel'])}
                      className="w-full"
                    >
                      {MANUAL_CHANNEL_VALUES.map((value) => (
                        <option key={value} value={value}>
                          {MANUAL_CHANNEL_LABELS[value]}
                        </option>
                      ))}
                    </Select>
                    {fieldErrors.channel && <p className={fieldError}>{fieldErrors.channel}</p>}
                  </div>
                  <div>
                    <label
                      htmlFor="status"
                      className="mb-1.5 block text-xs font-medium text-foreground"
                    >
                      予約ステータス <span className="text-red-500">*</span>
                    </label>
                    <Select
                      id="status"
                      value={form.status}
                      onChange={(e) => set('status', e.target.value)}
                      required
                      aria-invalid={Boolean(fieldErrors.status)}
                      className="w-full"
                    >
                      {STATUSES.filter((status) =>
                        (NEW_RESERVATION_STATUS_IDS as readonly string[]).includes(status.id)
                      ).map((status) => (
                        <option key={status.id} value={status.id}>
                          {status.name}
                        </option>
                      ))}
                    </Select>
                    {fieldErrors.status && <p className={fieldError}>{fieldErrors.status}</p>}
                  </div>
                  <div>
                    <label
                      htmlFor="staffId"
                      className="mb-1.5 block text-xs font-medium text-foreground"
                    >
                      担当スタッフ
                    </label>
                    <Select
                      id="staffId"
                      value={form.staffId}
                      onChange={(e) => set('staffId', e.target.value)}
                      aria-invalid={Boolean(fieldErrors.staffId)}
                      className="w-full"
                    >
                      <option value="">指定なし</option>
                      {staffOptions.map((staff) => (
                        <option key={staff.id} value={staff.id}>
                          {staff.displayName}
                        </option>
                      ))}
                    </Select>
                    {staffLoadError && (
                      <p className="mt-1 text-xs text-muted-foreground">
                        担当スタッフ一覧を取得できませんでした（「指定なし」のまま登録できます）
                      </p>
                    )}
                    {fieldErrors.staffId && <p className={fieldError}>{fieldErrors.staffId}</p>}
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="staffNote"
                    className="mb-1.5 block text-xs font-medium text-foreground"
                  >
                    スタッフメモ
                  </label>
                  <Textarea
                    id="staffNote"
                    value={form.staffNote}
                    onChange={(e) => set('staffNote', e.target.value)}
                    placeholder="特記事項・レンタル希望・送迎場所など"
                    rows={3}
                    maxLength={500}
                    className="resize-none"
                  />
                </div>
              </CardContent>
            </Card>

            <div className="flex gap-3 pt-1">
              <Button
                type="button"
                variant="outline"
                onClick={() => router.back()}
                className="flex-1"
                size="lg"
              >
                キャンセル
              </Button>
              <Button type="submit" disabled={saving} className="flex-1" size="lg">
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{saving ? '登録中…' : '予約を登録'}</span>
              </Button>
            </div>
          </form>
        )}
      </div>
    </AppShell>
  )
}

const fieldError = 'text-xs text-red-600 mt-1'
