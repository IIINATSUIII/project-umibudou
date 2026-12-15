'use client'

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { QRCodeCanvas } from 'qrcode.react'
import { Button } from '@/components/ui/button'
import { Input, Select, Textarea } from '@/components/ui/input'
import { buildCheckinPath, saveCheckin } from '@/lib/checkinLink'
import { buildCancellationRequestPath, CANCELLATION_REQUEST_CUTOFF_HOUR_JST } from '@/lib/cancellationRequest'
import { COURSES, getCourseName } from '@/lib/masters'
import { validateNewReservationInput, type ReservationFieldErrors } from '@/lib/reservationValidation'
import type { ReservationTimeSlot } from '@/types'

const TIME_SLOTS: [ReservationTimeSlot, string][] = [
  ['unspecified', '指定なし'], ['morning', '午前'], ['afternoon', '午後'], ['full', '1日'],
]
const GUEST_COUNTS = Array.from({ length: 20 }, (_, index) => index + 1)
const INITIAL_FORM = {
  diveDate: '',
  timeSlot: 'unspecified' as ReservationTimeSlot,
  courseId: '',
  guestCount: 1,
  guestName: '',
  guestPhone: '',
  guestEmail: '',
  staffNote: '',
}
type BookingFieldName = keyof typeof INITIAL_FORM
const FIELD_ORDER = Object.keys(INITIAL_FORM) as BookingFieldName[]
const SEND_ERROR = '送信に失敗しました。時間をおいて再度お試しください。'
const DATE_FORMAT = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'full', timeZone: 'Asia/Tokyo' })
const CONTENT = 'mx-auto w-full max-w-[692px] px-4'
const SECTION = 'border-t border-[#d6e0eb] py-4'
const FIELD_GRID = 'grid gap-x-4 gap-y-3 min-[544px]:grid-cols-2'
const FIELD = 'w-full min-w-0 border-[#788da6] bg-white px-3 text-base text-[#132947] shadow-none placeholder:text-[#465b74] focus-visible:border-[#124b80] focus-visible:ring-[#124b80] aria-[invalid=true]:border-[#a32232] aria-[invalid=true]:focus-visible:ring-[#a32232]'
const PRIMARY = 'min-h-12 w-full whitespace-normal bg-[#104f8a] px-4 py-2 text-base font-semibold shadow-none hover:bg-[#0b3d6e] active:bg-[#0b3d6e] focus-visible:ring-[#124b80]'
const SECONDARY = 'min-h-11 max-w-full whitespace-normal border-[#788da6] bg-white px-3 py-2 text-sm text-[#132947] shadow-none hover:bg-[#eaf2fc] focus-visible:ring-[#124b80]'
const TEXT_LINK = 'inline-flex min-h-11 items-center text-[#124b80] underline underline-offset-4 focus-visible:rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#124b80]'

function fieldId(name: BookingFieldName) {
  return `booking-${name}`
}

function setMinimumDate(input: HTMLInputElement | null) {
  if (input) input.min = new Date().toISOString().slice(0, 10)
}

function BookingField({ name, label, marker, hint, error, children }: {
  name: BookingFieldName
  label: string
  marker?: '必須' | '任意'
  hint?: string
  error?: string
  children: ReactNode
}) {
  const id = fieldId(name)
  return (
    <div className="grid min-w-0 content-start gap-1">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
        {marker && <span aria-hidden={marker === '必須' ? true : undefined} className="ml-1.5 text-xs font-normal text-[#465b74]">{marker}</span>}
      </label>
      {children}
      {hint && <p id={`${id}-hint`} className="text-[13px] text-[#465b74]">{hint}</p>}
      {error && <p id={`${id}-error`} role="alert" className="text-[13px] text-[#a32232]">{error}</p>}
    </div>
  )
}

