'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import Navigation from '@/components/Navigation'
import PermissionGuard from '@/components/PermissionGuard'
import { usePermission } from '@/lib/authContext'
import { fetchVisitCountReview, reviewVisitCount, type VisitCountReviewAction } from '@/lib/api'
import type { VisitCountReviewRow } from '@/lib/visitCountReview'

function formatDate(value: string): string {
  return value ? value.replaceAll('-', '/') : '—'
}

/** 来店回数の見直しリスト（Issue #147 / docs/13） */
export default function VisitCountReviewPage() {
  return (
    <PermissionGuard permission="customers.read" title="顧客台帳の閲覧権限がありません">
      <PermissionGuard permission="roster.read" title="名簿の閲覧権限がありません">
        <VisitCountReviewContent />
      </PermissionGuard>
    </PermissionGuard>
  )
}

function VisitCountReviewContent() {
  const canWriteCustomers = usePermission('customers.write')
  const [rows, setRows] = useState<VisitCountReviewRow[] | null>(null)
  const [showReviewed, setShowReviewed] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [message, setMessage] = useState('')
  const [actionError, setActionError] = useState('')
  const [savingId, setSavingId] = useState('')

  const load = useCallback(async () => {
    try {
      setRows(await fetchVisitCountReview())
      setLoadError('')
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '見直しリストを読み込めませんでした。')
    }
  }, [])
  useEffect(() => { void load() }, [load])

  /** 保存できたら true。入力の誤りは呼び出し側（フォーム）に返す */
  async function save(row: VisitCountReviewRow, operation: VisitCountReviewAction, done: string) {
    setSavingId(row.customerId)
    setMessage('')
    setActionError('')
    try {
      const result = await reviewVisitCount(row.customerId, row.updatedAt, row.rosterVersion, operation)
      if (result.status === 'invalid') return result
      setMessage(`${row.name || row.customerId} さん：${done}`)
      // 一覧の再読込は短期キャッシュで古い値が返ることがあるので、先に画面から外す
      setRows((current) => current?.filter((item) => item.customerId !== row.customerId) ?? null)
      void load()
      return result
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '来店回数を更新できませんでした。')
      void load()
      return null
    } finally {
      setSavingId('')
    }
  }

  const reviewedCount = rows?.filter((row) => row.reviewed).length ?? 0
  const visibleRows = rows?.filter((row) => showReviewed || !row.reviewed) ?? []

  return (
    <div className="min-h-screen">
      <Navigation />
      <main className="max-w-5xl mx-auto px-4 py-6 pb-20 md:pb-6 space-y-4">
        <div className="flex items-center gap-3">
          <Link href="/customers" className="text-sm text-ocean-700 hover:underline">← 顧客台帳</Link>
          <h1 className="text-xl font-bold text-gray-800 flex-1">来店回数の見直し</h1>
          <button type="button" onClick={() => void load()} className="text-xs border rounded-lg px-2 py-1">
            更新
          </button>
        </div>

        <section className="bg-white rounded-xl border p-4 text-sm text-gray-700 space-y-1">
          <p>
            来店回数は「当日受付（名簿への追加）が済んだ予約の数」です。旧版は問診の送信時に数えていたため、
            キャンセル・未受診の分などが残っている顧客がいます。台帳と名簿がずれている顧客を表示しています。
          </p>
          <ul className="list-disc pl-5 space-y-0.5">
            <li><b>名簿に合わせる</b>：来店回数と最終来店日を、名簿の受付にそろえます。</li>
            <li><b>回数を入力</b>：アプリ導入前の来店（紙の名簿など）を含めた正しい回数を入力します。</li>
            <li><b>このままでよい</b>：今の回数が正しい場合。どちらかの回数が変わるまで一覧に出しません。</li>
          </ul>
          <p className="text-gray-500">
            「名簿の受付」を開くと、数える予約と名簿の氏名を確認できます。台帳の氏名と違う名簿は、旧版で別の方に付いた可能性があります。
          </p>
        </section>

        {message && <p className="bg-green-50 border border-green-200 rounded-xl p-3 text-sm text-green-800">{message}</p>}
        {(actionError || loadError) && (
          <p role="alert" className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">
            {actionError || loadError}
          </p>
        )}

        {rows !== null && reviewedCount > 0 && (
          <label className="flex items-center gap-2 text-sm text-gray-600">
            <input type="checkbox" checked={showReviewed} onChange={(e) => setShowReviewed(e.target.checked)} />
            確認済み（このままでよい）の顧客も表示する（{reviewedCount}名）
          </label>
        )}

        {rows === null ? (
          !loadError && <p className="text-center text-gray-400 py-12 text-sm">読み込み中…</p>
        ) : visibleRows.length === 0 ? (
          <p className="text-center text-gray-500 py-12 text-sm bg-white rounded-xl border">
            見直しが必要な顧客はいません。
          </p>
        ) : (
          <ul className="space-y-3">
            {visibleRows.map((row) => (
              <ReviewRow
                key={row.customerId}
                row={row}
                canWrite={canWriteCustomers}
                busy={savingId !== ''}
                saving={savingId === row.customerId}
                onSave={save}
              />
            ))}
          </ul>
        )}
      </main>
    </div>
  )
}

