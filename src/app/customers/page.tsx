'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import Navigation from '@/components/Navigation'
import { useAuth } from '@/lib/authContext'
import { fetchCustomers } from '@/lib/api'
import { matchesCustomer } from '@/lib/customerSearch'
import {
  C_CARD_FILTER_ALL,
  C_CARD_FILTER_NONE,
  CUSTOMER_SORTS,
  CUSTOMER_SORT_LABELS,
  LAST_VISIT_RANGES,
  LAST_VISIT_RANGE_LABELS,
  cCardFilterOptions,
  formatLastVisitAgo,
  matchesCCardFilter,
  matchesLastVisitRange,
  sortCustomers,
} from '@/lib/customer'
import type { CustomerSort, LastVisitRange } from '@/lib/customer'
import type { Customer } from '@/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input, NativeSelect } from '@/components/ui/input'
import { PageLoading } from '@/components/ui/page-loading'
import { ChevronRight, Search, SlidersHorizontal, UserX, X } from 'lucide-react'

/** 一度に表示する件数。残りは「さらに表示」で追加する */
const PAGE_SIZE = 50

/** 検索条件をURLに書き戻すまでの待ち時間(ms)。入力のたびに遷移させないため */
const URL_SYNC_DELAY = 250

const DEFAULT_SORT: CustomerSort = 'lastVisitDesc'

// useSearchParams を使う都合上、Suspense 境界の内側に本体を置く
export default function CustomersPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <CustomersView />
    </Suspense>
  )
}

