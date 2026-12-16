'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import {
  Check,
  ClipboardList,
  Download,
  PlusCircle,
  Printer,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import AppShell from '@/components/AppShell'
import PermissionGuard from '@/components/PermissionGuard'
import { useAuth, usePermission } from '@/lib/authContext'
import { cancelRosterVisit, fetchRoster } from '@/lib/api'
import { formatCCardSummary, formatLastDiveSummary, formatTotalDives } from '@/lib/diveLevel'
import { toSafeCsvCell } from '@/lib/csv'
import type { RosterEntry } from '@/types'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'

const GENDER_LABELS: Record<string, string> = {
  male: '男性',
  female: '女性',
  other: 'その他',
  unanswered: '未回答',
}

type OptionalColumnKey =
  | 'nameKana'
  | 'diveLevel'
  | 'birthDate'
  | 'age'
  | 'gender'
  | 'address'
  | 'phone'
  | 'emergency'
  | 'staffName'
  | 'checkedInAt'
  | 'checkInMethod'

const COLUMN_LABELS: Record<OptionalColumnKey, string> = {
  nameKana: 'カナ',
  diveLevel: 'ダイブレベル（画面表示のみ）',
  birthDate: '生年月日',
  age: '年齢',
  gender: '性別',
  address: '住所',
  phone: '電話番号',
  emergency: '緊急連絡先',
  staffName: '担当',
  checkedInAt: '受付日時',
  checkInMethod: '受付方法',
}

function toCsv(rows: RosterEntry[]): string {
  const headers = [
    '氏名',
    '氏名（カナ）',
    '生年月日',
    '年齢',
    '性別',
    '住所',
    '電話番号',
    '緊急連絡先',
    '緊急連絡先電話番号',
    'ダイブ日',
    'コース',
    '担当スタッフ',
    '受付日時',
    '受付方法',
    '状態',
    '中止理由',
  ]
  const lines = rows.map((r) =>
    [
      r.name,
      r.nameKana,
      r.birthDate,
      String(r.age),
      GENDER_LABELS[r.gender] || '未回答',
      r.address,
      r.phone,
      r.emergencyContact,
      r.emergencyPhone,
      r.diveDate,
      r.course,
      r.staffName,
      new Date(r.checkedInAt).toLocaleString('ja-JP'),
      r.checkInMethod,
      r.visitCancelled ? '中止（来店対象外）' : '有効',
      r.visitCancelReason ?? '',
    ]
      .map(toSafeCsvCell)
      .join(',')
  )
  // 先頭にBOMを付けてExcelでの文字化けを防ぐ
  return '\uFEFF' + [headers.map(toSafeCsvCell).join(','), ...lines].join('\r\n')
}

export default function RosterPage() {
  return (
    <PermissionGuard permission="roster.read" title="乗船名簿の閲覧権限がありません">
      <RosterContent />
    </PermissionGuard>
  )
}

