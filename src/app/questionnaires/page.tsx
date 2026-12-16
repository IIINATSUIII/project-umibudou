'use client'

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import AppShell from '@/components/AppShell'
import PermissionGuard from '@/components/PermissionGuard'
import { useAuth } from '@/lib/authContext'
import { fetchQuestionnaireListItems } from '@/lib/api'
import { staffLoginUrl } from '@/lib/staffLoginDestination'
import {
  CHECKIN_FILTERS,
  DEFAULT_QUESTIONNAIRE_LIST_FILTER,
  HEALTH_CHECK_FILTERS,
  IDENTITY_FILTERS,
  IDENTITY_STATUS_LABELS,
  QUESTIONNAIRE_PERIODS,
  QUESTIONNAIRE_PERIOD_LABELS,
  filterQuestionnaireList,
  healthCheckStatus,
  identityStatus,
  needsAttention,
  sortQuestionnaireList,
  todayInTokyo,
} from '@/lib/questionnaireList'
import type { CheckinFilter, HealthCheckFilter, IdentityFilter, QuestionnaireListFilter, QuestionnairePeriod } from '@/lib/questionnaireList'
import type { QuestionnaireListItem } from '@/types'
import { isGuardianConsentConfirmed } from '@/lib/questionnaireValidation'

/** 一度に表示する件数。残りは「さらに表示」で追加する */
const PAGE_SIZE = 50

/** 検索条件をURLに書き戻すまでの待ち時間(ms)。入力のたびに遷移させないため */
const URL_SYNC_DELAY = 250

const SELECT_CLASS =
  'border border-gray-300 rounded-lg px-3 py-1.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-ocean-500'

const IDENTITY_FILTER_LABELS: Record<IdentityFilter, string> = {
  all: '本人確認：すべて',
  needsReview: '本人確認：要対応',
  linked: '本人確認：台帳反映済',
  unlinked: '本人確認：台帳未紐付け',
}
const HEALTH_CHECK_FILTER_LABELS: Record<HealthCheckFilter, string> = {
  all: '健康確認：すべて',
  未確認: '健康確認：未確認',
  要対応: '健康確認：要対応',
  確認済: '健康確認：確認済',
}
const CHECKIN_FILTER_LABELS: Record<CheckinFilter, string> = {
  all: '受付：すべて',
  checkedIn: '受付済',
  notCheckedIn: '未受付',
}

function LoadingScreen() {
  return (
    <AppShell title="問診票">
      <div className="flex min-h-[40vh] items-center justify-center text-sm text-muted-foreground">
        読み込み中…
      </div>
    </AppShell>
  )
}

// useSearchParams を使う都合上、Suspense 境界の内側に本体を置く
export default function QuestionnairesPage() {
  return (
    <PermissionGuard permission="questionnaires.read" title="問診票の閲覧権限がありません">
      <Suspense fallback={<LoadingScreen />}>
        <QuestionnairesView />
      </Suspense>
    </PermissionGuard>
  )
}

