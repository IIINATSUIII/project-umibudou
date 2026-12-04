'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Award,
  CheckCircle2,
  Clock,
  Contact,
  History,
  Loader2,
  Mail,
  NotebookPen,
  Pencil,
  Phone,
  Save,
} from 'lucide-react'
import { toast } from 'sonner'
import AppShell from '@/components/AppShell'
import { useAuth } from '@/lib/authContext'
import {
  fetchCustomers,
  fetchQuestionnaireReservationLinks,
  fetchReservations,
  patchCustomer,
} from '@/lib/api'
import { buildDiveHistory } from '@/lib/diveHistory'
import { changedCustomerFields } from '@/lib/customerEdit'
import { MSG } from '@/lib/messages'
import {
  C_CARD_TYPES,
  validateCustomerUpdate,
  type CustomerFieldErrors,
} from '@/lib/customerValidation'
import type { Customer, QuestionnaireReservationLink, Reservation } from '@/types'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input, Select, Textarea } from '@/components/ui/input'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'

interface ProfileForm {
  lastName: string
  firstName: string
  lastNameKana: string
  firstNameKana: string
  phone: string
  email: string
  hasCCard: boolean
  cCardType: string
  totalDives: string
  healthNotes: string
}

function toForm(c: Customer): ProfileForm {
  return {
    lastName: c.lastName,
    firstName: c.firstName,
    lastNameKana: c.lastNameKana,
    firstNameKana: c.firstNameKana,
    phone: c.phone,
    email: c.email,
    hasCCard: c.hasCCard,
    cCardType: c.cCardType,
    totalDives: c.totalDives == null ? '' : String(c.totalDives),
    healthNotes: c.healthNotes,
  }
}

function toValues(f: ProfileForm): Partial<Customer> {
  return {
    lastName: f.lastName.trim(),
    firstName: f.firstName.trim(),
    lastNameKana: f.lastNameKana.trim(),
    firstNameKana: f.firstNameKana.trim(),
    phone: f.phone.trim(),
    email: f.email.trim(),
    hasCCard: f.hasCCard,
    cCardType: f.hasCCard ? f.cCardType : '',
    totalDives: f.totalDives.trim() === '' ? null : Number(f.totalDives),
    healthNotes: f.healthNotes.trim(),
  }
}

function formatUpdatedAt(iso?: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('ja-JP', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Tokyo',
  })
}

function Field({
  label,
  error,
  children,
}: {
  label: string
  error?: string
  children: React.ReactNode
}) {
  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-slate-600">{label}</label>
      {children}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  )
}

