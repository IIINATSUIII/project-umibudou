'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import Navigation from '@/components/Navigation'
import PermissionGuard from '@/components/PermissionGuard'
import { usePermission } from '@/lib/authContext'
import { alignVisitCountToRoster, fetchVisitCountReview } from '@/lib/api'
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

  async function align(row: VisitCountReviewRow) {
    const ok = confirm(
      `${row.name || row.customerId} さんの来店回数を ${row.visitCount}回 → ${row.rosterVisitCount}回 に、` +
      `最終来店日を ${formatDate(row.lastVisit)} → ${formatDate(row.rosterLastVisit)} に直します。よろしいですか？`,
    )
    if (!ok) return
    setSavingId(row.customerId)
    setMessage('')
    setActionError('')
    try {
      await alignVisitCountToRoster(row.customerId, row.updatedAt)
      setMessage(`${row.name || row.customerId} さんの来店回数を名簿に合わせました。`)
      await load()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '来店回数を更新できませんでした。')
      await load()
    } finally {
      setSavingId('')
    }
  }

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
            キャンセル・未受診の分などが残っている顧客がいます。
          </p>
          <p>
            台帳の来店回数と名簿の受付数がずれている顧客を表示しています。名簿にない来店（紙の名簿だけの来店など）が
            正しい場合もあるので、顧客ごとに確認してから直してください。自動では直しません。
          </p>
        </section>

        {message && <p className="bg-green-50 border border-green-200 rounded-xl p-3 text-sm text-green-800">{message}</p>}
        {(actionError || loadError) && (
          <p role="alert" className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">
            {actionError || loadError}
          </p>
        )}

        {rows === null ? (
          !loadError && <p className="text-center text-gray-400 py-12 text-sm">読み込み中…</p>
        ) : rows.length === 0 ? (
          <p className="text-center text-gray-500 py-12 text-sm bg-white rounded-xl border">
            台帳と名簿がずれている顧客はいません。
          </p>
        ) : (
          <div className="bg-white rounded-xl border overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-gray-600 text-xs">
                <tr>
                  <th className="text-left px-3 py-2">顧客</th>
                  <th className="text-right px-3 py-2">台帳の来店回数</th>
                  <th className="text-right px-3 py-2">名簿の受付数</th>
                  <th className="text-right px-3 py-2">名簿にない加算</th>
                  <th className="text-left px-3 py-2">最終来店日（台帳／名簿）</th>
                  <th className="px-3 py-2"><span className="sr-only">操作</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((row) => (
                  <tr key={row.customerId}>
                    <td className="px-3 py-2">
                      <Link href={`/customers/${encodeURIComponent(row.customerId)}`} className="text-ocean-700 hover:underline font-medium">
                        {row.name || row.customerId}
                      </Link>
                      <div className="text-xs text-gray-500">{row.nameKana} {row.customerId}</div>
                    </td>
                    <td className="px-3 py-2 text-right font-semibold">{row.visitCount}回</td>
                    <td className="px-3 py-2 text-right">{row.rosterVisitCount}回</td>
                    <td className="px-3 py-2 text-right text-gray-600">{row.countedWithoutRoster}件</td>
                    <td className="px-3 py-2 text-gray-600">
                      {formatDate(row.lastVisit)}／{formatDate(row.rosterLastVisit)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {canWriteCustomers && (
                        <button
                          type="button"
                          disabled={savingId !== ''}
                          onClick={() => void align(row)}
                          className="whitespace-nowrap text-xs border border-ocean-600 text-ocean-700 rounded-lg px-2 py-1 hover:bg-ocean-50 disabled:opacity-50"
                        >
                          {savingId === row.customerId ? '更新中…' : '名簿に合わせる'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </main>
    </div>
  )
}