function QuestionnairesView() {
  const user = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  const [items, setItems] = useState<QuestionnaireListItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // 初期値はURLから復元する。問診票詳細から戻ったときに条件が消えないようにするため
  const [filter, setFilter] = useState<QuestionnaireListFilter>(() => filterFromUrl(searchParams))
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  const load = useCallback(async () => {
    try {
      setItems(await fetchQuestionnaireListItems({ fresh: true }))
      setError('')
    } catch {
      setError('問診票を読み込めませんでした。通信状態を確認してください。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (user === undefined) return
    if (!user) { router.push(staffLoginUrl('/questionnaires')); return }
    void load()
  }, [user, router, load])

  // 現在の検索条件をURLへ反映する。初期値と同じ項目は付けずURLを短く保つ
  useEffect(() => {
    const qs = filterToUrl(filter)
    // replace なので「戻る」の履歴は汚さない
    const timer = setTimeout(() => {
      router.replace(qs ? `/questionnaires?${qs}` : '/questionnaires', { scroll: false })
    }, URL_SYNC_DELAY)
    return () => clearTimeout(timer)
  }, [filter, router])

  const filtered = useMemo(
    () => sortQuestionnaireList(filterQuestionnaireList(items, filter, todayInTokyo()), filter.period),
    [items, filter],
  )
  const attentionCount = useMemo(() => {
    const today = todayInTokyo()
    return items.filter((item) => item.diveDate >= today && needsAttention(item)).length
  }, [items])

  function update(patch: Partial<QuestionnaireListFilter>) {
    setFilter((current) => ({ ...current, ...patch }))
    // 条件を変えたら先頭から見せ直す
    setVisibleCount(PAGE_SIZE)
  }

  const isFiltered = filterToUrl({ ...filter, period: DEFAULT_QUESTIONNAIRE_LIST_FILTER.period }) !== ''

  if (user === undefined || loading) return <LoadingScreen />

  const visible = filtered.slice(0, visibleCount)
  const remaining = filtered.length - visible.length

  return (
    <AppShell
      title="問診票"
      subtitle={`${filtered.length}件`}
      actions={
        <button
          type="button"
          onClick={() => void load()}
          className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted"
        >
          更新
        </button>
      }
    >
      <div className="space-y-4">

        {error && (
          <div role="alert" className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700">{error}</div>
        )}

        {attentionCount > 0 && !filter.attentionOnly && (
          <button
            onClick={() => update({ attentionOnly: true, period: 'upcoming' })}
            className="w-full text-left bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-sm text-amber-900 hover:bg-amber-100"
          >
            今日以降のダイブで、スタッフの対応が必要な問診票が <b>{attentionCount}件</b> あります。表示する →
          </button>
        )}

        <div className="flex gap-1 border-b border-gray-200" role="tablist" aria-label="ダイブ日の期間">
          {QUESTIONNAIRE_PERIODS.map((period) => (
            <button
              key={period}
              role="tab"
              aria-selected={filter.period === period}
              onClick={() => update({ period })}
              className={`px-3 py-2 text-sm -mb-px border-b-2 transition-colors ${
                filter.period === period
                  ? 'border-ocean-600 text-ocean-700 font-semibold'
                  : 'border-transparent text-gray-500 hover:text-gray-700'
              }`}
            >
              {QUESTIONNAIRE_PERIOD_LABELS[period]}
            </button>
          ))}
        </div>

        <div className="space-y-2">
          <input
            value={filter.query}
            onChange={(e) => update({ query: e.target.value })}
            placeholder="🔍 氏名・かな・電話番号で検索"
            aria-label="問診票のフリーワード検索"
            className="w-full border border-gray-300 rounded-xl px-4 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-ocean-500 bg-white"
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={filter.identity}
              onChange={(e) => update({ identity: e.target.value as IdentityFilter })}
              aria-label="本人確認の状態で絞り込み"
              className={SELECT_CLASS}
            >
              {IDENTITY_FILTERS.map((value) => (
                <option key={value} value={value}>{IDENTITY_FILTER_LABELS[value]}</option>
              ))}
            </select>
            <select
              value={filter.healthCheck}
              onChange={(e) => update({ healthCheck: e.target.value as HealthCheckFilter })}
              aria-label="健康確認の状態で絞り込み"
              className={SELECT_CLASS}
            >
              {HEALTH_CHECK_FILTERS.map((value) => (
                <option key={value} value={value}>{HEALTH_CHECK_FILTER_LABELS[value]}</option>
              ))}
            </select>
            <select
              value={filter.checkin}
              onChange={(e) => update({ checkin: e.target.value as CheckinFilter })}
              aria-label="受付状態で絞り込み"
              className={SELECT_CLASS}
            >
              {CHECKIN_FILTERS.map((value) => (
                <option key={value} value={value}>{CHECKIN_FILTER_LABELS[value]}</option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={filter.alertsOnly}
                onChange={(e) => update({ alertsOnly: e.target.checked })}
              />
              要注意項目あり
            </label>
            <label className="inline-flex items-center gap-1.5 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={filter.attentionOnly}
                onChange={(e) => update({ attentionOnly: e.target.checked })}
              />
              対応が必要なものだけ
            </label>
            {isFiltered && (
              <button
                onClick={() => update({ ...DEFAULT_QUESTIONNAIRE_LIST_FILTER, period: filter.period })}
                className="text-sm border border-gray-300 rounded-lg px-3 py-1.5 hover:bg-gray-50 transition-colors"
              >
                条件をクリア
              </button>
            )}
          </div>
        </div>

        {filtered.length === 0 ? (
          <p className="text-center text-gray-400 py-12 text-sm">
            {items.length === 0 ? '提出された問診票はまだありません' : '条件に一致する問診票が見つかりません'}
          </p>
        ) : (
          <>
            <div className="bg-white rounded-xl border border-gray-200 overflow-hidden divide-y divide-gray-100">
              {visible.map((item) => (
                <QuestionnaireRow key={item.id} item={item} />
              ))}
            </div>
            {remaining > 0 && (
              <button
                onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}
                className="w-full border border-gray-300 bg-white rounded-xl py-2.5 text-sm text-gray-600 hover:bg-gray-50 transition-colors"
              >
                さらに表示（残り{remaining}件）
              </button>
            )}
          </>
        )}
      </div>
    </AppShell>
  )
}

function QuestionnaireRow({ item }: { item: QuestionnaireListItem }) {
  const identity = identityStatus(item)
  const health = healthCheckStatus(item)
  return (
    <Link
      href={`/questionnaires/${encodeURIComponent(item.id)}`}
      className="flex items-center gap-4 px-4 py-3 hover:bg-gray-50 transition-colors"
    >
      <div className="w-24 shrink-0 text-sm">
        <div className="font-mono font-semibold text-ocean-700">{item.diveDate || '日付不明'}</div>
        <div className="text-xs text-gray-400 truncate">{item.courseName}</div>
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-semibold text-gray-800">{item.lastName} {item.firstName}</span>
          <span className="text-xs text-gray-400">{item.lastNameKana} {item.firstNameKana}</span>
          {needsAttention(item) && (
            <span className="text-xs bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded font-medium">要対応</span>
          )}
        </div>
        <div className="flex items-center gap-1.5 flex-wrap mt-1">
          {item.pendingSubmission ? (
            <Badge tone={item.pendingSubmission === 'needsRecovery' ? 'amber' : 'gray'}>
              {item.pendingSubmission === 'needsRecovery' ? '提出未完了'
                : item.pendingSubmission === 'recoveryIssued' ? '再提出リンク発行済み' : '提出枠外'}
            </Badge>
          ) : (
            <>
              <Badge tone={identity === 'needsReview' ? 'amber' : identity === 'linked' ? 'green' : 'gray'}>
                {IDENTITY_STATUS_LABELS[identity]}
              </Badge>
              <Badge tone={health === '要対応' ? 'amber' : health === '確認済' ? 'green' : 'gray'}>
                健康確認：{health}
              </Badge>
              {item.healthAlertCount > 0 && (
                <Badge tone="red">要注意 {item.healthAlertCount}件</Badge>
              )}
              {item.healthAlertCount > 0 && (
                <Badge tone={item.doctorClearance === '持参あり' ? 'green' : 'gray'}>
                  許可書：{item.doctorClearance || '未確認'}
                </Badge>
              )}
              {item.isMinor && (
                <Badge tone={isGuardianConsentConfirmed(item.guardianConsentStatus) ? 'green' : 'amber'}>
                  未成年{item.ageAtDive !== null && item.ageAtDive !== undefined ? `（${item.ageAtDive}歳）` : ''}・保護者同意：
                  {item.guardianConsentStatus || '未確認'}
                </Badge>
              )}
              <Badge tone={item.qrUsed ? 'green' : 'gray'}>{item.qrUsed ? '受付済' : '未受付'}</Badge>
            </>
          )}
          {item.cancellationRequestPending && <Badge tone="red">キャンセル申請あり</Badge>}
        </div>
      </div>
      <div className="text-gray-300 text-lg shrink-0">›</div>
    </Link>
  )
}

const BADGE_TONES = {
  amber: 'bg-amber-50 text-amber-800 border-amber-200',
  green: 'bg-green-50 text-green-700 border-green-200',
  red: 'bg-red-50 text-red-700 border-red-200',
  gray: 'bg-gray-50 text-gray-500 border-gray-200',
} as const

function Badge({ tone, children }: { tone: keyof typeof BADGE_TONES; children: React.ReactNode }) {
  return <span className={`text-xs border px-1.5 py-0.5 rounded ${BADGE_TONES[tone]}`}>{children}</span>
}

/** URLの値が想定の選択肢に含まれていればそれを、無ければ既定値を返す */
function pickFromUrl<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

function filterFromUrl(params: URLSearchParams): QuestionnaireListFilter {
  const d = DEFAULT_QUESTIONNAIRE_LIST_FILTER
  return {
    period: pickFromUrl<QuestionnairePeriod>(params.get('period'), QUESTIONNAIRE_PERIODS, d.period),
    query: params.get('q') ?? '',
    identity: pickFromUrl(params.get('identity'), IDENTITY_FILTERS, d.identity),
    healthCheck: pickFromUrl(params.get('health'), HEALTH_CHECK_FILTERS, d.healthCheck),
    checkin: pickFromUrl(params.get('checkin'), CHECKIN_FILTERS, d.checkin),
    attentionOnly: params.get('attention') === '1',
    alertsOnly: params.get('alerts') === '1',
  }
}

function filterToUrl(filter: QuestionnaireListFilter): string {
  const d = DEFAULT_QUESTIONNAIRE_LIST_FILTER
  const params = new URLSearchParams()
  if (filter.period !== d.period) params.set('period', filter.period)
  if (filter.query.trim()) params.set('q', filter.query)
  if (filter.identity !== d.identity) params.set('identity', filter.identity)
  if (filter.healthCheck !== d.healthCheck) params.set('health', filter.healthCheck)
  if (filter.checkin !== d.checkin) params.set('checkin', filter.checkin)
  if (filter.attentionOnly) params.set('attention', '1')
  if (filter.alertsOnly) params.set('alerts', '1')
  return params.toString()
}
