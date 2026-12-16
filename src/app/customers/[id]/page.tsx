'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft, Award, CalendarDays, Contact, Link2, NotebookPen, TriangleAlert } from 'lucide-react'
import AppShell from '@/components/AppShell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import PermissionGuard from '@/components/PermissionGuard'
import CustomerPrivacyRequestsCard from '@/components/CustomerPrivacyRequestsCard'
import { useAuth, usePermission } from '@/lib/authContext'
import { fetchCustomers, fetchQuestionnaireReservationLinks, fetchReservations, mergeCustomers, patchCustomer } from '@/lib/api'
import { matchesCustomer } from '@/lib/customerSearch'
import { buildDiveHistory } from '@/lib/diveHistory'
import { changedCustomerFields } from '@/lib/customerEdit'
import { MSG } from '@/lib/messages'
import {
  C_CARD_TYPES,
  GENDER_OPTIONS,
  findDuplicateEmailCustomers,
  genderLabel,
  normalizeBirthDateInput,
  normalizePostalCode,
  validateCustomerUpdate,
  type CustomerFieldErrors,
  type CustomerGender,
} from '@/lib/customerValidation'
import { formatCCardSummary, formatLastDiveSummary, formatTotalDives } from '@/lib/diveLevel'
import type { Customer, QuestionnaireReservationLink, Reservation } from '@/types'
import { usePostalAddress } from '@/lib/usePostalAddress'

/** 編集フォームの入力値（数値もいったん文字列で保持する） */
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
  birthDate: string
  gender: CustomerGender
  postalCode: string
  address: string
  emergencyName: string
  emergencyRelation: string
  emergencyPhone: string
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
    // 旧データの「1990/1/1」なども日付入力欄に出せる形にそろえる
    birthDate: normalizeBirthDateInput(c.birthDate ?? ''),
    gender: GENDER_OPTIONS.some((o) => o.value === c.gender) ? (c.gender as CustomerGender) : 'undisclosed',
    postalCode: c.postalCode ?? '',
    address: c.address ?? '',
    emergencyName: c.emergencyName ?? '',
    emergencyRelation: c.emergencyRelation ?? '',
    emergencyPhone: c.emergencyPhone ?? '',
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
    // Cカードなしにした場合は種別が残らないよう空にする
    cCardType: f.hasCCard ? f.cCardType : '',
    totalDives: f.totalDives.trim() === '' ? null : Number(f.totalDives),
    healthNotes: f.healthNotes.trim(),
    birthDate: normalizeBirthDateInput(f.birthDate),
    gender: f.gender,
    postalCode: normalizePostalCode(f.postalCode),
    address: f.address.trim(),
    emergencyName: f.emergencyName.trim(),
    emergencyRelation: f.emergencyRelation.trim(),
    emergencyPhone: f.emergencyPhone.trim(),
  }
}

/** 最終更新日時（ISO）を画面表示用に整形 */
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

const INPUT_CLASS =
  'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500'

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
      <label className="block text-xs text-gray-500 mb-1">{label}</label>
      {children}
      {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
    </div>
  )
}

export default function CustomerDetailPage() {
  return (
    <PermissionGuard permission="customers.read" title="顧客台帳の閲覧権限がありません">
      <CustomerDetailContent />
    </PermissionGuard>
  )
}