export default function CustomerDetailPage() {
  const { id } = useParams<{ id: string }>()
  const user = useAuth()
  const router = useRouter()
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [reservations, setReservations] = useState<Reservation[] | 'error' | null>(null)
  const [questionnaireLinks, setQuestionnaireLinks] = useState<
    QuestionnaireReservationLink[] | 'error' | null
  >(null)

  const [editingProfile, setEditingProfile] = useState(false)
  const [form, setForm] = useState<ProfileForm | null>(null)
  const [editingNote, setEditingNote] = useState(false)
  const [guideNote, setGuideNote] = useState('')

  const [saving, setSaving] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<CustomerFieldErrors>({})
  const [formError, setFormError] = useState('')
  const [savedNotice, setSavedNotice] = useState('')
  const [conflict, setConflict] = useState<{
    delta: Partial<Customer>
    latest: Customer
  } | null>(null)

  const applyCustomer = useCallback((c: Customer) => {
    setCustomer(c)
    setForm(toForm(c))
    setGuideNote(c.guideNotes)
  }, [])

  useEffect(() => {
    if (user === undefined) return
    if (!user) {
      router.push('/login')
      return
    }
    fetchCustomers().then((data) => {
      const c = data.find((x) => x.id === id)
      if (!c) {
        router.push('/customers')
        return
      }
      applyCustomer(c)
    })
    fetchReservations()
      .then(setReservations)
      .catch(() => setReservations('error'))
    if (id) {
      fetchQuestionnaireReservationLinks(id)
        .then(setQuestionnaireLinks)
        .catch(() => setQuestionnaireLinks('error'))
    }
  }, [id, user, router, applyCustomer])

  const diveHistory = useMemo(
    () =>
      customer && Array.isArray(reservations) && Array.isArray(questionnaireLinks)
        ? buildDiveHistory(customer.id, reservations, questionnaireLinks)
        : [],
    [customer, reservations, questionnaireLinks]
  )

  useEffect(() => {
    if (!savedNotice) return
    const t = setTimeout(() => setSavedNotice(''), 3500)
    return () => clearTimeout(t)
  }, [savedNotice])

  async function save(delta: Partial<Customer>, options: { force?: boolean } = {}) {
    if (!customer) return
    setSaving(true)
    setFormError('')

    try {
      const res = await patchCustomer(customer.id, delta, {
        expectedUpdatedAt: customer.updatedAt ?? '',
        force: options.force,
      })

      switch (res.status) {
        case 'ok': {
          const message = res.message || MSG.SAVED
          applyCustomer(res.customer)
          setFieldErrors({})
          setConflict(null)
          setEditingProfile(false)
          setEditingNote(false)
          setSavedNotice(message)
          toast.success(message)
          break
        }
        case 'invalid':
          setFieldErrors(res.fields)
          setFormError(res.message)
          break
        case 'conflict':
          setConflict({ delta, latest: res.customer })
          toast.warning('他のスタッフによって更新されています')
          break
        case 'error':
          setFormError(res.message)
          toast.error(res.message)
          break
      }
    } catch {
      const msg = '通信に失敗しました。入力内容は保持されています。'
      setFormError(msg)
      toast.error(msg)
    } finally {
      setSaving(false)
    }
  }

  function handleSaveProfile() {
    if (!customer || !form) return
    const delta = changedCustomerFields(toValues(toForm(customer)), toValues(form))
    if (Object.keys(delta).length === 0) {
      setEditingProfile(false)
      return
    }
    const errors = validateCustomerUpdate(delta, customer)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) {
      setFormError('入力内容を確認してください。')
      return
    }
    save(delta)
  }

  function cancelProfileEdit() {
    if (customer) setForm(toForm(customer))
    setEditingProfile(false)
    setFieldErrors({})
    setFormError('')
    setConflict(null)
  }

  function reloadLatest() {
    if (!conflict) return
    applyCustomer(conflict.latest)
    setConflict(null)
    setFormError('')
    setFieldErrors({})
    toast.info('最新の顧客情報を読み込みました')
  }

  if (!customer || !form) {
    return (
      <AppShell title="顧客詳細">
        <Skeleton className="h-28 w-full rounded-xl" />
        <div className="grid gap-5 lg:grid-cols-12">
          <Skeleton className="h-72 rounded-xl lg:col-span-5" />
          <Skeleton className="h-72 rounded-xl lg:col-span-7" />
        </div>
      </AppShell>
    )
  }

  return (
    <AppShell
      title={`${customer.lastName} ${customer.firstName}`}
      subtitle={`${customer.lastNameKana} ${customer.firstNameKana}`}
      actions={
        <Button type="button" variant="outline" size="sm" onClick={() => router.back()}>
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>一覧へ戻る</span>
        </Button>
      }
    >
      {/* サマリーヘッダーカード（白基調＋オーシャン最小アクセント） */}
      <Card className="rounded-xl shadow-none">
        <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-ocean-600 text-lg font-bold text-white">
              {customer.lastName.slice(0, 1)}
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900">
                  {customer.lastName} {customer.firstName}
                </h2>
                {customer.hasCCard ? (
                  <Badge variant="teal">
                    <Award className="h-3 w-3" />
                    <span>{customer.cCardType || 'Cカードあり'}</span>
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-slate-500">
                    Cカードなし
                  </Badge>
                )}
              </div>
              <p className="text-xs text-slate-500">
                {customer.lastNameKana} {customer.firstNameKana}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4 border-t border-slate-100 pt-3 sm:border-t-0 sm:pt-0 sm:text-right">
            <div>
              <p className="text-[11px] text-slate-400">来店回数</p>
              <p className="text-base font-bold text-slate-900">{customer.visitCount}回</p>
            </div>
            <div>
              <p className="text-[11px] text-slate-400">最終来店</p>
              <p className="font-mono text-sm font-semibold text-slate-800">
                {customer.lastVisit || '未記録'}
              </p>
            </div>
            <div>
              <p className="text-[11px] text-slate-400">総本数</p>
              <p className="text-base font-bold text-slate-900">
                {customer.totalDives != null ? `${customer.totalDives}本` : '未記録'}
              </p>
            </div>
          </div>
        </CardContent>
      </Card>

      {savedNotice && (
        <Alert variant="success" role="status">
          <CheckCircle2 className="h-4 w-4" />
          <AlertDescription>{savedNotice}</AlertDescription>
        </Alert>
      )}

      {conflict && (
        <Alert variant="warning" className="flex-col items-stretch gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div className="space-y-1">
              <AlertTitle>{MSG.CONFLICT}</AlertTitle>
              <AlertDescription className="text-xs text-amber-800">
                最新の更新日時：{formatUpdatedAt(conflict.latest.updatedAt)}
              </AlertDescription>
            </div>
          </div>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={reloadLatest}
              disabled={saving}
              className="flex-1 border-amber-300 bg-white text-amber-900 hover:bg-amber-100"
            >
              最新の内容を読み込む
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => save(conflict.delta, { force: true })}
              disabled={saving}
              className="flex-1 bg-amber-600 text-white hover:bg-amber-700"
            >
              {saving ? '保存中…' : 'このまま上書き保存'}
            </Button>
          </div>
        </Alert>
      )}

      {/* Twenty CRM 風 2 カラム構成（左: プロフィール・注意 / 右: メモ・履歴） */}
      <div className="grid items-start gap-5 lg:grid-cols-12">
        {/* 左カラム (5/12) */}
        <div className="space-y-5 lg:col-span-5">
          {customer.healthNotes && customer.healthNotes !== '特記なし' && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <div className="space-y-1">
                <AlertTitle>健康・注意事項</AlertTitle>
                <AlertDescription className="whitespace-pre-wrap">
                  {customer.healthNotes}
                </AlertDescription>
              </div>
            </Alert>
          )}

          {/* 基本情報 */}
          <Card className="rounded-xl shadow-none">
            <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-slate-100 px-4 py-3">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <Contact className="h-4 w-4 text-ocean-600" />
                基本情報
              </CardTitle>
              {!editingProfile && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={editingNote || saving}
                  onClick={() => {
                    setEditingProfile(true)
                    setFormError('')
                    setFieldErrors({})
                  }}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>編集</span>
                </Button>
              )}
            </CardHeader>

            <CardContent className="p-4">
              {editingProfile ? (
                <div className="space-y-3">
                  {formError && (
                    <Alert variant="destructive" role="alert">
                      <AlertCircle className="h-4 w-4" />
                      <AlertDescription>{formError}</AlertDescription>
                    </Alert>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <Field label="姓（漢字）" error={fieldErrors.lastName}>
                      <Input
                        disabled={saving}
                        value={form.lastName}
                        onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                        aria-invalid={Boolean(fieldErrors.lastName)}
                      />
                    </Field>
                    <Field label="名（漢字）" error={fieldErrors.firstName}>
                      <Input
                        disabled={saving}
                        value={form.firstName}
                        onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                        aria-invalid={Boolean(fieldErrors.firstName)}
                      />
                    </Field>
                    <Field label="姓（カナ）" error={fieldErrors.lastNameKana}>
                      <Input
                        disabled={saving}
                        value={form.lastNameKana}
                        onChange={(e) => setForm({ ...form, lastNameKana: e.target.value })}
                        placeholder="サトウ"
                        aria-invalid={Boolean(fieldErrors.lastNameKana)}
                      />
                    </Field>
                    <Field label="名（カナ）" error={fieldErrors.firstNameKana}>
                      <Input
                        disabled={saving}
                        value={form.firstNameKana}
                        onChange={(e) => setForm({ ...form, firstNameKana: e.target.value })}
                        placeholder="イチロウ"
                        aria-invalid={Boolean(fieldErrors.firstNameKana)}
                      />
                    </Field>
                  </div>

                  <Field label="電話番号" error={fieldErrors.phone}>
                    <Input
                      disabled={saving}
                      value={form.phone}
                      onChange={(e) => setForm({ ...form, phone: e.target.value })}
                      type="tel"
                      inputMode="tel"
                      placeholder="090-1234-5678"
                      aria-invalid={Boolean(fieldErrors.phone)}
                    />
                  </Field>

                  <Field label="メールアドレス" error={fieldErrors.email}>
                    <Input
                      disabled={saving}
                      value={form.email}
                      onChange={(e) => setForm({ ...form, email: e.target.value })}
                      type="email"
                      inputMode="email"
                      placeholder="guest@example.com"
                      aria-invalid={Boolean(fieldErrors.email)}
                    />
                  </Field>

                  <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-sm font-medium text-slate-700">
                    <input
                      disabled={saving}
                      type="checkbox"
                      checked={form.hasCCard}
                      onChange={(e) => setForm({ ...form, hasCCard: e.target.checked })}
                      className="h-4 w-4 rounded accent-ocean-600"
                    />
                    Cカードあり
                  </label>

                  {form.hasCCard && (
                    <div className="grid grid-cols-2 gap-3">
                      <Field label="Cカード種別" error={fieldErrors.cCardType}>
                        <Select
                          disabled={saving}
                          value={form.cCardType}
                          onChange={(e) => setForm({ ...form, cCardType: e.target.value })}
                          className="w-full"
                          aria-invalid={Boolean(fieldErrors.cCardType)}
                        >
                          <option value="">選択してください</option>
                          {C_CARD_TYPES.map((t) => (
                            <option key={t} value={t}>
                              {t}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="総ダイビング本数" error={fieldErrors.totalDives}>
                        <Input
                          disabled={saving}
                          value={form.totalDives}
                          onChange={(e) => setForm({ ...form, totalDives: e.target.value })}
                          type="number"
                          min={0}
                          aria-invalid={Boolean(fieldErrors.totalDives)}
                        />
                      </Field>
                    </div>
                  )}

                  <Field label="備考・アレルギー" error={fieldErrors.healthNotes}>
                    <Textarea
                      disabled={saving}
                      value={form.healthNotes}
                      onChange={(e) => setForm({ ...form, healthNotes: e.target.value })}
                      rows={3}
                      placeholder="既往歴・食物アレルギー・特記事項など"
                      className="resize-none"
                    />
                  </Field>

                  <div className="flex gap-2 pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={cancelProfileEdit}
                      disabled={saving}
                      className="flex-1"
                    >
                      キャンセル
                    </Button>
                    <Button
                      type="button"
                      onClick={handleSaveProfile}
                      disabled={saving}
                      className="flex-1"
                    >
                      {saving ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Save className="h-4 w-4" />
                      )}
                      <span>{saving ? '保存中…' : '保存'}</span>
                    </Button>
                  </div>
                </div>
              ) : (
                <dl className="divide-y divide-slate-100 text-sm">
                  <div className="flex items-center gap-3 py-2 first:pt-0">
                    <dt className="w-20 shrink-0 text-xs text-slate-500">氏名</dt>
                    <dd className="font-medium text-slate-900">
                      {customer.lastName} {customer.firstName}
                    </dd>
                  </div>
                  <div className="flex items-center gap-3 py-2">
                    <dt className="w-20 shrink-0 text-xs text-slate-500">ふりがな</dt>
                    <dd className="text-slate-700">
                      {customer.lastNameKana} {customer.firstNameKana}
                    </dd>
                  </div>
                  <div className="flex items-center gap-3 py-2">
                    <dt className="w-20 shrink-0 text-xs text-slate-500">電話番号</dt>
                    <dd className="inline-flex items-center gap-1.5 font-mono text-ocean-700">
                      <Phone className="h-3.5 w-3.5 text-slate-400" />
                      <span>{customer.phone}</span>
                    </dd>
                  </div>
                  <div className="flex items-center gap-3 py-2">
                    <dt className="w-20 shrink-0 text-xs text-slate-500">メール</dt>
                    <dd className="inline-flex items-center gap-1.5 text-ocean-700 break-all">
                      {customer.email ? (
                        <>
                          <Mail className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <span>{customer.email}</span>
                        </>
                      ) : (
                        <span className="text-slate-400">未登録</span>
                      )}
                    </dd>
                  </div>
                  <div className="flex items-center gap-3 py-2 last:pb-0">
                    <dt className="w-20 shrink-0 text-xs text-slate-500">最終更新</dt>
                    <dd className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                      <Clock className="h-3.5 w-3.5 text-slate-400" />
                      <span>{formatUpdatedAt(customer.updatedAt)}</span>
                    </dd>
                  </div>
                </dl>
              )}
            </CardContent>
          </Card>
        </div>

        {/* 右カラム (7/12): ガイドメモ + ダイブ履歴 */}
        <div className="space-y-5 lg:col-span-7">
          {/* ガイドメモ */}
          <Card className="rounded-xl shadow-none">
            <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-slate-100 px-4 py-3">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <NotebookPen className="h-4 w-4 text-amber-600" />
                ガイドメモ
              </CardTitle>
              {!editingNote && (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={editingProfile || saving}
                  onClick={() => {
                    setEditingNote(true)
                    setFormError('')
                    setFieldErrors({})
                  }}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>編集</span>
                </Button>
              )}
            </CardHeader>
            <CardContent className="p-4 space-y-3">
              {editingNote ? (
                <>
                  {formError && (
                    <Alert variant="destructive" role="alert">
                      <AlertCircle className="h-4 w-4" />
                      <AlertDescription>{formError}</AlertDescription>
                    </Alert>
                  )}
                  <Textarea
                    disabled={saving}
                    value={guideNote}
                    onChange={(e) => setGuideNote(e.target.value)}
                    rows={5}
                    placeholder="次回ガイド向けのメモを残す..."
                    className="resize-none"
                  />
                  {fieldErrors.guideNotes && (
                    <p className="text-xs text-red-600">{fieldErrors.guideNotes}</p>
                  )}
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setEditingNote(false)
                        setGuideNote(customer.guideNotes)
                        setFieldErrors({})
                      }}
                      disabled={saving}
                      className="flex-1"
                    >
                      キャンセル
                    </Button>
                    <Button
                      type="button"
                      onClick={() => save({ guideNotes: guideNote.trim() })}
                      disabled={saving}
                      className="flex-1"
                    >
                      {saving ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Save className="h-4 w-4" />
                      )}
                      <span>{saving ? '保存中…' : '保存'}</span>
                    </Button>
                  </div>
                </>
              ) : (
                <div className="min-h-[72px] rounded-lg bg-slate-50/80 p-3 text-sm leading-relaxed text-slate-700 whitespace-pre-wrap">
                  {customer.guideNotes || <span className="italic text-slate-400">メモなし</span>}
                </div>
              )}
            </CardContent>
          </Card>

          {/* ダイブ履歴 */}
          <Card className="rounded-xl shadow-none">
            <CardHeader className="flex-row items-center justify-between space-y-0 border-b border-slate-100 px-4 py-3">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <History className="h-4 w-4 text-ocean-600" />
                ダイブ履歴
              </CardTitle>
              {diveHistory.length > 0 && <Badge variant="secondary">{diveHistory.length}件</Badge>}
            </CardHeader>
            <CardContent className="p-4">
              {reservations === null || questionnaireLinks === null ? (
                <div className="space-y-2">
                  <Skeleton className="h-8 w-full" />
                  <Skeleton className="h-8 w-full" />
                </div>
              ) : reservations === 'error' || questionnaireLinks === 'error' ? (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>履歴を取得できませんでした。再読み込みしてください。</AlertDescription>
                </Alert>
              ) : diveHistory.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-400">ダイブ履歴はありません</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {diveHistory.map((h) => (
                    <li
                      key={h.reservationId}
                      className={`flex items-center gap-3 py-2.5 text-sm ${
                        h.cancelled ? 'text-slate-400 line-through' : 'text-slate-700'
                      }`}
                    >
                      <span className="w-24 shrink-0 rounded bg-slate-100 px-2 py-0.5 text-center font-mono text-xs text-slate-600 no-underline">
                        {h.date}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {h.courseName}
                        {h.divePoint && (
                          <span className="text-xs font-normal text-slate-400">
                            {' '}
                            / {h.divePoint}
                          </span>
                        )}
                      </span>
                      <Badge variant={h.cancelled ? 'destructive' : 'outline'} className="shrink-0">
                        {h.statusName}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </AppShell>
  )
}