function CustomersView() {
  const user = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  const [customers, setCustomers] = useState<Customer[]>([])
  const [loading, setLoading] = useState(true)

  // 検索条件（詳細設計 §3-5-8「氏名・最終来店日・Cカード種別等」）。
  // 初期値はURLから復元する。顧客詳細(SC-08)から戻ったときに条件が消えないようにするため
  const [search, setSearch] = useState(() => searchParams.get('q') ?? '')
  const [cCard, setCCard] = useState(() => searchParams.get('ccard') ?? C_CARD_FILTER_ALL)
  const [lastVisitRange, setLastVisitRange] = useState<LastVisitRange>(
    () => pickFromUrl(searchParams.get('range'), LAST_VISIT_RANGES, 'all')
  )
  // 期間とは別に、特定の来店日をピンポイントで指定する絞り込み
  const [lastVisitDate, setLastVisitDate] = useState(() => searchParams.get('date') ?? '')
  const [sort, setSort] = useState<CustomerSort>(
    () => pickFromUrl(searchParams.get('sort'), CUSTOMER_SORTS, DEFAULT_SORT)
  )
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)

  useEffect(() => {
    if (user === undefined) return
    if (!user) { router.push('/login'); return }
    fetchCustomers().then((data) => { setCustomers(data); setLoading(false) })
  }, [user, router])

  // 条件を変えたら先頭から見せ直す
  useEffect(() => {
    setVisibleCount(PAGE_SIZE)
  }, [search, cCard, lastVisitRange, lastVisitDate, sort])

  // 現在の検索条件をURLへ反映する。初期値と同じ項目は付けずURLを短く保つ
  useEffect(() => {
    const params = new URLSearchParams()
    if (search.trim()) params.set('q', search)
    if (cCard !== C_CARD_FILTER_ALL) params.set('ccard', cCard)
    if (lastVisitRange !== 'all') params.set('range', lastVisitRange)
    if (lastVisitDate) params.set('date', lastVisitDate)
    if (sort !== DEFAULT_SORT) params.set('sort', sort)
    const qs = params.toString()

    // 入力のたびに遷移するとキー入力が重くなるので少し待つ。
    // replace なので「戻る」の履歴は汚さない
    const timer = setTimeout(() => {
      router.replace(qs ? `/customers?${qs}` : '/customers', { scroll: false })
    }, URL_SYNC_DELAY)
    return () => clearTimeout(timer)
  }, [search, cCard, lastVisitRange, lastVisitDate, sort, router])

  // Cカード種別の選択肢は実データから生成する（既存値が自由記述のため）
  const cCardOptions = useMemo(() => cCardFilterOptions(customers), [customers])

  // URLで指定された種別が実データに無い場合（古いURL等）は「すべて」に戻す
  useEffect(() => {
    if (loading || cCard === C_CARD_FILTER_ALL || cCard === C_CARD_FILTER_NONE) return
    if (!cCardOptions.includes(cCard)) setCCard(C_CARD_FILTER_ALL)
  }, [loading, cCard, cCardOptions])

  const filtered = useMemo(() => {
    const today = new Date()
    const matched = customers.filter((c) =>
      matchesCustomer(c, search) &&
      matchesCCardFilter(c, cCard) &&
      matchesLastVisitRange(c, lastVisitRange, today) &&
      (!lastVisitDate || c.lastVisit === lastVisitDate)
    )
    return sortCustomers(matched, sort)
  }, [customers, search, cCard, lastVisitRange, lastVisitDate, sort])

  const isFiltered =
    !!search.trim() ||
    cCard !== C_CARD_FILTER_ALL ||
    lastVisitRange !== 'all' ||
    !!lastVisitDate

  function clearFilters() {
    setSearch('')
    setCCard(C_CARD_FILTER_ALL)
    setLastVisitRange('all')
    setLastVisitDate('')
  }

  if (loading) return <PageLoading />

  const visible = filtered.slice(0, visibleCount)
  const remaining = filtered.length - visible.length

  return (
    <div className="min-h-screen">
      <Navigation />
      <main className="mx-auto max-w-5xl space-y-4 px-4 py-6 pb-24 md:pb-8">
        <div className="flex items-end gap-3">
          <h1 className="flex-1 text-2xl font-bold tracking-tight">顧客台帳</h1>
          {/* 絞り込みが効いているかを件数で確認できるようにする */}
          <span className="text-sm tabular-nums text-muted-foreground">
            {isFiltered ? `${filtered.length}名 / 全${customers.length}名` : `${customers.length}名登録`}
          </span>
        </div>

        <Card className="space-y-3 p-3 sm:p-4">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="氏名・かな・電話番号・メールで検索"
              aria-label="顧客のフリーワード検索"
              className="h-10 pl-9"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SlidersHorizontal className="size-4 text-muted-foreground" aria-hidden />
            <NativeSelect
              value={cCard}
              onChange={(e) => setCCard(e.target.value)}
              aria-label="Cカード種別で絞り込み"
            >
              <option value={C_CARD_FILTER_ALL}>Cカード：すべて</option>
              <option value={C_CARD_FILTER_NONE}>Cカードなし</option>
              {cCardOptions.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </NativeSelect>

            <NativeSelect
              value={lastVisitRange}
              onChange={(e) => setLastVisitRange(e.target.value as LastVisitRange)}
              aria-label="最終来店日の期間で絞り込み"
            >
              {LAST_VISIT_RANGES.map((r) => (
                <option key={r} value={r}>{LAST_VISIT_RANGE_LABELS[r]}</option>
              ))}
            </NativeSelect>

            <Input
              type="date"
              value={lastVisitDate}
              onChange={(e) => setLastVisitDate(e.target.value)}
              aria-label="最終来店日を指定して絞り込み"
              className="w-auto"
            />

            <NativeSelect
              value={sort}
              onChange={(e) => setSort(e.target.value as CustomerSort)}
              aria-label="並び替え"
              className="sm:ml-auto"
            >
              {CUSTOMER_SORTS.map((s) => (
                <option key={s} value={s}>{CUSTOMER_SORT_LABELS[s]}</option>
              ))}
            </NativeSelect>

            {isFiltered && (
              <Button variant="ghost" onClick={clearFilters} className="text-muted-foreground">
                <X aria-hidden />条件をクリア
              </Button>
            )}
          </div>
        </Card>

        {filtered.length === 0 ? (
          <Card className="flex flex-col items-center gap-2 py-14 text-sm text-muted-foreground">
            <UserX className="size-6" aria-hidden />
            {isFiltered ? '条件に一致する顧客が見つかりません' : '顧客が登録されていません'}
          </Card>
        ) : (
          <>
            <Card className="divide-y overflow-hidden">
              {visible.map((c) => (
                <Link key={c.id} href={`/customers/${c.id}`}
                  className="group flex items-center gap-4 px-4 py-3.5 transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-ocean-100 text-sm font-bold text-ocean-700">
                    {c.lastName.slice(0, 1)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold">{c.lastName} {c.firstName}</span>
                      <span className="text-xs text-muted-foreground">{c.lastNameKana} {c.firstNameKana}</span>
                      {c.hasCCard ? (
                        <Badge variant="outline" className="border-teal-200 bg-teal-50 text-teal-700">{c.cCardType}</Badge>
                      ) : (
                        <Badge variant="outline" className="font-normal text-muted-foreground">Cカードなし</Badge>
                      )}
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      来店 {c.visitCount}回 ・{' '}
                      {c.lastVisit
                        ? `最終 ${c.lastVisit}（${formatLastVisitAgo(c.lastVisit)}）`
                        : '来店実績なし'}
                    </div>
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground/60 transition-transform group-hover:translate-x-0.5" aria-hidden />
                </Link>
              ))}
            </Card>

            {remaining > 0 && (
              <Button variant="outline" className="w-full" onClick={() => setVisibleCount((n) => n + PAGE_SIZE)}>
                さらに表示（残り{remaining}名）
              </Button>
            )}
          </>
        )}
      </main>
    </div>
  )
}

/** URLの値が想定の選択肢に含まれていればそれを、無ければ既定値を返す */
function pickFromUrl<T extends string>(
  value: string | null,
  allowed: readonly T[],
  fallback: T
): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}
