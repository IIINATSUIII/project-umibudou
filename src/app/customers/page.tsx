'use client'

import { Suspense, useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Award,
  Check,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Copy,
  ExternalLink,
  MoreHorizontal,
  PlusCircle,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import AppShell from '@/components/AppShell'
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
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input, Select } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

const URL_SYNC_DELAY = 250
const DEFAULT_SORT: CustomerSort = 'lastVisitDesc'
const PAGE_SIZE_OPTIONS = [10, 20, 50] as const

type ColumnKey = 'kana' | 'phone' | 'email' | 'cCard' | 'visitCount' | 'lastVisit'

const COLUMN_LABELS: Record<ColumnKey, string> = {
  kana: 'ふりがな',
  phone: '電話番号',
  email: 'メール',
  cCard: 'Cカード',
  visitCount: '来店回数',
  lastVisit: '最終来店',
}

function LoadingScreen() {
  return (
    <AppShell title="顧客台帳">
      <div className="space-y-4">
        <Skeleton className="h-12 w-64" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-96 w-full rounded-lg" />
      </div>
    </AppShell>
  )
}

export default function CustomersPage() {
  return (
    <Suspense fallback={<LoadingScreen />}>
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

  const [search, setSearch] = useState(() => searchParams.get('q') ?? '')
  const [cCard, setCCard] = useState(() => searchParams.get('ccard') ?? C_CARD_FILTER_ALL)
  const [lastVisitRange, setLastVisitRange] = useState<LastVisitRange>(() =>
    pickFromUrl(searchParams.get('range'), LAST_VISIT_RANGES, 'all')
  )
  const [lastVisitDate, setLastVisitDate] = useState(() => searchParams.get('date') ?? '')
  const [sort, setSort] = useState<CustomerSort>(() =>
    pickFromUrl(searchParams.get('sort'), CUSTOMER_SORTS, DEFAULT_SORT)
  )

  // Shadcn Admin Users 風テーブル状態（選択・ページング・表示列）
  const [pageSize, setPageSize] = useState<number>(10)
  const [page, setPage] = useState(1)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [visibleColumns, setVisibleColumns] = useState<Record<ColumnKey, boolean>>({
    kana: true,
    phone: true,
    email: true,
    cCard: true,
    visitCount: true,
    lastVisit: true,
  })

  useEffect(() => {
    if (user === undefined) return
    if (!user) {
      router.push('/login')
      return
    }
    fetchCustomers().then((data) => {
      setCustomers(data)
      setLoading(false)
    })
  }, [user, router])

  useEffect(() => {
    setPage(1)
  }, [search, cCard, lastVisitRange, lastVisitDate, sort, pageSize])

  useEffect(() => {
    const params = new URLSearchParams()
    if (search.trim()) params.set('q', search)
    if (cCard !== C_CARD_FILTER_ALL) params.set('ccard', cCard)
    if (lastVisitRange !== 'all') params.set('range', lastVisitRange)
    if (lastVisitDate) params.set('date', lastVisitDate)
    if (sort !== DEFAULT_SORT) params.set('sort', sort)
    const qs = params.toString()

    const timer = setTimeout(() => {
      router.replace(qs ? `/customers?${qs}` : '/customers', { scroll: false })
    }, URL_SYNC_DELAY)
    return () => clearTimeout(timer)
  }, [search, cCard, lastVisitRange, lastVisitDate, sort, router])

  const cCardOptions = useMemo(() => cCardFilterOptions(customers), [customers])

  useEffect(() => {
    if (loading || cCard === C_CARD_FILTER_ALL || cCard === C_CARD_FILTER_NONE) return
    if (!cCardOptions.includes(cCard)) setCCard(C_CARD_FILTER_ALL)
  }, [loading, cCard, cCardOptions])

  const filtered = useMemo(() => {
    const today = new Date()
    const matched = customers.filter(
      (c) =>
        matchesCustomer(c, search) &&
        matchesCCardFilter(c, cCard) &&
        matchesLastVisitRange(c, lastVisitRange, today) &&
        (!lastVisitDate || c.lastVisit === lastVisitDate)
    )
    return sortCustomers(matched, sort)
  }, [customers, search, cCard, lastVisitRange, lastVisitDate, sort])

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const pageItems = filtered.slice((safePage - 1) * pageSize, safePage * pageSize)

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

  function toggleColumn(key: ColumnKey) {
    setVisibleColumns((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const allOnPageSelected =
    pageItems.length > 0 && pageItems.every((item) => selectedIds.has(item.id))

  function toggleSelectAllPage() {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (allOnPageSelected) {
        pageItems.forEach((item) => next.delete(item.id))
      } else {
        pageItems.forEach((item) => next.add(item.id))
      }
      return next
    })
  }

  function toggleSelectRow(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text)
      toast.success(`${label}をコピーしました`)
    } catch {
      toast.error('コピーに失敗しました')
    }
  }

  function renderSortIcon(target: CustomerSort) {
    if (sort === target) {
      return target === 'kanaAsc' ? (
        <ArrowUp className="h-3.5 w-3.5 text-slate-900" />
      ) : (
        <ArrowDown className="h-3.5 w-3.5 text-slate-900" />
      )
    }
    return <ArrowUpDown className="h-3.5 w-3.5 text-slate-400" />
  }

  if (loading) return <LoadingScreen />

  const cCardActiveLabel =
    cCard === C_CARD_FILTER_ALL
      ? null
      : cCard === C_CARD_FILTER_NONE
        ? 'Cカードなし'
        : cCard

  const selectedInFiltered = filtered.filter((c) => selectedIds.has(c.id)).length

  return (
    <AppShell
      title="顧客台帳"
      subtitle={
        isFiltered
          ? `${filtered.length}名 / 全${customers.length}名`
          : `${customers.length}名登録`
      }
    >
      {/* Shadcn Admin Users 風ページヘッダー */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
            顧客一覧
          </h2>
          <p className="mt-0.5 text-sm text-slate-500">
            顧客情報・Cカード・来店履歴を検索・管理します。
          </p>
        </div>
        <Badge variant="secondary" className="px-3 py-1 text-xs font-medium">
          全 {customers.length} 名
        </Badge>
      </div>

      {/* Shadcn Admin Users 風ツールバー（検索 + 点線ファセットフィルタ + View 列切替） */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="顧客を検索..."
            aria-label="顧客のフリーワード検索"
            className="h-8 w-full max-w-[240px] rounded-md text-xs sm:text-sm"
          />

          {/* ファセットフィルタ: Cカード */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 border-dashed px-2.5 text-xs font-medium"
              >
                <PlusCircle className="h-3.5 w-3.5 text-slate-500" />
                <span>Cカード</span>
                {cCardActiveLabel && (
                  <>
                    <span className="mx-1 h-3.5 w-px bg-slate-200" />
                    <Badge variant="secondary" className="rounded px-1.5 py-0 text-[11px]">
                      {cCardActiveLabel}
                    </Badge>
                  </>
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              <DropdownMenuLabel>Cカード種別</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => setCCard(C_CARD_FILTER_ALL)}>
                <Check
                  className={cn(
                    'h-3.5 w-3.5',
                    cCard === C_CARD_FILTER_ALL ? 'opacity-100 text-ocean-600' : 'opacity-0'
                  )}
                />
                <span>すべて</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setCCard(C_CARD_FILTER_NONE)}>
                <Check
                  className={cn(
                    'h-3.5 w-3.5',
                    cCard === C_CARD_FILTER_NONE ? 'opacity-100 text-ocean-600' : 'opacity-0'
                  )}
                />
                <span>Cカードなし</span>
              </DropdownMenuItem>
              {cCardOptions.length > 0 && <DropdownMenuSeparator />}
              {cCardOptions.map((opt) => (
                <DropdownMenuItem key={opt} onSelect={() => setCCard(opt)}>
                  <Check
                    className={cn(
                      'h-3.5 w-3.5',
                      cCard === opt ? 'opacity-100 text-ocean-600' : 'opacity-0'
                    )}
                  />
                  <span>{opt}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* ファセットフィルタ: 最終来店期間 */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 border-dashed px-2.5 text-xs font-medium"
              >
                <PlusCircle className="h-3.5 w-3.5 text-slate-500" />
                <span>最終来店</span>
                {lastVisitRange !== 'all' && (
                  <>
                    <span className="mx-1 h-3.5 w-px bg-slate-200" />
                    <Badge variant="secondary" className="rounded px-1.5 py-0 text-[11px]">
                      {LAST_VISIT_RANGE_LABELS[lastVisitRange]}
                    </Badge>
                  </>
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              <DropdownMenuLabel>最終来店期間</DropdownMenuLabel>
              {LAST_VISIT_RANGES.map((r) => (
                <DropdownMenuItem key={r} onSelect={() => setLastVisitRange(r)}>
                  <Check
                    className={cn(
                      'h-3.5 w-3.5',
                      lastVisitRange === r ? 'opacity-100 text-ocean-600' : 'opacity-0'
                    )}
                  />
                  <span>{LAST_VISIT_RANGE_LABELS[r]}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {/* 日付ピンポイント指定 */}
          <Input
            type="date"
            value={lastVisitDate}
            onChange={(e) => setLastVisitDate(e.target.value)}
            aria-label="最終来店日を指定して絞り込み"
            className="h-8 w-36 rounded-md text-xs"
          />

          {isFiltered && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={clearFilters}
              className="h-8 px-2.5 text-xs text-slate-600"
            >
              <span>リセット</span>
              <X className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>

        {/* 右側: 並び替え + 表示列 (View) */}
        <div className="flex items-center gap-2">
          <Select
            value={sort}
            onChange={(e) => setSort(e.target.value as CustomerSort)}
            aria-label="並び替え"
            className="h-8 rounded-md text-xs"
          >
            {CUSTOMER_SORTS.map((s) => (
              <option key={s} value={s}>
                {CUSTOMER_SORT_LABELS[s]}
              </option>
            ))}
          </Select>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="hidden h-8 px-2.5 text-xs md:inline-flex"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>表示列</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuLabel>列の表示切替</DropdownMenuLabel>
              {(Object.keys(COLUMN_LABELS) as ColumnKey[]).map((key) => (
                <DropdownMenuItem
                  key={key}
                  onSelect={(e) => {
                    e.preventDefault()
                    toggleColumn(key)
                  }}
                >
                  <Check
                    className={cn(
                      'h-3.5 w-3.5',
                      visibleColumns[key] ? 'opacity-100 text-ocean-600' : 'opacity-0'
                    )}
                  />
                  <span>{COLUMN_LABELS[key]}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {/* データテーブル本体（Shadcn Admin Users スタイル） */}
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2.5 py-16 text-center">
            <Users className="h-6 w-6 text-slate-300" />
            <p className="text-sm font-medium text-slate-600">
              {isFiltered ? '条件に一致する顧客が見つかりません' : '顧客が登録されていません'}
            </p>
            {isFiltered && (
              <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
                条件をリセット
              </Button>
            )}
          </div>
        ) : (
          <>
            {/* デスクトップデータテーブル */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-500">
                    <th className="w-10 py-2.5 pl-4 pr-2">
                      <input
                        type="checkbox"
                        checked={allOnPageSelected}
                        onChange={toggleSelectAllPage}
                        aria-label="表示中の顧客をすべて選択"
                        className="h-4 w-4 rounded border-slate-300 accent-ocean-600"
                      />
                    </th>
                    <th className="px-3 py-2.5 font-medium">
                      <button
                        type="button"
                        onClick={() => setSort('kanaAsc')}
                        className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-slate-200/60 hover:text-slate-900"
                      >
                        <span>氏名</span>
                        {renderSortIcon('kanaAsc')}
                      </button>
                    </th>
                    {visibleColumns.kana && <th className="px-3 py-2.5 font-medium">ふりがな</th>}
                    {visibleColumns.phone && <th className="px-3 py-2.5 font-medium">電話番号</th>}
                    {visibleColumns.email && <th className="px-3 py-2.5 font-medium">メール</th>}
                    {visibleColumns.cCard && <th className="px-3 py-2.5 font-medium">Cカード</th>}
                    {visibleColumns.visitCount && (
                      <th className="px-3 py-2.5 font-medium">
                        <button
                          type="button"
                          onClick={() => setSort('visitCountDesc')}
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-slate-200/60 hover:text-slate-900"
                        >
                          <span>来店回数</span>
                          {renderSortIcon('visitCountDesc')}
                        </button>
                      </th>
                    )}
                    {visibleColumns.lastVisit && (
                      <th className="px-3 py-2.5 font-medium">
                        <button
                          type="button"
                          onClick={() => setSort('lastVisitDesc')}
                          className="inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-slate-200/60 hover:text-slate-900"
                        >
                          <span>最終来店</span>
                          {renderSortIcon('lastVisitDesc')}
                        </button>
                      </th>
                    )}
                    <th className="w-12 py-2.5 pl-2 pr-4 text-right font-medium" aria-label="操作" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {pageItems.map((c) => {
                    const selected = selectedIds.has(c.id)
                    return (
                      <tr
                        key={c.id}
                        data-state={selected ? 'selected' : undefined}
                        className={cn(
                          'transition-colors hover:bg-slate-50/90',
                          selected && 'bg-ocean-50/40'
                        )}
                      >
                        <td className="py-3 pl-4 pr-2">
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggleSelectRow(c.id)}
                            aria-label={`${c.lastName} ${c.firstName}を選択`}
                            className="h-4 w-4 rounded border-slate-300 accent-ocean-600"
                          />
                        </td>
                        <td className="whitespace-nowrap px-3 py-3">
                          <Link
                            href={`/customers/${c.id}`}
                            className="font-medium text-slate-900 hover:text-ocean-700 hover:underline underline-offset-2"
                          >
                            {c.lastName} {c.firstName}
                          </Link>
                        </td>
                        {visibleColumns.kana && (
                          <td className="whitespace-nowrap px-3 py-3 text-xs text-slate-500">
                            {c.lastNameKana} {c.firstNameKana}
                          </td>
                        )}
                        {visibleColumns.phone && (
                          <td className="whitespace-nowrap px-3 py-3 font-mono text-xs text-slate-600">
                            {c.phone || '—'}
                          </td>
                        )}
                        {visibleColumns.email && (
                          <td className="max-w-[200px] truncate px-3 py-3 text-xs text-slate-500">
                            {c.email || '—'}
                          </td>
                        )}
                        {visibleColumns.cCard && (
                          <td className="whitespace-nowrap px-3 py-3">
                            {c.hasCCard ? (
                              <Badge variant="teal" className="rounded-md px-2 py-0.5 text-[11px]">
                                <Award className="h-3 w-3" />
                                <span>{c.cCardType || 'Cカードあり'}</span>
                              </Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="rounded-md px-2 py-0.5 text-[11px] text-slate-400"
                              >
                                なし
                              </Badge>
                            )}
                          </td>
                        )}
                        {visibleColumns.visitCount && (
                          <td className="whitespace-nowrap px-3 py-3 text-xs font-semibold text-slate-700">
                            {c.visitCount}回
                          </td>
                        )}
                        {visibleColumns.lastVisit && (
                          <td className="whitespace-nowrap px-3 py-3 text-xs text-slate-600">
                            {c.lastVisit ? (
                              <>
                                <span className="font-mono">{c.lastVisit}</span>
                                <span className="ml-1.5 text-slate-400">
                                  ({formatLastVisitAgo(c.lastVisit)})
                                </span>
                              </>
                            ) : (
                              <span className="text-slate-400">実績なし</span>
                            )}
                          </td>
                        )}
                        <td className="py-3 pl-2 pr-4 text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="iconSm"
                                aria-label={`${c.lastName} ${c.firstName}の操作メニュー`}
                                className="h-7 w-7 text-slate-500"
                              >
                                <MoreHorizontal className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuLabel>操作</DropdownMenuLabel>
                              <DropdownMenuItem onSelect={() => router.push(`/customers/${c.id}`)}>
                                <ExternalLink className="h-3.5 w-3.5 text-ocean-600" />
                                <span>詳細・編集を開く</span>
                              </DropdownMenuItem>
                              {c.phone && (
                                <DropdownMenuItem
                                  onSelect={() => void copyText(c.phone, '電話番号')}
                                >
                                  <Copy className="h-3.5 w-3.5 text-slate-500" />
                                  <span>電話番号をコピー</span>
                                </DropdownMenuItem>
                              )}
                              {c.email && (
                                <DropdownMenuItem
                                  onSelect={() => void copyText(c.email, 'メールアドレス')}
                                >
                                  <Copy className="h-3.5 w-3.5 text-slate-500" />
                                  <span>メールをコピー</span>
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* モバイルカード一覧 */}
            <div className="divide-y divide-slate-100 md:hidden">
              {pageItems.map((c) => (
                <Link
                  key={c.id}
                  href={`/customers/${c.id}`}
                  className="flex items-center gap-3 px-4 py-3.5 transition-colors hover:bg-slate-50"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-slate-900">
                        {c.lastName} {c.firstName}
                      </span>
                      {c.hasCCard && (
                        <Badge variant="teal" className="rounded-md text-[10px]">
                          {c.cCardType || 'Cカード'}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                      <span>来店 {c.visitCount}回</span>
                      <span>{c.lastVisit ? `最終 ${c.lastVisit}` : '実績なし'}</span>
                      {c.phone && <span className="font-mono text-slate-400">{c.phone}</span>}
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" />
                </Link>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Shadcn Admin Users 風ページネーションフッター */}
      {filtered.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-slate-500">
          <div>
            {filtered.length}件中 {selectedInFiltered}件選択
          </div>

          <div className="flex flex-wrap items-center gap-4 sm:gap-6">
            <div className="flex items-center gap-2">
              <span>表示件数</span>
              <Select
                value={String(pageSize)}
                onChange={(e) => setPageSize(Number(e.target.value))}
                aria-label="1ページの表示件数"
                className="h-8 w-16 rounded-md px-2 text-xs"
              >
                {PAGE_SIZE_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </div>

            <div className="font-medium text-slate-700">
              ページ {safePage} / {totalPages}
            </div>

            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="iconSm"
                disabled={safePage <= 1}
                onClick={() => setPage(1)}
                aria-label="最初のページ"
                className="h-8 w-8"
              >
                <ChevronsLeft className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="iconSm"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                aria-label="前のページ"
                className="h-8 w-8"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="iconSm"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                aria-label="次のページ"
                className="h-8 w-8"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="iconSm"
                disabled={safePage >= totalPages}
                onClick={() => setPage(totalPages)}
                aria-label="最後のページ"
                className="h-8 w-8"
              >
                <ChevronsRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  )
}

function pickFromUrl<T extends string>(
  value: string | null,
  allowed: readonly T[],
  fallback: T
): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}
