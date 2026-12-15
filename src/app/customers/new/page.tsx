'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import Navigation from '@/components/Navigation'
import PermissionGuard from '@/components/PermissionGuard'
import { createCustomer, type DuplicateCustomerCandidate } from '@/lib/api'
import {
  EMPTY_NEW_CUSTOMER,
  NEW_CUSTOMER_FIELDS,
  pickNewCustomerFields,
  validateNewCustomer,
  type NewCustomerFieldErrors,
  type NewCustomerInput,
} from '@/lib/customerCreation'
import { C_CARD_TYPES, GENDER_OPTIONS } from '@/lib/customerValidation'
import { usePostalAddress } from '@/lib/usePostalAddress'
import { usePermission } from '@/lib/authContext'

/** 入力中の値。総本数はいったん文字列で保持する */
type FormState = Omit<NewCustomerInput, 'totalDives'> & { totalDives: string }

const INITIAL_FORM: FormState = { ...EMPTY_NEW_CUSTOMER, totalDives: '' }

const INPUT_CLASS =
  'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500 disabled:bg-gray-50'

function Field({
  id,
  label,
  required,
  error,
  hint,
  children,
}: {
  id: string
  label: string
  required?: boolean
  error?: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs text-gray-500 mb-1">
        {label}
        {required && <span className="text-red-600 ml-1">*</span>}
      </label>
      {children}
      {hint && !error && <p className="text-xs text-gray-400 mt-1">{hint}</p>}
      {error && (
        <p id={`${id}-error`} className="text-xs text-red-600 mt-1">
          {error}
        </p>
      )}
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
      <h2 className="text-sm font-semibold text-gray-700">{title}</h2>
      {children}
    </section>
  )
}

export default function NewCustomerPage() {
  return (
    <PermissionGuard permission="customers.write" title="顧客の登録権限がありません">
      <NewCustomerForm />
    </PermissionGuard>
  )
}