function RosterContent() {
  const user = useAuth()
  const canWriteRoster = usePermission('roster.write')
  const router = useRouter()
  const [roster, setRoster] = useState<RosterEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [reload, setReload] = useState(0)
  const [search, setSearch] = useState('')
  const [dateFilter, setDateFilter] = useState('')
  const [courseFilter, setCourseFilter] = useState('')
  const [cancelTarget, setCancelTarget] = useState<RosterEntry | null>(null)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [visibleColumns, setVisibleColumns] = useState<Record<OptionalColumnKey, boolean>>({
    nameKana: true,
    diveLevel: true,
    birthDate: true,
    age: true,
    gender: true,
    address: true,
    phone: true,
    emergency: true,
    staffName: true,
    checkedInAt: true,
    checkInMethod: true,
  })

  useEffect(() => {
    if (user === undefined) return
    if (!user) {
      router.push('/login')
      return
    }
    let active = true
    setLoading(true)
    setLoadError(false)
    fetchRoster({ includeDiveLevel: true })
      .then((data) => { if (active) setRoster(data) })
      .catch(() => { if (active) setLoadError(true) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [user, router, reload])

  const courses = useMemo(
    () => Array.from(new Set(roster.map((r) => r.course).filter(Boolean))),
    [roster]
  )

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return roster
      .filter((r) => !dateFilter || r.diveDate === dateFilter)
      .filter((r) => !courseFilter || r.course === courseFilter)
      .filter((r) => {
        if (!q) return true
        return [r.name, r.nameKana, r.phone, r.course, r.staffName, r.address].some((v) =>
          (v ?? '').toLowerCase().includes(q)
        )
      })
      .sort(
        (a, b) => a.diveDate.localeCompare(b.diveDate) || a.checkedInAt.localeCompare(b.checkedInAt)
      )
  }, [roster, dateFilter, courseFilter, search])

  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
  const isFiltered = Boolean(search.trim() || dateFilter || courseFilter)
  const cancelledFilteredCount = useMemo(
    () => filtered.filter((r) => r.visitCancelled).length,
    [filtered]
  )
  const activeFilteredCount = filtered.length - cancelledFilteredCount

  function clearFilters() {
    setSearch('')
    setDateFilter('')
    setCourseFilter('')
  }

  function toggleColumn(key: OptionalColumnKey) {
    setVisibleColumns((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  async function handleConfirmCancelVisit() {
    if (!cancelTarget || cancelling) return
    setCancelling(true)
    try {
      const result = await cancelRosterVisit(cancelTarget.id, cancelReason)
      setRoster((prev) =>
        prev.map((item) => (item.id === result.entry.id ? { ...item, ...result.entry } : item))
      )
      toast.success(
        result.visitReverted
          ? `${cancelTarget.name}様の受付を海況中止とし、来店回数を取り消しました`
          : `${cancelTarget.name}様の受付を海況中止（来店対象外）にしました`
      )
      setCancelTarget(null)
      setCancelReason('')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '来店取り消しに失敗しました')
    } finally {
      setCancelling(false)
    }
  }

  function handleCsvExport() {
    const filename = `名簿_${dateFilter || 'all'}.csv`
    const blob = new Blob([toCsv(filtered)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
    toast.success(`${filename} を出力しました（${filtered.length}件）`)
  }

  function handlePdfExport() {
    // 専用ライブラリを追加せず、印刷用レイアウトからブラウザの「PDFに保存」機能を利用する
    window.print()
  }

  if (loading) {
    return (
      <AppShell title="名簿">
        <div className="space-y-4">
          <Skeleton className="h-12 w-72" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-96 w-full rounded-lg" />
        </div>
      </AppShell>
    )
  }

  if (loadError) {
    return (
      <AppShell title="名簿">
        <div className="space-y-3 rounded-xl border border-rose-200 bg-rose-50 p-4">
          <p role="alert" className="text-sm text-rose-900">名簿を読み込めませんでした。通信状態を確認して再試行してください。</p>
          <Button type="button" variant="outline" onClick={() => setReload((value) => value + 1)}>再試行</Button>
        </div>
      </AppShell>
    )
  }

  return (
    <AppShell
      title="名簿"
      subtitle={isFiltered ? `${filtered.length}件 / 全${roster.length}件` : `全${roster.length}件`}
      actions={
        <div className="flex items-center gap-2 print:hidden">
          <Button type="button" variant="outline" size="sm" onClick={handleCsvExport}>
            <Download className="h-3.5 w-3.5 text-ocean-600" />
            <span>CSV出力</span>
          </Button>
          <Button type="button" size="sm" onClick={handlePdfExport}>
            <Printer className="h-3.5 w-3.5" />
            <span>PDF出力</span>
          </Button>
        </div>
      }
    >
      <p className="text-xs text-slate-500 print:hidden">
        沖縄水上安全条例の備付け要件に基づく参加者名簿（永続化済みの記録のみ表示）
      </p>

      <style media="print">{'@page { size: landscape; }'}</style>
      {/* 印刷時のみ表示する帳票タイトル */}
      <div className="hidden print:block mb-3">
        <h1 className="text-lg font-bold text-slate-900">
          参加者名簿{dateFilter ? `（${dateFilter}）` : ''}
        </h1>
        <p className="text-xs text-slate-600">
          沖縄水上安全条例に基づく参加者名簿 ／{' '}
          {cancelledFilteredCount > 0
            ? `有効${activeFilteredCount}名（中止${cancelledFilteredCount}名）`
            : `${activeFilteredCount}名`}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="氏名・カナ・電話・コースで検索..."
            aria-label="名簿のフリーワード検索"
            className="h-8 w-full max-w-[240px] rounded-md text-xs sm:text-sm"
          />

          <Input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            aria-label="ダイブ日で絞り込み"
            className="h-8 w-36 rounded-md text-xs"
          />
          <Button
            type="button"
            size="sm"
            variant={dateFilter === today ? 'default' : 'outline'}
            aria-pressed={dateFilter === today}
            onClick={() => setDateFilter((current) => current === today ? '' : today)}
          >
            今日だけ
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 border-dashed px-2.5 text-xs font-medium"
              >
                <PlusCircle className="h-3.5 w-3.5 text-slate-500" />
                <span>コース</span>
                {courseFilter && (
                  <>
                    <span className="mx-1 h-3.5 w-px bg-slate-200" />
                    <Badge variant="secondary" className="rounded px-1.5 py-0 text-[11px]">
                      {courseFilter}
                    </Badge>
                  </>
                )}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              <DropdownMenuLabel>コースで絞り込み</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => setCourseFilter('')}>
                <Check
                  className={cn(
                    'h-3.5 w-3.5',
                    courseFilter === '' ? 'opacity-100 text-ocean-600' : 'opacity-0'
                  )}
                />
                <span>すべてのコース</span>
              </DropdownMenuItem>
              {courses.length > 0 && <DropdownMenuSeparator />}
              {courses.map((c) => (
                <DropdownMenuItem key={c} onSelect={() => setCourseFilter(c)}>
                  <Check
                    className={cn(
                      'h-3.5 w-3.5',
                      courseFilter === c ? 'opacity-100 text-ocean-600' : 'opacity-0'
                    )}
                  />
                  <span className="truncate">{c}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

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

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 px-2.5 text-xs"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>表示列</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuLabel>画面の表示列（印刷時は全列出力）</DropdownMenuLabel>
            {(Object.keys(COLUMN_LABELS) as OptionalColumnKey[]).map((key) => (
              <DropdownMenuItem
                key={key}
                role="menuitemcheckbox"
                aria-checked={visibleColumns[key]}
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

      {/* 名簿データテーブル */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white print:overflow-visible print:rounded-none print:border-none">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2.5 py-16 text-center">
            <ClipboardList className="h-6 w-6 text-slate-300" />
            <p className="text-sm font-medium text-slate-600">対象の名簿データはありません</p>
            {isFiltered && (
              <Button type="button" variant="outline" size="sm" onClick={clearFilters}>
                条件をリセット
              </Button>
            )}
          </div>
        ) : (
          <table className="w-full border-collapse text-left text-sm print:table-fixed print:text-[9px] print:[&_td]:break-words print:[&_td]:whitespace-normal print:[&_td]:px-0.5 print:[&_td]:py-1 print:[&_th]:whitespace-normal print:[&_th]:px-0.5">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/60 text-xs font-medium text-slate-500 print:bg-slate-100">
                <th className="whitespace-nowrap py-2.5 pl-4 pr-3 font-medium">氏名</th>
                <th className={cn('whitespace-nowrap px-3 py-2.5 font-medium', !visibleColumns.nameKana && 'hidden print:table-cell')}>
                  カナ
                </th>
                <th className={cn('whitespace-nowrap px-3 py-2.5 font-medium', !visibleColumns.birthDate && 'hidden print:table-cell')}>
                  生年月日
                </th>
                <th className={cn('whitespace-nowrap px-3 py-2.5 font-medium', !visibleColumns.age && 'hidden print:table-cell')}>
                  年齢
                </th>
                <th className={cn('whitespace-nowrap px-3 py-2.5 font-medium', !visibleColumns.gender && 'hidden print:table-cell')}>
                  性別
                </th>
                <th className={cn('whitespace-nowrap px-3 py-2.5 font-medium', !visibleColumns.address && 'hidden print:table-cell')}>
                  住所
                </th>
                <th className={cn('whitespace-nowrap px-3 py-2.5 font-medium', !visibleColumns.phone && 'hidden print:table-cell')}>
                  電話番号
                </th>
                <th className={cn('whitespace-nowrap px-3 py-2.5 font-medium', !visibleColumns.emergency && 'hidden print:table-cell')}>
                  緊急連絡先
                </th>
                <th className="whitespace-nowrap px-3 py-2.5 font-medium">ダイブ日</th>
                <th className="whitespace-nowrap px-3 py-2.5 font-medium">コース</th>
                <th className={cn('whitespace-nowrap px-3 py-2.5 font-medium print:hidden', !visibleColumns.diveLevel && 'hidden')}>
                  ダイブレベル
                </th>
                <th className={cn('whitespace-nowrap px-3 py-2.5 font-medium', !visibleColumns.staffName && 'hidden print:table-cell')}>
                  担当
                </th>
                <th className={cn('whitespace-nowrap px-3 py-2.5 font-medium', !visibleColumns.checkedInAt && 'hidden print:table-cell')}>
                  受付日時
                </th>
                <th className={cn('whitespace-nowrap py-2.5 pl-3 pr-4 font-medium', !visibleColumns.checkInMethod && 'hidden print:table-cell')}>
                  方法
                </th>
                {canWriteRoster && (
                  <th className="whitespace-nowrap py-2.5 pl-2 pr-4 text-right font-medium print:hidden">
                    操作
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((r) => (
                <tr key={r.id} className={cn('transition-colors hover:bg-slate-50/90', r.visitCancelled && 'bg-slate-50/70 text-slate-400')}>
                  <td className="whitespace-nowrap py-3 pl-4 pr-3 font-medium text-slate-900">
                    <div className="flex items-center gap-1.5">
                      <span className={cn(r.visitCancelled && 'line-through text-slate-400')}>{r.name}</span>
                      {r.visitCancelled && (
                        <Badge variant="outline" className="rounded-md border-amber-300 bg-amber-50 text-[10px] text-amber-800 print:border-0 print:bg-transparent">
                          中止（来店対象外）
                        </Badge>
                      )}
                    </div>
                    {r.visitCancelled && r.visitCancelReason && (
                      <div className="mt-0.5 text-[11px] font-normal text-slate-500">
                        理由：{r.visitCancelReason}
                      </div>
                    )}
                  </td>
                  <td className={cn('whitespace-nowrap px-3 py-3 text-xs text-slate-500', !visibleColumns.nameKana && 'hidden print:table-cell')}>
                    {r.nameKana}
                  </td>
                  <td className={cn('whitespace-nowrap px-3 py-3 font-mono text-xs text-slate-600', !visibleColumns.birthDate && 'hidden print:table-cell')}>
                    {r.birthDate}
                  </td>
                  <td className={cn('whitespace-nowrap px-3 py-3 text-xs text-slate-700', !visibleColumns.age && 'hidden print:table-cell')}>
                    {r.age}
                  </td>
                  <td className={cn('whitespace-nowrap px-3 py-3 text-xs text-slate-700', !visibleColumns.gender && 'hidden print:table-cell')}>
                    {GENDER_LABELS[r.gender] || '未回答'}
                  </td>
                  <td className={cn('whitespace-nowrap px-3 py-3 text-xs text-slate-600', !visibleColumns.address && 'hidden print:table-cell')}>
                    {r.address}
                  </td>
                  <td className={cn('whitespace-nowrap px-3 py-3 font-mono text-xs text-slate-600', !visibleColumns.phone && 'hidden print:table-cell')}>
                    {r.phone}
                  </td>
                  <td className={cn('whitespace-nowrap px-3 py-3 text-xs text-slate-600', !visibleColumns.emergency && 'hidden print:table-cell')}>
                    {r.emergencyContact} / {r.emergencyPhone}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 font-mono text-xs font-medium text-slate-800">
                    {r.diveDate}
                  </td>
                  <td className="whitespace-nowrap px-3 py-3 text-xs text-slate-700">
                    {r.course}
                  </td>
                  <td className={cn('whitespace-nowrap px-3 py-3 text-xs text-slate-700 print:hidden', !visibleColumns.diveLevel && 'hidden')}>
                    <div className={cn('font-medium', r.visitCancelled ? 'text-slate-400' : 'text-slate-800')}>
                      経験 {formatTotalDives(r.totalDives)}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {formatCCardSummary(r)}
                      {r.lastDivePeriod?.trim() ? ` · 最終 ${formatLastDiveSummary(r)}` : ''}
                    </div>
                  </td>
                  <td className={cn('whitespace-nowrap px-3 py-3 text-xs text-slate-600', !visibleColumns.staffName && 'hidden print:table-cell')}>
                    {r.staffName}
                  </td>
                  <td className={cn('whitespace-nowrap px-3 py-3 font-mono text-xs text-slate-500', !visibleColumns.checkedInAt && 'hidden print:table-cell')}>
                    {new Date(r.checkedInAt).toLocaleString('ja-JP')}
                  </td>
                  <td className={cn('whitespace-nowrap py-3 pl-3 pr-4', !visibleColumns.checkInMethod && 'hidden print:table-cell')}>
                    <Badge variant="outline" className="rounded-md text-[11px] print:inline print:border-0 print:p-0 print:text-[9px]">
                      {r.checkInMethod}
                    </Badge>
                  </td>
                  {canWriteRoster && (
                    <td className="whitespace-nowrap py-3 pl-2 pr-4 text-right print:hidden">
                      {!r.visitCancelled ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => {
                            setCancelTarget(r)
                            setCancelReason('海況不良により中止')
                          }}
                        >
                          海況中止
                        </Button>
                      ) : (
                        <span className="text-[11px] text-slate-400">取消済</span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <AlertDialog
        open={Boolean(cancelTarget)}
        onOpenChange={(open) => {
          if (!open && !cancelling) {
            setCancelTarget(null)
            setCancelReason('')
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>海況中止・来店取り消しにしますか？</AlertDialogTitle>
            <AlertDialogDescription>
              {cancelTarget
                ? `${cancelTarget.name}様（${cancelTarget.diveDate} / ${cancelTarget.course}）の受付を来店対象外にし、加算済みの来店回数・最終来店日を取り消します。名簿の履歴自体は残ります。`
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-1.5">
            <label htmlFor="roster-cancel-reason" className="block text-xs font-medium text-slate-600">
              理由（任意）
            </label>
            <Input
              id="roster-cancel-reason"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              maxLength={200}
              placeholder="例: 台風のため海況中止"
            />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={cancelling}>キャンセル</AlertDialogCancel>
            <AlertDialogAction
              disabled={cancelling}
              onClick={(e) => {
                e.preventDefault()
                void handleConfirmCancelVisit()
              }}
              className="bg-amber-600 text-white hover:bg-amber-700"
            >
              {cancelling ? '処理中…' : '来店対象外にする'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  )
}