export default function BookingPage() {
  const [form, setForm] = useState(INITIAL_FORM)
  const [sending, setSending] = useState(false)
  const [receipt, setReceipt] = useState<{ id: string; token: string; receiptHeld?: boolean } | null>(null)
  const [fieldErrors, setFieldErrors] = useState<ReservationFieldErrors>({})
  const [error, setError] = useState('')
  const requestKey = useRef('')
  const focusTarget = useRef('')
  const heading = useRef<HTMLHeadingElement>(null)
  const qrCanvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    if (sending || !focusTarget.current) return
    document.getElementById(focusTarget.current)?.focus()
    focusTarget.current = ''
  }, [error, fieldErrors, sending])

  useEffect(() => {
    if (!receipt) return
    window.scrollTo(0, 0)
    heading.current?.focus({ preventScroll: true })
  }, [receipt])

  function set<K extends BookingFieldName>(key: K, value: (typeof form)[K]) {
    setForm((previous) => ({ ...previous, [key]: value }))
    if (fieldErrors[key]) setFieldErrors((previous) => ({ ...previous, [key]: undefined }))
  }

  function inputProps(name: BookingFieldName, hasHint = false) {
    const id = fieldId(name)
    const description = [hasHint && `${id}-hint`, fieldErrors[name] && `${id}-error`].filter(Boolean).join(' ')
    return { id, name, 'aria-invalid': fieldErrors[name] ? true : undefined, 'aria-describedby': description || undefined }
  }

  function showError(message: string, fields: ReservationFieldErrors = {}) {
    const firstField = FIELD_ORDER.find((name) => fields[name])
    focusTarget.current = firstField ? fieldId(firstField) : 'booking-error'
    setFieldErrors(fields)
    setError(firstField ? '' : fields.form || message)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (sending) return

    const validation = validateNewReservationInput({ ...form, channel: 'hp' }, { allowPastDate: false })
    if (!validation.ok) {
      const fields = validation.fields
      showError(validation.message, form.diveDate ? fields : { ...fields, diveDate: '希望日を選択してください' })
      return
    }

    setError('')
    setFieldErrors({})
    setSending(true)
    try {
      if (!requestKey.current) requestKey.current = crypto.randomUUID()
      const res = await fetch('/api/public/bookings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestKey.current },
        body: JSON.stringify(form),
      })
      const data = await res.json().catch(() => null) ?? {}
      if (!res.ok) {
        if (res.status === 400 && data.error === 'VALIDATION_ERROR') {
          // A validation rejection occurs before saving. The corrected request can use a new key.
          requestKey.current = ''
          showError(data.message ?? '入力内容を確認してください', data.fields ?? {})
        } else if (res.status === 409) {
          showError('申し込みの受付状況を確認できません。ショップへお問い合わせください。')
        } else {
          // 429（申し込みが多すぎる）は、お電話の案内を含むサーバーの文言をそのまま出す
          showError((res.status === 503 || res.status === 429) && typeof data.error === 'string' ? data.error : SEND_ERROR)
        }
        return
      }
      if (typeof data.id !== 'string' || typeof data.questionnaireToken !== 'string' || !data.questionnaireToken) {
        showError('申し込みの受付状況を確認できません。時間をおいて再度お試しください。')
        return
      }
      try {
        saveCheckin(window.localStorage, {
          reservationId: data.id,
          reservationToken: data.questionnaireToken,
          diveDate: form.diveDate,
        })
      } catch {
        // An unavailable browser store does not affect the booking.
      }
      setReceipt({ id: data.id, token: data.questionnaireToken, receiptHeld: data.receiptHeld === true })
    } catch {
      showError(SEND_ERROR)
    } finally {
      setSending(false)
    }
  }

  const questionnairePath = receipt ? `/questionnaire/${receipt.token}` : ''

  function downloadQr() {
    if (!qrCanvas.current || !receipt) return
    const link = document.createElement('a')
    link.href = qrCanvas.current.toDataURL('image/png')
    link.download = `予約QR_${receipt.id}.png`
    link.click()
  }

  return (
    <main className="min-h-screen bg-[#fafbfd] text-[#132947] [color-scheme:light]">
      <header className="border-b border-[#d6e0eb] bg-[#edf3fb] py-3">
        <p className={`${CONTENT} text-sm font-bold text-[#124b80]`}>沖ダイブ・パートナー</p>
      </header>

      <div className={CONTENT}>
        {receipt ? (
          <>
            <div className="pb-5 pt-6">
              <h1 ref={heading} tabIndex={-1} className="text-[22px] font-bold leading-snug focus:outline-none sm:text-[28px]">仮予約を受け付けました</h1>
              <p className="mt-2 text-sm leading-relaxed text-[#465b74]">スタッフが内容を確認し、お電話で予約確定をご連絡します。</p>
              {receipt.receiptHeld && (
                <p role="status" data-testid="receipt-held" className="mt-2 rounded-lg bg-amber-50 p-3 text-sm leading-relaxed text-amber-950">
                  ただいまお申し込みが集中しているため、受付完了メールが届かないか、遅れて届くことがあります。予約番号はこの画面で控えてください。
                </p>
              )}
            </div>

            <dl aria-label="申し込み内容" className="mb-5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-lg bg-[#eaf2fc] px-4 py-3 text-sm">
              <dt className="text-[#465b74]">予約番号</dt>
              <dd className="break-words font-semibold">{receipt.id}</dd>
              <dt className="text-[#465b74]">希望日時</dt>
              <dd className="font-semibold">{DATE_FORMAT.format(new Date(`${form.diveDate}T00:00:00+09:00`))} <span className="inline-block">{TIME_SLOTS.find(([value]) => value === form.timeSlot)?.[1]}</span></dd>
              <dt className="text-[#465b74]">コース</dt>
              <dd className="font-semibold">{getCourseName(form.courseId)}</dd>
              <dt className="text-[#465b74]">参加人数</dt>
              <dd className="font-semibold">{form.guestCount}名</dd>
              <dt className="text-[#465b74]">代表者</dt>
              <dd className="break-words font-semibold">{form.guestName.trim()} 様</dd>
            </dl>

            <div className="mb-4">
              <Button asChild className={PRIMARY}><a href={questionnairePath}>問診票を入力する</a></Button>
              <p className="mt-1 text-[13px] text-[#465b74]">問診票は事前に入力できます。</p>
            </div>

            <section aria-labelledby="booking-checkin" className={SECTION}>
              <h2 id="booking-checkin" className="text-[17px] font-bold">当日の受付</h2>
              <p className="mt-2 text-[13px] leading-relaxed text-[#465b74]">
                問診票の提出と予約確定のあと、ここから当日の受付QRを確認できます。
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button asChild variant="outline" className={SECONDARY}>
                  <a href={buildCheckinPath(receipt.id, receipt.token)}>受付QRを確認する</a>
                </Button>
                <Button type="button" variant="outline" className={SECONDARY} onClick={downloadQr}>問診票のQRを保存</Button>
              </div>
              <details className="mt-1 text-[13px]">
                <summary className="w-fit cursor-pointer py-3 text-[#124b80] underline underline-offset-4">問診票のQRを表示</summary>
                <QRCodeCanvas ref={qrCanvas} value={`${window.location.origin}${questionnairePath}`} size={180} marginSize={4} title="問診票入力用QRコード" />
              </details>
            </section>

            <div className="pb-6 text-center text-[13px]">
              <a className={TEXT_LINK} href={buildCancellationRequestPath(receipt.id, receipt.token)}>キャンセルを申請する</a>
              <p className="text-[#465b74]">キャンセル申請は前日{CANCELLATION_REQUEST_CUTOFF_HOUR_JST}:00まで</p>
            </div>
          </>
        ) : (
          <>
            <div className="pb-5 pt-6">
              <h1 className="text-[22px] font-bold leading-snug sm:text-[28px]">ダイビング予約申し込み</h1>
              <p className="mt-2 text-sm leading-relaxed text-[#465b74]">
                <strong className="block font-semibold text-[#132947]">仮予約のお申し込みです。</strong>
                スタッフが内容を確認し、お電話で予約確定をご連絡します。
              </p>
            </div>

            <form method="post" noValidate onSubmit={handleSubmit}>
              <fieldset disabled={sending} className="min-w-0">
                <section aria-labelledby="booking-reservation" className={SECTION}>
                  <h2 id="booking-reservation" className="mb-3 text-[17px] font-bold">予約内容</h2>
                  <div className={FIELD_GRID}>
                    <BookingField name="diveDate" label="希望日" marker="必須" error={fieldErrors.diveDate}>
                      <Input {...inputProps('diveDate')} ref={setMinimumDate} className={`h-11 ${FIELD}`} type="date" required
                        value={form.diveDate}
                        onChange={(event) => set('diveDate', event.target.value)} />
                    </BookingField>
                    <BookingField name="timeSlot" label="希望時間帯" error={fieldErrors.timeSlot}>
                      <Select {...inputProps('timeSlot')} className={`h-11 ${FIELD}`} value={form.timeSlot}
                        onChange={(event) => set('timeSlot', event.target.value as ReservationTimeSlot)}>
                        {TIME_SLOTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                      </Select>
                    </BookingField>
                    <BookingField name="courseId" label="コース" marker="必須" error={fieldErrors.courseId}>
                      <Select {...inputProps('courseId')} className={`h-11 ${FIELD}`} required value={form.courseId}
                        onChange={(event) => set('courseId', event.target.value)}>
                        <option value="">コースを選択</option>
                        {COURSES.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                      </Select>
                    </BookingField>
                    <BookingField name="guestCount" label="参加人数" marker="必須" error={fieldErrors.guestCount}>
                      <Select {...inputProps('guestCount')} className={`h-11 ${FIELD}`} required value={form.guestCount}
                        onChange={(event) => set('guestCount', Number(event.target.value))}>
                        {GUEST_COUNTS.map((count) => <option key={count} value={count}>{count}名</option>)}
                      </Select>
                    </BookingField>
                  </div>
                </section>

                <section aria-labelledby="booking-contact" className={SECTION}>
                  <h2 id="booking-contact" className="mb-3 text-[17px] font-bold">代表者の連絡先</h2>
                  <div className={FIELD_GRID}>
                    <BookingField name="guestName" label="お名前" marker="必須" error={fieldErrors.guestName}>
                      <Input {...inputProps('guestName')} className={`h-11 ${FIELD}`} type="text" autoComplete="name"
                        placeholder="例：田中 花子" maxLength={50} required value={form.guestName}
                        onChange={(event) => set('guestName', event.target.value)} />
                    </BookingField>
                    <BookingField name="guestPhone" label="電話番号" marker="必須" error={fieldErrors.guestPhone} hint="予約確定のご連絡に使用します。">
                      <Input {...inputProps('guestPhone', true)} className={`h-11 ${FIELD}`} type="tel" autoComplete="tel"
                        placeholder="例：090-0000-0000" maxLength={20} required value={form.guestPhone}
                        onChange={(event) => set('guestPhone', event.target.value)} />
                    </BookingField>
                    <BookingField name="guestEmail" label="メールアドレス" marker="必須" error={fieldErrors.guestEmail}>
                      <Input {...inputProps('guestEmail')} className={`h-11 ${FIELD}`} type="email" autoComplete="email"
                        placeholder="例：guest@example.com" maxLength={100} required value={form.guestEmail}
                        onChange={(event) => set('guestEmail', event.target.value)} />
                    </BookingField>
                  </div>
                </section>

                <div className={SECTION}>
                  <BookingField name="staffNote" label="ご要望" marker="任意" error={fieldErrors.staffNote}>
                    <Textarea {...inputProps('staffNote')} className={`min-h-[64px] resize-y py-2 ${FIELD}`} rows={2}
                      placeholder="ライセンスの有無、送迎希望など" maxLength={500} value={form.staffNote}
                      onChange={(event) => set('staffNote', event.target.value)} />
                  </BookingField>
                </div>
              </fieldset>

              <div className="pb-6 pt-1">
                {error && <p id="booking-error" role="alert" tabIndex={-1} className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-[#a32232]">{error}</p>}
                <Button type="submit" disabled={sending} className={PRIMARY}>{sending ? '送信中…' : '仮予約を申し込む'}</Button>
                <span role="status" className="sr-only">{sending ? '仮予約を送信しています' : ''}</span>
              </div>
            </form>
          </>
        )}
      </div>
    </main>
  )
}
