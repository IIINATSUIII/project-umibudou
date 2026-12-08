'use client'

import { useState } from 'react'
import { ApiRequestError } from '@/lib/api'
import {
  PRIVACY_REQUEST_STATUS_LABELS,
  PRIVACY_REQUEST_TYPE_LABELS,
  PRIVACY_TARGET_SCOPES,
  PRIVACY_TARGET_SCOPE_LABELS,
  parsePrivacyRequestLogs,
  type PrivacyRequestStatus,
  type PrivacyRequestType,
  type PrivacyTargetScope,
} from '@/lib/privacyRequests'
import type { Customer } from '@/types'

interface Props {
  customer: Customer
  canWrite: boolean
  onUpdated: (customer: Customer) => void
}

function formatTokyoDateTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

export default function CustomerPrivacyRequestsCard({ customer, canWrite, onUpdated }: Props) {
  const logs = parsePrivacyRequestLogs(customer.privacyRequestLogs)
  const [open, setOpen] = useState(false)
  const [requestType, setRequestType] = useState<PrivacyRequestType>('correction')
  const [status, setStatus] = useState<PrivacyRequestStatus>('received')
  const [verificationMethod, setVerificationMethod] = useState('')
  const [targetScopes, setTargetScopes] = useState<PrivacyTargetScope[]>([
    'customer_ledger',
    'sheets_sync',
    'backups',
  ])
  const [summary, setSummary] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [savedMsg, setSavedMsg] = useState('')

  function toggleScope(scope: PrivacyTargetScope) {
    setTargetScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    )
  }

  async function handleSubmit() {
    setSaving(true)
    setError('')
    setSavedMsg('')
    try {
      const res = await fetch('/api/customers', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: customer.id,
          expectedUpdatedAt: customer.updatedAt,
          privacyRequest: {
            requestType,
            status,
            verificationMethod,
            targetScopes,
            summary,
          },
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new ApiRequestError(body?.message || body?.error || '記録の保存に失敗しました', res.status)
      }
      if (body.customer) onUpdated(body.customer as Customer)
      setVerificationMethod('')
      setSummary('')
      setSavedMsg('訂正・削除対応の記録を保存しました。')
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : '記録の保存に失敗しました。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-gray-800">🔐 個人情報・健康情報の訂正／削除対応記録</p>
          <p className="text-xs text-gray-500">
            本人確認方法・対象範囲（正本・Sheets同期先・バックアップ）と対応結果を記録します。
          </p>
        </div>
        {canWrite && !customer.mergedIntoCustomerId && (
          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            className="text-xs px-2.5 py-1.5 rounded border border-gray-300 text-gray-700 hover:bg-gray-50 shrink-0"
          >
            {open ? '閉じる' : '対応を記録'}
          </button>
        )}
      </div>

      {logs.length > 0 ? (
        <ul className="space-y-1.5">
          {logs.map((entry) => (
            <li key={entry.id} className="text-xs bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 space-y-0.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-gray-800">
                  {PRIVACY_REQUEST_TYPE_LABELS[entry.requestType]}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-ocean-50 text-ocean-700 border border-ocean-200">
                  {PRIVACY_REQUEST_STATUS_LABELS[entry.status]}
                </span>
                <span className="text-gray-500">
                  {formatTokyoDateTime(entry.recordedAt)} / {entry.recordedBy}
                </span>
              </div>
              <div className="text-gray-600">本人確認: {entry.verificationMethod}</div>
              <div className="text-gray-600">
                対象範囲: {entry.targetScopes.map((s) => PRIVACY_TARGET_SCOPE_LABELS[s]).join('・')}
              </div>
              <div className="text-gray-700">{entry.summary}</div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-gray-400">訂正・削除・開示の対応記録はありません。</p>
      )}

      {open && canWrite && !customer.mergedIntoCustomerId && (
        <div className="pt-3 border-t border-gray-200 space-y-2.5">
          <div className="grid grid-cols-2 gap-2">
            <select
              aria-label="依頼種別"
              value={requestType}
              onChange={(e) => setRequestType(e.target.value as PrivacyRequestType)}
              className="border border-gray-300 rounded px-2 py-1.5 text-xs bg-white"
            >
              <option value="correction">訂正</option>
              <option value="deletion">削除</option>
              <option value="disclosure">開示</option>
            </select>
            <select
              aria-label="対応状況"
              value={status}
              onChange={(e) => setStatus(e.target.value as PrivacyRequestStatus)}
              className="border border-gray-300 rounded px-2 py-1.5 text-xs bg-white"
            >
              <option value="received">受付済</option>
              <option value="in_progress">対応中</option>
              <option value="completed">完了</option>
              <option value="rejected">対応不可・却下</option>
            </select>
          </div>
          <input
            type="text"
            value={verificationMethod}
            onChange={(e) => setVerificationMethod(e.target.value)}
            maxLength={120}
            placeholder="本人確認方法（例: 登録電話への折り返し＋生年月日照合）"
            className="w-full border border-gray-300 rounded px-2.5 py-1.5 text-xs bg-white"
          />
          <div className="space-y-1">
            <p className="text-xs text-gray-600">追跡対象（正本・複製・バックアップ）:</p>
            <div className="flex flex-wrap gap-2">
              {PRIVACY_TARGET_SCOPES.map((scope) => (
                <label key={scope} className="inline-flex items-center gap-1 text-xs text-gray-700">
                  <input
                    type="checkbox"
                    checked={targetScopes.includes(scope)}
                    onChange={() => toggleScope(scope)}
                  />
                  {PRIVACY_TARGET_SCOPE_LABELS[scope]}
                </label>
              ))}
            </div>
          </div>
          <textarea
            rows={2}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            maxLength={300}
            placeholder="判断理由・対応範囲・本人への回答方法（300文字以内）"
            className="w-full border border-gray-300 rounded px-2.5 py-1.5 text-xs bg-white"
          />
          {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
          {savedMsg && <p role="status" className="text-xs text-green-700">{savedMsg}</p>}
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSubmit()}
            className="text-xs px-3 py-1.5 rounded bg-ocean-600 text-white hover:bg-ocean-700 disabled:opacity-50"
          >
            {saving ? '保存中…' : '対応記録を保存'}
          </button>
        </div>
      )}
    </div>
  )
}