function ReviewRow({
  row,
  canWrite,
  busy,
  saving,
  onSave,
}: {
  row: VisitCountReviewRow
  canWrite: boolean
  busy: boolean
  saving: boolean
  onSave: (
    row: VisitCountReviewRow,
    operation: VisitCountReviewAction,
    done: string,
  ) => Promise<Awaited<ReturnType<typeof reviewVisitCount>> | null>
}) {
  const [editing, setEditing] = useState(false)
  const [visitCount, setVisitCount] = useState(String(row.visitCount))
  const [lastVisit, setLastVisit] = useState(
    [row.lastVisit, row.confirmedRosterLastVisit].filter(Boolean).sort().pop() ?? '',
  )
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<'visitCount' | 'lastVisit', string>>>({})
  const otherNames = row.rosterVisits.filter((visit) => visit.name && visit.name.replace(/\s/g, '') !== row.name.replace(/\s/g, ''))

  function align() {
    const ok = confirm(
      `${row.name || row.customerId} さんの来店回数を ${row.visitCount}回 → ${row.rosterVisitCount}回 に、` +
      `最終来店日を ${formatDate(row.lastVisit)} → ${formatDate(row.rosterLastVisit)} に直します。よろしいですか？`,
    )
    if (ok) void onSave(row, { action: 'align' }, '来店回数を名簿に合わせました。')
  }

  function keep() {
    const ok = confirm(`${row.name || row.customerId} さんの来店回数 ${row.visitCount}回 は正しい、として記録します。よろしいですか？`)
    if (ok) void onSave(row, { action: 'keep' }, '今の来店回数を確認済みにしました。')
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setFieldErrors({})
    const result = await onSave(row, { action: 'set', visitCount, lastVisit }, `来店回数を ${visitCount}回 にしました。`)
    if (result?.status === 'invalid') setFieldErrors(result.fields)
  }

  return (
    <li className="bg-white rounded-xl border p-4 space-y-3">
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
        <div className="min-w-40 flex-1">
          <Link href={`/customers/${encodeURIComponent(row.customerId)}`} className="text-ocean-700 hover:underline font-semibold">
            {row.name || row.customerId}
          </Link>
          <div className="text-xs text-gray-500">{row.nameKana} {row.customerId}</div>
          {row.reviewed && <span className="text-[11px] bg-gray-100 text-gray-600 px-1.5 py-0.5 rounded">確認済み</span>}
        </div>
        <dl className="grid grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-1 text-sm">
          <div><dt className="text-xs text-gray-500">台帳の来店回数</dt><dd className="font-semibold">{row.visitCount}回</dd></div>
          <div><dt className="text-xs text-gray-500">名簿の受付数</dt><dd>{row.rosterVisitCount}回</dd></div>
          <div><dt className="text-xs text-gray-500">名簿にない加算</dt><dd>{row.countedWithoutRoster}件</dd></div>
          <div>
            <dt className="text-xs text-gray-500">最終来店日（台帳／名簿）</dt>
            <dd>{formatDate(row.lastVisit)}／{formatDate(row.rosterLastVisit)}</dd>
          </div>
        </dl>
      </div>

      {row.rosterVisits.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-ocean-700">
            名簿の受付（{row.rosterVisits.length}件）
            {otherNames.length > 0 && (
              <span className="ml-2 text-amber-800">⚠ 台帳と違う氏名の名簿が{otherNames.length}件あります</span>
            )}
          </summary>
          <ul className="mt-2 divide-y divide-gray-100 border rounded-lg">
            {row.rosterVisits.map((visit) => {
              const differs = otherNames.includes(visit)
              return (
                <li key={visit.reservationId} className={`px-3 py-1.5 flex flex-wrap gap-x-4 ${differs ? 'bg-amber-50' : ''}`}>
                  <span className="font-mono">{formatDate(visit.diveDate)}</span>
                  <span>{visit.course || 'コース未記録'}</span>
                  <span className={differs ? 'text-amber-900 font-medium' : 'text-gray-600'}>名簿の氏名：{visit.name || '—'}</span>
                  <span className="text-xs text-gray-400">{visit.reservationId}</span>
                </li>
              )
            })}
          </ul>
        </details>
      )}

      {row.rosterIdentityConflict && (
        <p className="text-sm text-amber-800">
          本人確認済みの問診票と照合できない受付があります。確認できた受付は{row.confirmedRosterVisitCount}回です。来店記録を確かめたうえで回数を入力できます。
        </p>
      )}

      {canWrite && (
        <div className="flex flex-wrap gap-2">
          {!row.rosterIdentityConflict && (
            <button type="button" disabled={busy} onClick={align}
              className="text-xs border border-ocean-600 text-ocean-700 rounded-lg px-2 py-1 hover:bg-ocean-50 disabled:opacity-50">
              {saving ? '更新中…' : '名簿に合わせる'}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => setEditing((value) => !value)} aria-expanded={editing}
            className="text-xs border border-gray-300 text-gray-700 rounded-lg px-2 py-1 hover:bg-gray-50 disabled:opacity-50">
            {editing ? '入力を閉じる' : '回数を入力'}
          </button>
          {!row.reviewed && !row.rosterIdentityConflict && (
            <button type="button" disabled={busy} onClick={keep}
              className="text-xs border border-gray-300 text-gray-700 rounded-lg px-2 py-1 hover:bg-gray-50 disabled:opacity-50">
              このままでよい
            </button>
          )}
        </div>
      )}

      {canWrite && editing && (
        <form onSubmit={submit} className="flex flex-wrap items-start gap-3 bg-gray-50 border rounded-lg p-3 text-sm" noValidate>
          <label className="space-y-1">
            <span className="block text-xs text-gray-600">来店回数（照合済みの{row.confirmedRosterVisitCount}回以上）</span>
            <input
              type="number" min={row.confirmedRosterVisitCount} step={1} inputMode="numeric"
              value={visitCount} onChange={(e) => setVisitCount(e.target.value)}
              aria-invalid={Boolean(fieldErrors.visitCount)}
              className="w-28 border border-gray-300 rounded-lg px-2 py-1"
            />
            {fieldErrors.visitCount && <span className="block text-xs text-red-600">{fieldErrors.visitCount}</span>}
          </label>
          <label className="space-y-1">
            <span className="block text-xs text-gray-600">最終来店日（空欄可）</span>
            <input
              type="date" value={lastVisit} onChange={(e) => setLastVisit(e.target.value)}
              aria-invalid={Boolean(fieldErrors.lastVisit)}
              className="border border-gray-300 rounded-lg px-2 py-1"
            />
            {fieldErrors.lastVisit && <span className="block text-xs text-red-600">{fieldErrors.lastVisit}</span>}
          </label>
          <button type="submit" disabled={busy} className="self-end bg-ocean-600 text-white rounded-lg px-3 py-1.5 disabled:opacity-50">
            {saving ? '保存中…' : '保存'}
          </button>
        </form>
      )}
    </li>
  )
}