function NewCustomerForm() {
  // 健康情報（既往歴・アレルギー）は問診・健康情報の閲覧権限がある場合だけ入力できる
  const canViewHealth = usePermission('questionnaires.read')
  const router = useRouter()
  const [form, setForm] = useState<FormState>(INITIAL_FORM)
  const [fieldErrors, setFieldErrors] = useState<NewCustomerFieldErrors>({})
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  /** 同一人物の可能性がある既存顧客（サーバーの照合結果） */
  const [duplicates, setDuplicates] = useState<DuplicateCustomerCandidate[] | null>(null)
  const { input: lookupPostalAddress, cancel: cancelPostalLookup, addressLookupFailed } = usePostalAddress((update) => {
    setForm((prev) => ({ ...prev, address: update(prev.address, prev.postalCode) }))
    setDuplicates(null)
  })
  const duplicatesRef = useRef<HTMLDivElement>(null)

  // 重複候補はフォームの下に出るため、表示したら見える位置までスクロールする
  useEffect(() => {
    if (duplicates) duplicatesRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [duplicates])

  function update<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }))
    // 内容を変えたら照合結果は古くなるので、もう一度照合し直す
    setDuplicates(null)
  }

  function inputProps(key: Exclude<keyof FormState, 'hasCCard'>) {
    const error = fieldErrors[key]
    return {
      id: `customer-${key}`,
      disabled: saving,
      value: form[key] as string,
      'aria-invalid': error ? true : undefined,
      'aria-describedby': error ? `customer-${key}-error` : undefined,
      className: INPUT_CLASS,
    }
  }

  /** 送信ボタンはフォームの下にあるため、最初のエラー項目へ移動してエラーを見えるようにする */
  function showErrors(errors: NewCustomerFieldErrors, message: string) {
    setFieldErrors(errors)
    setFormError(message)
    const first = NEW_CUSTOMER_FIELDS.find((field) => errors[field])
    requestAnimationFrame(() => {
      const target = first ? document.getElementById(`customer-${first}`) : null
      if (target) target.focus()
      else window.scrollTo({ top: 0, behavior: 'smooth' })
    })
  }

  async function submit(confirmDuplicate: boolean) {
    // サーバーと同じ関数で先に検証し、明らかな入力ミスは往復せずに指摘する
    const input = pickNewCustomerFields(form as unknown as Record<string, unknown>)
    const errors = validateNewCustomer(input)
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) {
      showErrors(errors, '入力内容を確認してください。')
      return
    }

    setSaving(true)
    setFormError('')
    try {
      const res = await createCustomer(input, { confirmDuplicate })
      switch (res.status) {
        case 'created':
          router.push(`/customers/${res.customer.id}`)
          return
        case 'invalid':
          showErrors(res.fields, res.message)
          break
        case 'duplicate':
          setDuplicates(res.candidates)
          break
        case 'error':
          setFormError(res.message)
          break
      }
    } catch {
      setFormError('通信に失敗しました。入力内容は保持されています。')
    }
    setSaving(false)
  }

  return (
    <div className="min-h-screen">
      <Navigation />
      <main className="max-w-lg mx-auto px-4 py-6 pb-20 md:pb-6 space-y-4">
        <div className="flex items-center gap-3">
          <Link href="/customers" aria-label="顧客台帳へ戻る" className="text-gray-400 hover:text-gray-600">
            ←
          </Link>
          <h1 className="text-xl font-bold text-gray-800">顧客の新規登録</h1>
        </div>

        <p className="text-xs text-gray-500">
          問診票を通さないお客さま（電話予約・紙の問診・既存台帳からの移行など）を台帳に登録します。
          <span className="text-red-600">*</span> は必須です。電話番号かメールアドレスのどちらかを入力してください。
          生年月日とメールアドレスも入れておくと、あとで届いた問診票がこの顧客に自動で紐付きます。
        </p>

        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void submit(false)
          }}
          className="space-y-4"
        >
          {formError && (
            <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {formError}
            </p>
          )}

          <Section title="📇 基本情報">
            <div className="grid grid-cols-2 gap-3">
              <Field id="customer-lastName" label="姓（漢字）" required error={fieldErrors.lastName}>
                <input {...inputProps('lastName')} onChange={(e) => update('lastName', e.target.value)} placeholder="佐藤" autoComplete="family-name" />
              </Field>
              <Field id="customer-firstName" label="名（漢字）" required error={fieldErrors.firstName}>
                <input {...inputProps('firstName')} onChange={(e) => update('firstName', e.target.value)} placeholder="一郎" autoComplete="given-name" />
              </Field>
              <Field id="customer-lastNameKana" label="姓（カナ）" error={fieldErrors.lastNameKana}>
                <input {...inputProps('lastNameKana')} onChange={(e) => update('lastNameKana', e.target.value)} placeholder="サトウ" />
              </Field>
              <Field id="customer-firstNameKana" label="名（カナ）" error={fieldErrors.firstNameKana}>
                <input {...inputProps('firstNameKana')} onChange={(e) => update('firstNameKana', e.target.value)} placeholder="イチロウ" />
              </Field>
              <Field id="customer-birthDate" label="生年月日" error={fieldErrors.birthDate}>
                <input {...inputProps('birthDate')} onChange={(e) => update('birthDate', e.target.value)} type="date" />
              </Field>
              <Field id="customer-gender" label="性別" error={fieldErrors.gender}>
                <select {...inputProps('gender')} onChange={(e) => update('gender', e.target.value as FormState['gender'])}>
                  {GENDER_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </Section>

          <Section title="☎️ 連絡先">
            <Field id="customer-phone" label="電話番号" error={fieldErrors.phone}>
              <input {...inputProps('phone')} onChange={(e) => update('phone', e.target.value)} type="tel" inputMode="tel" placeholder="090-1234-5678" autoComplete="tel" />
            </Field>
            <Field id="customer-email" label="メールアドレス" error={fieldErrors.email}>
              <input {...inputProps('email')} onChange={(e) => update('email', e.target.value)} type="email" inputMode="email" placeholder="guest@example.com" autoComplete="email" />
            </Field>
            <div className="grid grid-cols-3 gap-3">
              <Field id="customer-postalCode" label="郵便番号" error={fieldErrors.postalCode}>
                <input {...inputProps('postalCode')} onChange={(e) => { update('postalCode', e.target.value); lookupPostalAddress(e.target.value) }} inputMode="numeric" placeholder="900-0000" autoComplete="postal-code" />
                {addressLookupFailed && <p role="status" className="mt-1 text-xs text-amber-900">住所を自動入力できませんでした。住所を手入力してください。</p>}
              </Field>
              <div className="col-span-2">
                <Field id="customer-address" label="住所" error={fieldErrors.address}>
                  <input
                    {...inputProps('address')}
                    onChange={(e) => {
                      cancelPostalLookup()
                      update('address', e.target.value)
                    }}
                    placeholder="沖縄県那覇市…"
                    autoComplete="street-address"
                  />
                </Field>
              </div>
            </div>
          </Section>

          <Section title="🚑 緊急連絡先">
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <Field id="customer-emergencyName" label="氏名" error={fieldErrors.emergencyName}>
                  <input {...inputProps('emergencyName')} onChange={(e) => update('emergencyName', e.target.value)} />
                </Field>
              </div>
              <Field id="customer-emergencyRelation" label="続柄" error={fieldErrors.emergencyRelation}>
                <input {...inputProps('emergencyRelation')} onChange={(e) => update('emergencyRelation', e.target.value)} placeholder="妻" />
              </Field>
            </div>
            <Field id="customer-emergencyPhone" label="電話番号" error={fieldErrors.emergencyPhone}>
              <input {...inputProps('emergencyPhone')} onChange={(e) => update('emergencyPhone', e.target.value)} type="tel" inputMode="tel" placeholder="090-1234-5678" />
            </Field>
          </Section>

          <Section title="🎓 スキル・資格">
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                disabled={saving}
                type="checkbox"
                checked={form.hasCCard}
                onChange={(e) => update('hasCCard', e.target.checked)}
                className="w-4 h-4 accent-ocean-600"
              />
              Cカードあり
            </label>
            {form.hasCCard && (
              <div className="grid grid-cols-2 gap-3">
                <Field id="customer-cCardType" label="Cカード種別" required error={fieldErrors.cCardType}>
                  <select {...inputProps('cCardType')} onChange={(e) => update('cCardType', e.target.value)}>
                    <option value="">選択してください</option>
                    {C_CARD_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field id="customer-totalDives" label="総ダイビング本数" error={fieldErrors.totalDives}>
                  <input {...inputProps('totalDives')} onChange={(e) => update('totalDives', e.target.value)} type="number" min={0} inputMode="numeric" />
                </Field>
              </div>
            )}
          </Section>

          <Section title="📝 メモ">
            {canViewHealth && (
              <Field id="customer-healthNotes" label="備考・アレルギー" error={fieldErrors.healthNotes}>
                <textarea {...inputProps('healthNotes')} onChange={(e) => update('healthNotes', e.target.value)} rows={3} placeholder="既往歴・食物アレルギー・特記事項など" className={`${INPUT_CLASS} resize-none`} />
              </Field>
            )}
            <Field id="customer-guideNotes" label="ガイドメモ" error={fieldErrors.guideNotes}>
              <textarea {...inputProps('guideNotes')} onChange={(e) => update('guideNotes', e.target.value)} rows={3} placeholder="次回ガイド向けのメモ" className={`${INPUT_CLASS} resize-none`} />
            </Field>
          </Section>

          {duplicates && (
            <div ref={duplicatesRef} role="alert" className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-3">
              <p className="text-sm font-semibold text-amber-900">
                ⚠️ 同一人物の可能性がある顧客が登録されています
              </p>
              <p className="text-xs text-amber-800">
                同じ人であれば新しく登録せず、既存の顧客を開いて情報を直してください。家族で連絡先を共有しているなど別人の場合は、このまま登録できます。
              </p>
              <ul className="divide-y divide-amber-200 bg-white border border-amber-200 rounded-lg">
                {duplicates.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <p>
                        <span className="font-semibold text-gray-800">{c.lastName} {c.firstName}</span>
                        <span className="text-gray-400 ml-1.5">{c.lastNameKana} {c.firstNameKana}</span>
                      </p>
                      <p className="text-gray-500 truncate">
                        {c.birthDate || '生年月日なし'} · {c.phone || '電話なし'} · {c.email || 'メールなし'}
                      </p>
                      <p className="text-amber-800">{c.reasons}</p>
                    </div>
                    <Link href={`/customers/${c.id}`} className="shrink-0 text-ocean-600 font-medium hover:text-ocean-700">
                      この顧客を開く →
                    </Link>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submit(true)}
                className="w-full bg-amber-700 text-white py-2 rounded-lg text-sm font-medium hover:bg-amber-800 disabled:opacity-50"
              >
                {saving ? '登録中…' : '別人なので新規登録する'}
              </button>
            </div>
          )}

          <div className="flex gap-2">
            <Link
              href="/customers"
              className="flex-1 text-center border border-gray-300 text-gray-700 py-2 rounded-lg text-sm hover:bg-gray-50"
            >
              キャンセル
            </Link>
            <button
              type="submit"
              disabled={saving || duplicates !== null}
              className="flex-1 bg-ocean-600 text-white py-2 rounded-lg text-sm font-medium hover:bg-ocean-700 disabled:opacity-50 transition-colors"
            >
              {saving && !duplicates ? '登録中…' : '登録する'}
            </button>
          </div>
        </form>
      </main>
    </div>
  )
}