function CustomerDetailContent() {
  const { id } = useParams<{ id: string }>()
  const user = useAuth()
  const canWriteCustomers = usePermission('customers.write')
  // 健康情報（病歴・服薬・アレルギー）は問診・健康情報の閲覧権限がある場合だけ表示・編集する
  const canViewHealth = usePermission('questionnaires.read')
  const router = useRouter()
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [allCustomers, setAllCustomers] = useState<Customer[]>([])
  /** ダイブ履歴用。null=読み込み中、'error'=取得失敗 */
  const [reservations, setReservations] = useState<Reservation[] | 'error' | null>(null)
  const [questionnaireLinks, setQuestionnaireLinks] = useState<QuestionnaireReservationLink[] | 'error' | null>(null)

  // 編集状態
  const [editingProfile, setEditingProfile] = useState(false)
  const [form, setForm] = useState<ProfileForm | null>(null)
  const { input: lookupPostalAddress, cancel: cancelPostalLookup, addressLookupFailed } = usePostalAddress((update) =>
    setForm((f) => (f ? { ...f, address: update(f.address, f.postalCode) } : f)),
  )
  const [editingNote, setEditingNote] = useState(false)
  const [guideNote, setGuideNote] = useState('')

  // 保存結果の表示
  const [saving, setSaving] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<CustomerFieldErrors>({})
  const [formError, setFormError] = useState('')
  const [toast, setToast] = useState('')
  /** 重複顧客の統合UI（Issue #106） */
  const [mergeOpen, setMergeOpen] = useState(false)
  const [mergeSearch, setMergeSearch] = useState('')
  const [mergeSourceId, setMergeSourceId] = useState('')
  const [merging, setMerging] = useState(false)
  const [mergeError, setMergeError] = useState('')
  /** 更新競合（MSG-20）。再送する差分を保持して「上書き保存」に備える */
  const [conflict, setConflict] = useState<{
    delta: Partial<Customer>
    latest: Customer
  } | null>(null)

  const applyCustomer = useCallback((c: Customer) => {
    cancelPostalLookup()
    setCustomer(c)
    setForm(toForm(c))
    setGuideNote(c.guideNotes)
  }, [cancelPostalLookup])

  const loadAll = useCallback(() => {
    fetchCustomers({ includeMerged: true }).then((data) => {
      setAllCustomers(data)
      const c = data.find((x) => x.id === id)
      if (!c) {
        router.push('/customers')
        return
      }
      applyCustomer(c)
    })
    fetchReservations({ fresh: true })
      .then(setReservations)
      .catch(() => setReservations('error'))
    if (id) {
      fetchQuestionnaireReservationLinks(id)
        .then(setQuestionnaireLinks)
        .catch(() => setQuestionnaireLinks('error'))
    }
  }, [id, router, applyCustomer])

  useEffect(() => {
    if (user === undefined) return
    if (!user) {
      router.push('/login')
      return
    }
    loadAll()
  }, [user, router, loadAll])

  const duplicateEmailCustomers = useMemo(
    () =>
      customer && form
        ? findDuplicateEmailCustomers(form.email, customer.id, allCustomers)
        : [],
    [customer, form, allCustomers]
  )

  const diveHistory = useMemo(
    () =>
      customer && Array.isArray(reservations) && Array.isArray(questionnaireLinks)
        ? buildDiveHistory(customer.id, reservations, questionnaireLinks)
        : [],
    [customer, reservations, questionnaireLinks]
  )

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3000)
    return () => clearTimeout(t)
  }, [toast])

  /** 差分を保存する。バリデーションエラー・更新競合は画面に出し分ける */
  async function save(
    delta: Partial<Customer>,
    options: { force?: boolean } = {}
  ) {
    if (!customer) return
    setSaving(true)
    setFormError('')

    try {
      const res = await patchCustomer(customer.id, delta, {
        expectedUpdatedAt: customer.updatedAt ?? '',
        force: options.force,
      })

      switch (res.status) {
        case 'ok':
          applyCustomer(res.customer)
          setFieldErrors({})
          setConflict(null)
          setEditingProfile(false)
          setEditingNote(false)
          setToast(res.message || MSG.SAVED)
          break
        case 'invalid':
          setFieldErrors(res.fields)
          setFormError(res.message)
          break
        case 'conflict':
          setConflict({ delta, latest: res.customer })
          break
        case 'error':
          setFormError(res.message)
          break
      }
    } catch {
      setFormError('通信に失敗しました。入力内容は保持されています。')
    } finally {
      setSaving(false)
    }
  }

  function handleSaveProfile() {
    if (!customer || !form) return
    const delta = changedCustomerFields(
      toValues(toForm(customer)),
      toValues(form)
    )
    if (Object.keys(delta).length === 0) {
      cancelPostalLookup()
      setEditingProfile(false)
      return
    }
    // サーバーと同じ関数で先に検証し、明らかな入力ミスは往復せずに指摘する
    const errors = validateCustomerUpdate(delta, customer)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) {
      setFormError('入力内容を確認してください。')
      return
    }
    save(delta)
  }

  function cancelProfileEdit() {
    cancelPostalLookup()
    if (customer) setForm(toForm(customer))
    setEditingProfile(false)
    setFieldErrors({})
    setFormError('')
    setConflict(null)
  }

  const mergeSource = useMemo(
    () => allCustomers.find((c) => c.id === mergeSourceId && !c.mergedIntoCustomerId) ?? null,
    [allCustomers, mergeSourceId]
  )

  const mergeCandidates = useMemo(
    () =>
      customer
        ? allCustomers
            .filter((c) => c.id !== customer.id && !c.mergedIntoCustomerId && matchesCustomer(c, mergeSearch))
            .slice(0, 20)
        : [],
    [allCustomers, customer, mergeSearch]
  )

  async function handleMerge() {
    if (!customer || !mergeSource) return
    setMerging(true)
    setMergeError('')
    try {
      const res = await mergeCustomers(customer.id, mergeSource.id)
      applyCustomer(res.target)
      setMergeOpen(false)
      setMergeSourceId('')
      setMergeSearch('')
      setToast(`${mergeSource.id} を ${customer.id} に統合しました（問診 ${res.movedQuestionnaires}件・予約 ${res.movedReservations}件を移行）。`)
      loadAll()
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : '顧客の統合に失敗しました。')
    } finally {
      setMerging(false)
    }
  }

  /** 競合時に最新の内容を読み込み直す（編集中の内容は破棄） */
  function reloadLatest() {
    if (!conflict) return
    applyCustomer(conflict.latest)
    setConflict(null)
    setFormError('')
    setFieldErrors({})
  }

  if (!customer || !form) {
    return (
      <AppShell title="顧客詳細">
        <div aria-busy="true" aria-label="顧客情報を読み込み中">
          <Skeleton className="mb-5 h-28 rounded-xl" />
          <div className="grid gap-5 lg:grid-cols-2">
            <Skeleton className="h-72 rounded-xl" />
            <Skeleton className="h-72 rounded-xl" />
          </div>
        </div>
      </AppShell>
    )
  }

  return (
    <AppShell
      title="顧客詳細"
      actions={
        <Button type="button" variant="outline" size="sm" onClick={() => router.back()}>
          <ArrowLeft className="h-3.5 w-3.5" />
          戻る
        </Button>
      }
    >
      <Card>
        <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex min-w-0 items-center gap-3.5">
            <div aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-ocean-600 text-lg font-bold text-white">
              {customer.lastName.slice(0, 1)}
            </div>
            <div className="min-w-0 break-words">
              <h2 className="text-lg font-bold text-slate-900">
                {customer.lastName} {customer.firstName}
              </h2>
              <p className="text-xs text-slate-500">
                {customer.lastNameKana} {customer.firstNameKana}
              </p>
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-4 border-t border-slate-100 pt-3 sm:shrink-0 sm:border-t-0 sm:pt-0 sm:text-right">
            <div>
              <dt className="text-xs text-slate-500">来店回数</dt>
              <dd className="text-sm font-semibold text-slate-900">{customer.visitCount}回</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">最終来店</dt>
              <dd className="text-sm font-semibold text-slate-900">{customer.lastVisit || '受付実績なし'}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">総本数</dt>
              <dd className="text-sm font-semibold text-slate-900">
                {customer.totalDives != null ? `${customer.totalDives}本` : '未記録'}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      {customer.mergedIntoCustomerId && (
        <div role="alert" className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-1.5 text-sm text-amber-900">
          <p className="font-semibold">
            この顧客は統合済み（無効）です
          </p>
          <p className="text-xs">
            統合先：{' '}
            <Link href={`/customers/${customer.mergedIntoCustomerId}`} className="underline font-semibold text-amber-950">
              {customer.mergedIntoCustomerId} を開く →
            </Link>
          </p>
          {(customer.mergedAt || customer.mergedBy) && (
            <p className="text-xs text-amber-800">
              統合記録：{customer.mergedAt ? formatUpdatedAt(customer.mergedAt) : '—'}
              {customer.mergedBy ? ` / 実行者: ${customer.mergedBy}` : ''}
            </p>
          )}
        </div>
      )}

      {/* 更新競合（MSG-20）：後勝ちで上書きするか、最新を読み込むか選ぶ */}
      {conflict && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-3">
          <p className="text-sm text-amber-800">⚠️ {MSG.CONFLICT}</p>
          <p className="text-xs text-amber-700">
            最新の更新日時：{formatUpdatedAt(conflict.latest.updatedAt)}
          </p>
          <div className="flex gap-2">
            <button
              onClick={reloadLatest}
              disabled={saving}
              className="flex-1 border border-amber-400 text-amber-800 py-2 rounded-lg text-sm hover:bg-amber-100 disabled:opacity-50"
            >
              最新の内容を読み込む
            </button>
            <button
              onClick={() => save(conflict.delta, { force: true })}
              disabled={saving}
              className="flex-1 bg-amber-600 text-white py-2 rounded-lg text-sm font-medium hover:bg-amber-700 disabled:opacity-50"
            >
              {saving ? '保存中…' : 'このまま上書き保存'}
            </button>
          </div>
        </div>
      )}

      {canViewHealth && customer.healthNotes && customer.healthNotes !== '特記なし' && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-700">
          <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold">
            <TriangleAlert className="h-4 w-4" /> 健康・注意事項
          </h2>
          <p className="whitespace-pre-wrap break-words text-sm">{customer.healthNotes}</p>
        </div>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="min-w-0 space-y-5">
          {/* 基本情報（表示／編集） */}
          <Card className="space-y-3 p-4">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <Contact className="h-4 w-4 text-ocean-600" /> 基本情報
              </h2>
              {canWriteCustomers && !customer.mergedIntoCustomerId && !editingProfile && (
                <button
                  disabled={editingNote || saving}
                  onClick={() => {
                    cancelPostalLookup()
                    setEditingProfile(true)
                    setFormError('')
                    setFieldErrors({})
                  }}
                  className="text-xs text-ocean-600 hover:text-ocean-700 font-medium"
                >
                  編集
                </button>
              )}
            </div>

            {editingProfile ? (
              <div className="space-y-3">
                {formError && (
                  <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                    {formError}
                  </p>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <Field label="姓（漢字）" error={fieldErrors.lastName}>
                    <input
                      disabled={saving}
                      value={form.lastName}
                      onChange={(e) =>
                        setForm({ ...form, lastName: e.target.value })
                      }
                      className={INPUT_CLASS}
                    />
                  </Field>
                  <Field label="名（漢字）" error={fieldErrors.firstName}>
                    <input
                      disabled={saving}
                      value={form.firstName}
                      onChange={(e) =>
                        setForm({ ...form, firstName: e.target.value })
                      }
                      className={INPUT_CLASS}
                    />
                  </Field>
                  <Field label="姓（カナ）" error={fieldErrors.lastNameKana}>
                    <input
                      disabled={saving}
                      value={form.lastNameKana}
                      onChange={(e) =>
                        setForm({ ...form, lastNameKana: e.target.value })
                      }
                      className={INPUT_CLASS}
                      placeholder="サトウ"
                    />
                  </Field>
                  <Field label="名（カナ）" error={fieldErrors.firstNameKana}>
                    <input
                      disabled={saving}
                      value={form.firstNameKana}
                      onChange={(e) =>
                        setForm({ ...form, firstNameKana: e.target.value })
                      }
                      className={INPUT_CLASS}
                      placeholder="イチロウ"
                    />
                  </Field>
                  <Field label="生年月日" error={fieldErrors.birthDate}>
                    <input
                      disabled={saving}
                      type="date"
                      value={form.birthDate}
                      onChange={(e) => setForm({ ...form, birthDate: e.target.value })}
                      className={INPUT_CLASS}
                    />
                  </Field>
                  <Field label="性別" error={fieldErrors.gender}>
                    <select
                      disabled={saving}
                      value={form.gender}
                      onChange={(e) => setForm({ ...form, gender: e.target.value as CustomerGender })}
                      className={INPUT_CLASS}
                    >
                      {GENDER_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>

                <Field label="電話番号" error={fieldErrors.phone}>
                  <input
                    disabled={saving}
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    type="tel"
                    inputMode="tel"
                    className={INPUT_CLASS}
                    placeholder="090-1234-5678"
                  />
                </Field>

                <Field label="メールアドレス" error={fieldErrors.email}>
                  <input
                    disabled={saving}
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    type="email"
                    inputMode="email"
                    className={INPUT_CLASS}
                    placeholder="guest@example.com"
                  />
                  {!fieldErrors.email && duplicateEmailCustomers.length > 0 && (
                    <p role="status" className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-1.5">
                      ⚠️ {duplicateEmailCustomers.map((c) => `${c.id}（${c.lastName} ${c.firstName}）`).join('・')} と同じメールアドレスです。家族の共有メールなど別人の場合はこのまま保存できます。
                    </p>
                  )}
                </Field>

                <div className="grid grid-cols-3 gap-3">
                  <Field label="郵便番号" error={fieldErrors.postalCode}>
                    <input
                      disabled={saving}
                      value={form.postalCode}
                      onChange={(e) => {
                        const postalCode = e.target.value
                        setForm((current) => current ? { ...current, postalCode } : current)
                        lookupPostalAddress(postalCode)
                      }}
                      inputMode="numeric"
                      className={INPUT_CLASS}
                      placeholder="900-0000"
                    />
                    {addressLookupFailed && <p role="status" className="mt-1 text-xs text-amber-900">住所を自動入力できませんでした。住所を手入力してください。</p>}
                  </Field>
                  <div className="col-span-2">
                    <Field label="住所" error={fieldErrors.address}>
                      <input
                        disabled={saving}
                        value={form.address}
                        onChange={(e) => {
                          const address = e.target.value
                          cancelPostalLookup()
                          setForm((current) => current ? { ...current, address } : current)
                        }}
                        className={INPUT_CLASS}
                      />
                    </Field>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <Field label="緊急連絡先氏名" error={fieldErrors.emergencyName}>
                      <input
                        disabled={saving}
                        value={form.emergencyName}
                        onChange={(e) => setForm({ ...form, emergencyName: e.target.value })}
                        className={INPUT_CLASS}
                      />
                    </Field>
                  </div>
                  <Field label="続柄" error={fieldErrors.emergencyRelation}>
                    <input
                      disabled={saving}
                      value={form.emergencyRelation}
                      onChange={(e) => setForm({ ...form, emergencyRelation: e.target.value })}
                      className={INPUT_CLASS}
                    />
                  </Field>
                </div>
                <Field label="緊急連絡先電話番号" error={fieldErrors.emergencyPhone}>
                  <input
                    disabled={saving}
                    value={form.emergencyPhone}
                    onChange={(e) => setForm({ ...form, emergencyPhone: e.target.value })}
                    type="tel"
                    inputMode="tel"
                    className={INPUT_CLASS}
                    placeholder="090-1234-5678"
                  />
                </Field>

                <label className="flex items-center gap-2 text-sm text-gray-700">
                  <input
                    disabled={saving}
                    type="checkbox"
                    checked={form.hasCCard}
                    onChange={(e) =>
                      setForm({ ...form, hasCCard: e.target.checked })
                    }
                    className="w-4 h-4 accent-ocean-600"
                  />
                  Cカードあり
                </label>

                {form.hasCCard && (
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Cカード種別" error={fieldErrors.cCardType}>
                      <select
                        disabled={saving}
                        value={form.cCardType}
                        onChange={(e) =>
                          setForm({ ...form, cCardType: e.target.value })
                        }
                        className={INPUT_CLASS}
                      >
                        <option value="">選択してください</option>
                        {C_CARD_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field
                      label="総ダイビング本数"
                      error={fieldErrors.totalDives}
                    >
                      <input
                        disabled={saving}
                        value={form.totalDives}
                        onChange={(e) =>
                          setForm({ ...form, totalDives: e.target.value })
                        }
                        type="number"
                        min={0}
                        className={INPUT_CLASS}
                      />
                    </Field>
                  </div>
                )}

                {canViewHealth && (
                  <Field label="備考・アレルギー" error={fieldErrors.healthNotes}>
                    <textarea
                      disabled={saving}
                      value={form.healthNotes}
                      onChange={(e) =>
                        setForm({ ...form, healthNotes: e.target.value })
                      }
                      rows={3}
                      placeholder="既往歴・食物アレルギー・特記事項など"
                      className={`${INPUT_CLASS} resize-none`}
                    />
                  </Field>
                )}

                <div className="flex gap-2 pt-1">
                  <button
                    onClick={cancelProfileEdit}
                    disabled={saving}
                    className="flex-1 border border-gray-300 text-gray-700 py-2 rounded-lg text-sm hover:bg-gray-50 disabled:opacity-50"
                  >
                    キャンセル
                  </button>
                  <button
                    onClick={handleSaveProfile}
                    disabled={saving}
                    className="flex-1 bg-ocean-600 text-white py-2 rounded-lg text-sm font-medium hover:bg-ocean-700 disabled:opacity-50 transition-colors"
                  >
                    {saving ? '保存中…' : '保存'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500 w-24 shrink-0">
                    氏名
                  </span>
                  <span className="text-sm text-gray-800">
                    {customer.lastName} {customer.firstName}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500 w-24 shrink-0">
                    ふりがな
                  </span>
                  <span className="text-sm text-gray-800">
                    {customer.lastNameKana} {customer.firstNameKana}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500 w-24 shrink-0">
                    電話番号
                  </span>
                  <span className="text-sm font-mono text-ocean-600">
                    {customer.phone}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500 w-24 shrink-0">
                    メール
                  </span>
                  <span className="text-sm text-ocean-600">
                    {customer.email || (
                      <span className="text-gray-400">未登録</span>
                    )}
                  </span>
                </div>
                {[
                  ['生年月日', customer.birthDate],
                  ['性別', customer.gender && customer.gender !== 'undisclosed' ? genderLabel(customer.gender) : ''],
                  ['住所', [customer.postalCode && `〒${customer.postalCode}`, customer.address].filter(Boolean).join(' ')],
                  [
                    '緊急連絡先',
                    [
                      customer.emergencyName,
                      customer.emergencyRelation && `（${customer.emergencyRelation}）`,
                      customer.emergencyPhone && ` ${customer.emergencyPhone}`,
                    ].filter(Boolean).join(''),
                  ],
                ].map(([label, value]) => (
                  <div key={label} className="flex items-start gap-2">
                    <span className="text-xs text-gray-500 w-24 shrink-0 pt-0.5">{label}</span>
                    <span className="text-sm text-gray-800 break-all">
                      {value || <span className="text-gray-400">未登録</span>}
                    </span>
                  </div>
                ))}
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-500 w-24 shrink-0">
                    最終更新
                  </span>
                  <span className="text-xs text-gray-500">
                    {formatUpdatedAt(customer.updatedAt)}
                  </span>
                </div>
              </div>
            )}
          </Card>

          <Card className="p-4">
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-800">
              <Award className="h-4 w-4 text-ocean-600" /> スキル・資格（ダイブレベル）
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={customer.hasCCard ? 'teal' : 'outline'}>
                {formatCCardSummary(customer)}
              </Badge>
              <span className="text-sm text-gray-700 font-medium">
                経験本数（総本数） {formatTotalDives(customer.totalDives)}
              </span>
              {(customer.lastDivePeriod || customer.lastDiveDate) && (
                <span className="text-xs text-gray-500">
                  最終ダイブ：{formatLastDiveSummary(customer)}
                </span>
              )}
            </div>
          </Card>
        </div>

        <div className="min-w-0 space-y-5">
          <Card className="p-4">
            <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-800">
              <CalendarDays className="h-4 w-4 text-ocean-600" /> ダイブ履歴
            </h2>
            {reservations === null || questionnaireLinks === null ? (
              <p className="text-sm text-gray-400">読み込み中…</p>
            ) : reservations === 'error' || questionnaireLinks === 'error' ? (
              <p className="text-sm text-red-600">
                履歴を取得できませんでした。再読み込みしてください。
              </p>
            ) : diveHistory.length === 0 ? (
              <p className="text-sm text-gray-400">ダイブ履歴はありません</p>
            ) : (
              <ul className="divide-y divide-gray-100">
                {diveHistory.map((h) => (
                  <li
                    key={h.reservationId}
                    className={`flex items-center gap-3 py-2 text-sm ${
                      h.cancelled ? 'text-gray-400' : 'text-gray-700'
                    }`}
                  >
                    <span className="font-mono w-24 shrink-0">{h.date}</span>
                    <span className="flex-1 min-w-0 truncate">
                      {h.courseName}
                      {h.divePoint && (
                        <span className="text-xs text-gray-400">
                          {' '}
                          / {h.divePoint}
                        </span>
                      )}
                    </span>
                    <span className="text-xs shrink-0">{h.statusName}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card className="space-y-3 p-4">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                <NotebookPen className="h-4 w-4 text-ocean-600" /> ガイドメモ
              </h2>
              {canWriteCustomers && !customer.mergedIntoCustomerId && !editingNote && (
                <button
                  disabled={editingProfile || saving}
                  onClick={() => {
                    setEditingNote(true)
                    setFormError('')
                    setFieldErrors({})
                  }}
                  className="text-xs text-ocean-600 hover:text-ocean-700 font-medium disabled:opacity-40"
                >
                  編集
                </button>
              )}
            </div>
            {editingNote ? (
              <>
                {formError && (
                  <p role="alert" className="text-red-600">
                    {formError}
                  </p>
                )}
                <textarea
                  disabled={saving}
                  value={guideNote}
                  onChange={(e) => setGuideNote(e.target.value)}
                  rows={5}
                  placeholder="次回ガイド向けのメモを残す..."
                  className={`${INPUT_CLASS} resize-none`}
                />
                {fieldErrors.guideNotes && (
                  <p className="text-xs text-red-600">{fieldErrors.guideNotes}</p>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      setEditingNote(false)
                      setGuideNote(customer.guideNotes)
                      setFieldErrors({})
                    }}
                    disabled={saving}
                    className="flex-1 border border-gray-300 text-gray-700 py-2 rounded-lg text-sm hover:bg-gray-50 disabled:opacity-50"
                  >
                    キャンセル
                  </button>
                  <button
                    onClick={() => save({ guideNotes: guideNote.trim() })}
                    disabled={saving}
                    className="flex-1 bg-ocean-600 text-white py-2 rounded-lg text-sm font-medium hover:bg-ocean-700 disabled:opacity-50 transition-colors"
                  >
                    {saving ? '保存中…' : '保存'}
                  </button>
                </div>
              </>
            ) : (
              <p className="text-sm text-gray-600 whitespace-pre-wrap min-h-[60px]">
                {customer.guideNotes || (
                  <span className="text-gray-400 italic">メモなし</span>
                )}
              </p>
            )}
          </Card>
        </div>
      </div>

      {canWriteCustomers && !customer.mergedIntoCustomerId && (
        <Card className="space-y-3 p-4">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800">
              <Link2 className="h-4 w-4 text-ocean-600" /> 重複した顧客を統合
            </h2>
            <button
              type="button"
              disabled={merging}
              onClick={() => {
                setMergeOpen((prev) => !prev)
                setMergeError('')
                if (!mergeOpen) setMergeSearch(customer.lastName)
              }}
              className="text-xs text-ocean-600 hover:text-ocean-700 font-medium"
            >
              {mergeOpen ? '閉じる' : '統合元を選ぶ'}
            </button>
          </div>
          <p className="text-xs text-gray-500">
            同一人物の重複レコードがある場合、もう一方の顧客（統合元）の問診・予約・来店履歴・ガイドメモをこの顧客（{customer.id}）へまとめ、統合元を無効化します。
          </p>
          {mergeOpen && (
            <div className="space-y-3 pt-1">
              <input
                type="text"
                value={mergeSearch}
                onChange={(e) => setMergeSearch(e.target.value)}
                placeholder="統合元の顧客を氏名・カナ・電話番号・メール・IDで検索"
                className={INPUT_CLASS}
              />
              {!mergeSource ? (
                <div className="max-h-48 overflow-y-auto divide-y divide-gray-100 border border-gray-200 rounded-lg">
                  {mergeCandidates.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setMergeSourceId(c.id)
                        setMergeError('')
                      }}
                      className="w-full text-left px-3 py-2 text-xs hover:bg-ocean-50 flex items-center justify-between gap-2"
                    >
                      <div>
                        <span className="font-mono text-gray-500 mr-1.5">{c.id}</span>
                        <span className="font-semibold text-gray-800">{c.lastName} {c.firstName}</span>
                        <span className="text-gray-400 ml-1.5">{c.birthDate || '生年月日なし'} · {c.phone}</span>
                      </div>
                      <span className="text-ocean-600 shrink-0">比較する →</span>
                    </button>
                  ))}
                  {mergeCandidates.length === 0 && (
                    <p className="text-xs text-gray-400 text-center py-4">該当する顧客が見つかりません</p>
                  )}
                </div>
              ) : (
                <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-semibold text-amber-950">
                      統合内容の確認（この操作は取り消せません）
                    </p>
                    <button
                      type="button"
                      disabled={merging}
                      onClick={() => setMergeSourceId('')}
                      className="text-xs text-amber-800 underline"
                    >
                      統合元を選び直す
                    </button>
                  </div>
                  <div className="overflow-x-auto bg-white rounded-lg border border-amber-200">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-gray-50 text-gray-500 border-b">
                        <tr>
                          <th className="px-2 py-1.5">項目</th>
                          <th className="px-2 py-1.5">残す顧客（{customer.id}）</th>
                          <th className="px-2 py-1.5">統合元（{mergeSource.id}・無効化）</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {[
                          ['氏名', `${customer.lastName} ${customer.firstName}`, `${mergeSource.lastName} ${mergeSource.firstName}`],
                          ['カナ', `${customer.lastNameKana} ${customer.firstNameKana}`, `${mergeSource.lastNameKana} ${mergeSource.firstNameKana}`],
                          ['生年月日', customer.birthDate || '—', mergeSource.birthDate || '—'],
                          ['電話番号', customer.phone || '—', mergeSource.phone || '—'],
                          ['メール', customer.email || '—', mergeSource.email || '—'],
                          ['来店回数', `${customer.visitCount}回`, `${mergeSource.visitCount}回`],
                          ['最終来店', customer.lastVisit || '—', mergeSource.lastVisit || '—'],
                          ['Cカード', customer.hasCCard ? customer.cCardType : 'なし', mergeSource.hasCCard ? mergeSource.cCardType : 'なし'],
                          ['ガイドメモ', customer.guideNotes || '（なし）', mergeSource.guideNotes || '（なし）'],
                        ].map(([label, keepVal, srcVal]) => (
                          <tr key={label} className={keepVal !== srcVal ? 'bg-amber-50/40' : ''}>
                            <td className="px-2 py-1.5 text-gray-500 whitespace-nowrap">{label}</td>
                            <td className="px-2 py-1.5 text-gray-800 break-all">{keepVal}</td>
                            <td className="px-2 py-1.5 text-gray-700 break-all">{srcVal}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-xs text-amber-900">
                    ・統合元（{mergeSource.id}）の問診票・予約・来店履歴は {customer.id} へ付け替え、来店回数・最終来店日を再計算します。<br />
                    ・ガイドメモは両方の内容を結合して残します。<br />
                    ・統合元は削除せず「統合済み」として無効化し、一覧や照合候補から除外されます。
                  </p>
                  {mergeError && <p role="alert" className="text-xs text-red-700">{mergeError}</p>}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={merging}
                      onClick={() => setMergeSourceId('')}
                      className="flex-1 border border-gray-300 bg-white text-gray-700 py-2 rounded-lg text-xs hover:bg-gray-50 disabled:opacity-50"
                    >
                      キャンセル
                    </button>
                    <button
                      type="button"
                      disabled={merging}
                      onClick={() => void handleMerge()}
                      className="flex-1 bg-amber-700 text-white py-2 rounded-lg text-xs font-medium hover:bg-amber-800 disabled:opacity-50"
                    >
                      {merging ? '統合中…' : `${mergeSource.id} を統合して無効化する`}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </Card>
      )}
      <CustomerPrivacyRequestsCard
        customer={customer}
        canWrite={canWriteCustomers}
        onUpdated={setCustomer}
      />

      {/* MSG-13 保存完了 */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 bg-gray-900 text-white text-sm px-4 py-2.5 rounded-lg shadow-lg z-50"
        >
          ✅ {toast}
        </div>
      )}
    </AppShell>
  )
}
