'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePermission } from '@/lib/authContext'
import { fetchCustomers, fetchQuestionnaireById, reassignQuestionnaireCustomer } from '@/lib/api'
import { describeReasons, findCustomerCandidates, PENDING_NEW_CUSTOMER_NOTE } from '@/lib/customerMatching'
import type { Customer, QuestionnaireData } from '@/types'

/** 新規顧客の登録が途中で止まった問診（仮の顧客IDだけ記録済み）。続きから登録し直せる */
function isPendingNewCustomer(questionnaire: QuestionnaireData): boolean {
  return Boolean(questionnaire.staffReviewNotes?.startsWith(PENDING_NEW_CUSTOMER_NOTE))
}

/** 反映先の初期選択。登録途中の仮IDは台帳にまだ存在しないため選ばない */
function initialCustomerId(questionnaire: QuestionnaireData): string {
  return isPendingNewCustomer(questionnaire) ? '' : questionnaire.customerId ?? ''
}

/**
 * 問診票の本人確認（顧客台帳への反映・新規顧客登録）と、誤って紐付けた顧客の付け替え（#107）。
 * 問診票が切り替わったときに状態を初期化するため、呼び出し側で key={questionnaire.id} を付けること。
 */
export default function QuestionnaireIdentityReview({
  questionnaire: result,
  onUpdated,
}: {
  questionnaire: QuestionnaireData
  onUpdated: (questionnaire: QuestionnaireData) => void
}) {
  const canWriteQuestionnaires = usePermission('questionnaires.write')
  const canWriteCustomers = usePermission('customers.write')
  // 本人確認（台帳への反映・新規登録）と付け替えは、サーバー側でも両方の権限を求める
  const canReassignCustomer = canWriteQuestionnaires && canWriteCustomers
  const canResolveIdentity = canReassignCustomer
  const [customers, setCustomers] = useState<Customer[]>([])
  const [selectedCustomerId, setSelectedCustomerId] = useState(() => initialCustomerId(result))
  const [customerLoadError, setCustomerLoadError] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolveError, setResolveError] = useState('')
  const [reassignOpen, setReassignOpen] = useState(false)
  const [reassignCustomerId, setReassignCustomerId] = useState('')
  const [reassigning, setReassigning] = useState(false)
  const [reassignError, setReassignError] = useState('')
  const [reassignNotice, setReassignNotice] = useState<{ previousCustomerId: string; warning: string } | null>(null)

  function loadCustomers() {
    void fetchCustomers().then(setCustomers).catch(() => setCustomerLoadError(true))
  }

  // 本人確認が要対応の問診では、反映先の候補を出すため顧客一覧を読む（反映できる役職だけ）
  const needsReview = result.staffReviewStatus === '要対応' && canResolveIdentity
  useEffect(() => {
    if (!needsReview) return
    let active = true
    fetchCustomers()
      .then((data) => { if (active) setCustomers(data) })
      .catch(() => { if (active) setCustomerLoadError(true) })
    return () => { active = false }
  }, [needsReview])

  async function submitResolution(body: { customerId: string } | { createCustomer: true }) {
    setResolving(true)
    setResolveError('')
    try {
      const response = await fetch('/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: result.id, ...body }),
      })
      const data = await response.json() as { error?: string; questionnaire?: QuestionnaireData }
      if (!response.ok) throw new Error(data.error ?? '顧客台帳への反映に失敗しました。')
      const updated = data.questionnaire ?? await fetchQuestionnaireById(result.id)
      setSelectedCustomerId(initialCustomerId(updated))
      onUpdated(updated)
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : '顧客台帳への反映に失敗しました。')
    } finally {
      setResolving(false)
    }
  }

  async function resolveExistingCustomer() {
    if (result.staffReviewStatus !== '要対応' || !selectedCustomerId) return
    const customer = customers.find((item) => item.id === selectedCustomerId)
    if (!customer) {
      setResolveError('顧客を選択してください。')
      return
    }
    const guestName = `${result.lastName} ${result.firstName}`
    const customerName = `${customer.lastName} ${customer.firstName}`
    if (!window.confirm(
      `${guestName} 様の問診票を、本人確認した顧客 ${customer.id}（${customerName}）へ反映します。氏名・連絡先・健康情報を問診の内容で更新します。来店回数は名簿へ追加（受付）した予約だけ一度加算します。よろしいですか？`
    )) return
    await submitResolution({ customerId: customer.id })
  }

  async function registerAsNewCustomer() {
    if (result.staffReviewStatus !== '要対応' || (result.customerId && !isPendingNewCustomer(result))) return
    if (!window.confirm(
      `${result.lastName} ${result.firstName} 様は既存の顧客とは別人として、新しい顧客を台帳に登録します。よろしいですか？`
    )) return
    await submitResolution({ createCustomer: true })
  }

  function openReassignPanel() {
    setReassignOpen(true)
    setReassignError('')
    setReassignCustomerId('')
    if (customers.length === 0) loadCustomers()
  }

  async function handleReassign(target: { customerId: string } | { createCustomer: true }) {
    if (!result.customerId) return
    const targetLabel = 'createCustomer' in target
      ? '新規顧客として登録して付け替え'
      : (() => {
          const c = customers.find((item) => item.id === target.customerId)
          return c ? `${c.id}（${c.lastName} ${c.firstName}）へ付け替え` : `${target.customerId} へ付け替え`
        })()
    if (!window.confirm(
      `この問診票の顧客紐付けを ${result.customerId} から ${targetLabel} ます。\n\n` +
      `・元の顧客（${result.customerId}）からは、この予約の来店加算を取り消します（同じ予約に他の問診が残っている場合を除く）。\n` +
      `・元の顧客のプロフィールや申告内容は自動では戻せないため、必要に応じて顧客詳細画面で手修正してください。\n\nよろしいですか？`
    )) return

    setReassigning(true)
    setReassignError('')
    try {
      const res = await reassignQuestionnaireCustomer(result.id, target)
      setReassignOpen(false)
      setReassignCustomerId('')
      setReassignNotice({ previousCustomerId: res.previousCustomerId, warning: res.warning })
      onUpdated(res.questionnaire)
      void fetchCustomers().then(setCustomers).catch(() => undefined)
    } catch (err) {
      setReassignError(err instanceof Error ? err.message : '顧客の付け替えに失敗しました。')
    } finally {
      setReassigning(false)
    }
  }

  const matchCandidates = result.staffReviewStatus === '要対応'
    ? findCustomerCandidates(customers, result)
    : []
  const candidateIds = new Set(matchCandidates.map(({ customer }) => customer.id))
  const otherCustomers = customers.filter((customer) => !candidateIds.has(customer.id))

  return (
    <>
      {result.staffReviewStatus === '要対応' && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
          <p className="text-sm text-amber-900">
            {result.staffReviewNotes || 'この問診票は本人確認が必要です。内容を確認してください。'}
          </p>
          {!canResolveIdentity && (
            <p className="text-xs text-amber-900">
              閲覧のみです。本人確認と顧客台帳への反映には、問診の更新と顧客情報の編集の権限が必要です。
            </p>
          )}
          {canResolveIdentity && (<>
          <div>
            <label htmlFor="review-customer" className="block text-sm font-medium text-amber-950 mb-1">
              本人確認後、反映する顧客を選択
            </label>
            <select id="review-customer" value={selectedCustomerId}
              onChange={(e) => setSelectedCustomerId(e.target.value)}
              disabled={resolving || customerLoadError}
              className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-gray-800">
              <option value="">顧客IDを選択してください</option>
              {matchCandidates.length > 0 && (
                <optgroup label="照合候補（一致度の高い順）">
                  {matchCandidates.map(({ customer, reasons }) => (
                    <option key={customer.id} value={customer.id}>
                      {customer.id} · {customer.lastName} {customer.firstName} · {customer.birthDate || '生年月日なし'} · {describeReasons(reasons)}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="その他の顧客">
                {otherCustomers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.id} · {customer.lastName} {customer.firstName} · {customer.phone}
                  </option>
                ))}
              </optgroup>
            </select>
            <p className="mt-1 text-xs text-amber-900">
              氏名・生年月日・連絡先をご本人に確認してから選んでください。
            </p>
          </div>
          {customerLoadError && (
            <p role="alert" className="text-sm text-red-700">顧客一覧を取得できませんでした。ページを再読み込みしてください。</p>
          )}
          {resolveError && <p role="alert" className="text-sm text-red-700">{resolveError}</p>}
          <button onClick={() => void resolveExistingCustomer()}
            disabled={resolving || !selectedCustomerId || customerLoadError}
            className="w-full rounded-lg bg-amber-700 px-3 py-2 text-sm font-medium text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50">
            {resolving ? '顧客台帳へ反映中…' : '本人確認して顧客台帳へ反映'}
          </button>
          {(!result.customerId || isPendingNewCustomer(result)) && (
            <button onClick={() => void registerAsNewCustomer()}
              disabled={resolving}
              className="w-full rounded-lg border border-amber-700 bg-white px-3 py-2 text-sm font-medium text-amber-800 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50">
              別人のため新規顧客として登録
            </button>
          )}
          </>)}
        </div>
      )}
      {result.staffReviewStatus === '確認済' && (
        <div className="bg-green-50 border border-green-200 rounded-xl p-3 text-sm text-green-800 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <p>{result.staffReviewNotes || '本人確認済みで、顧客台帳へ反映されています。'}</p>
            {canReassignCustomer && result.customerId && !reassignOpen && (
              <button
                type="button"
                onClick={openReassignPanel}
                className="text-xs text-ocean-700 hover:text-ocean-900 underline shrink-0"
              >
                顧客を付け替える
              </button>
            )}
          </div>
          {result.customerId && (
            <p className="text-xs text-green-700">
              紐付け中の顧客：{' '}
              <Link href={`/customers/${result.customerId}`} className="underline font-medium">
                {result.customerId}
              </Link>
            </p>
          )}
        </div>
      )}
      {result.staffReviewStatus !== '要対応' && result.staffReviewStatus !== '確認済' && result.customerId && canReassignCustomer && !reassignOpen && (
        <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 text-xs text-gray-700 flex items-center justify-between gap-2">
          <span>
            紐付け中の顧客：{' '}
            <Link href={`/customers/${result.customerId}`} className="text-ocean-700 underline font-medium">
              {result.customerId}
            </Link>
          </span>
          <button
            type="button"
            onClick={openReassignPanel}
            className="text-ocean-700 hover:text-ocean-900 underline shrink-0"
          >
            誤って紐付けた顧客を付け替える
          </button>
        </div>
      )}
      {reassignNotice && (
        <div role="status" className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-xs text-amber-900 space-y-1">
          <p className="font-semibold">顧客の付け替えを完了しました。</p>
          <p>{reassignNotice.warning}</p>
          <p>
            <Link href={`/customers/${reassignNotice.previousCustomerId}`} className="underline font-medium text-amber-950">
              元の顧客（{reassignNotice.previousCustomerId}）の詳細画面を開いて確認・手修正する →
            </Link>
          </p>
        </div>
      )}
      {reassignOpen && result.customerId && canReassignCustomer && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold text-amber-950">
              顧客の紐付けを付け替える（現在：{result.customerId}）
            </p>
            <button
              type="button"
              disabled={reassigning}
              onClick={() => setReassignOpen(false)}
              className="text-xs text-amber-800 hover:underline"
            >
              閉じる
            </button>
          </div>
          <p className="text-xs text-amber-900">
            元の顧客からこの予約の来店加算を取り消し、新しい顧客へ反映します。元の顧客のプロフィール・申告内容は自動では戻らないため、付け替え後に顧客詳細で手修正してください。
          </p>
          <div>
            <label htmlFor="reassign-customer" className="block text-xs font-medium text-amber-950 mb-1">
              付け替え先の顧客を選択
            </label>
            <select
              id="reassign-customer"
              value={reassignCustomerId}
              onChange={(e) => setReassignCustomerId(e.target.value)}
              disabled={reassigning || customerLoadError}
              className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-gray-800"
            >
              <option value="">付け替え先の顧客を選択してください</option>
              {customers
                .filter((c) => c.id !== result.customerId)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.id} · {c.lastName} {c.firstName} · {c.birthDate || '生年月日なし'} · {c.phone}
                  </option>
                ))}
            </select>
          </div>
          {reassignError && <p role="alert" className="text-sm text-red-700">{reassignError}</p>}
          <div className="flex flex-col gap-2">
            <button
              type="button"
              disabled={reassigning || !reassignCustomerId || customerLoadError}
              onClick={() => void handleReassign({ customerId: reassignCustomerId })}
              className="w-full rounded-lg bg-amber-700 px-3 py-2 text-sm font-medium text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {reassigning ? '付け替え中…' : '選択した顧客へ付け替える'}
            </button>
            <button
              type="button"
              disabled={reassigning}
              onClick={() => void handleReassign({ createCustomer: true })}
              className="w-full rounded-lg border border-amber-700 bg-white px-3 py-2 text-sm font-medium text-amber-800 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              新規顧客を作成して付け替える
            </button>
          </div>
        </div>
      )}
    </>
  )
}
