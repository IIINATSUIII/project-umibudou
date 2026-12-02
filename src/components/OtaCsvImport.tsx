'use client'

import { useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  Upload,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { importOtaCsv, type OtaCsvImportResult, type OtaCsvRow } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Badge, type BadgeProps } from '@/components/ui/badge'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Card } from '@/components/ui/card'

const MAX_FILE_BYTES = 2 * 1024 * 1024

const STATUS_LABELS: Record<
  OtaCsvRow['status'],
  { label: string; variant: BadgeProps['variant'] }
> = {
  ready: { label: '取込予定', variant: 'ocean' },
  imported: { label: '取込済', variant: 'success' },
  duplicate: { label: '重複', variant: 'secondary' },
  invalid: { label: '不正', variant: 'destructive' },
}

/** OTAのCSVはUTF-8とShift_JISが混在するため、UTF-8として読めなければShift_JISで読む */
export function decodeCsvBytes(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('shift_jis').decode(bytes)
  }
}

/**
 * 予約管理（SC-03）の「CSV取込」。ファイル選択 → 確認（保存しない判定） → 取込 → 結果表示。
 * 不正・重複の行は取り込まず、行番号と理由を表示する（MSG-14）。
 */
export default function OtaCsvImport({ onImported }: { onImported: () => void }) {
  const [fileName, setFileName] = useState('')
  const [csv, setCsv] = useState('')
  const [result, setResult] = useState<OtaCsvImportResult | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  function reset() {
    setFileName('')
    setCsv('')
    setResult(null)
    setError('')
  }

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    reset()
    setFileName(file.name)
    if (file.size > MAX_FILE_BYTES) {
      setError('CSVファイルの形式が正しくありません。 ファイルが大きすぎます（2MBまで）')
      return
    }
    setBusy(true)
    try {
      const text = decodeCsvBytes(await file.arrayBuffer())
      setCsv(text)
      setResult(await importOtaCsv(text, true))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSVを読み込めませんでした')
    } finally {
      setBusy(false)
    }
  }

  async function handleImport() {
    setBusy(true)
    setError('')
    try {
      const imported = await importOtaCsv(csv, false)
      setResult(imported)
      if (imported.imported > 0) {
        toast.success(`${imported.imported}件の予約を取り込みました`)
        onImported()
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'CSVを取り込めませんでした'
      setError(msg)
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }

  const open = Boolean(fileName)
  const problemRows =
    result?.rows.filter((row) => row.status === 'invalid' || row.status === 'duplicate') ?? []

  return (
    <>
      <label className="inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-sm font-medium text-slate-700 shadow-sm transition-colors hover:bg-slate-50 hover:text-slate-900">
        <Upload className="h-4 w-4 text-ocean-600" />
        <span>CSV取込</span>
        <input type="file" accept=".csv,text/csv" className="hidden" onChange={handleFile} />
      </label>

      {open && (
        <Card aria-label="CSV取込" className="basis-full p-4 space-y-3 border-ocean-200/80">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-800 break-all">
              <FileSpreadsheet className="h-4 w-4 shrink-0 text-ocean-600" />
              <span>{fileName}</span>
            </h2>
            <Button type="button" variant="ghost" size="iconSm" onClick={reset} aria-label="閉じる">
              <X className="h-4 w-4" />
            </Button>
          </div>

          {busy && (
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin text-ocean-600" />
              <span>CSVを解析・処理しています…</span>
            </div>
          )}

          {error && (
            <Alert variant="destructive" role="alert">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {result && (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant={result.dryRun ? 'ocean' : 'success'}>
                  {!result.dryRun && <CheckCircle2 className="h-3 w-3" />}
                  {result.dryRun
                    ? `取込予定 ${result.ready}件`
                    : `${result.imported}件を取り込みました`}
                </Badge>
                <Badge variant="secondary">重複 {result.duplicates}件</Badge>
                <Badge variant={result.invalid > 0 ? 'destructive' : 'outline'}>
                  不正 {result.invalid}件
                </Badge>
              </div>

              {result.invalid > 0 && (
                <Alert variant="destructive" role="alert">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>
                    CSVファイルの形式が正しくありません。不正な行は取り込みません。内容を確認してください。
                  </AlertDescription>
                </Alert>
              )}

              {problemRows.length > 0 && (
                <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50/50 text-xs">
                  {problemRows.map((row) => (
                    <li key={row.line} className="flex items-start gap-2.5 px-3 py-2.5">
                      <Badge variant={STATUS_LABELS[row.status].variant} className="shrink-0">
                        {STATUS_LABELS[row.status].label}
                      </Badge>
                      <span className="min-w-0">
                        <span className="font-mono font-semibold text-slate-700">{row.line}行目</span>
                        {row.guestName && <span className="ml-1.5 font-medium text-slate-800">{row.guestName}</span>}
                        {row.diveDate && <span className="ml-1.5 text-slate-500">{row.diveDate}</span>}
                        <span className="mt-0.5 block text-slate-600">{row.messages.join('／')}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex items-center gap-2 pt-1">
                {result.dryRun && result.ready > 0 && (
                  <Button type="button" onClick={handleImport} disabled={busy} size="sm">
                    {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {result.ready}件を取り込む
                  </Button>
                )}
                {result.dryRun && result.ready === 0 && (
                  <p className="text-sm text-slate-500">取り込める予約はありません。</p>
                )}
                <Button type="button" variant="outline" size="sm" onClick={reset}>
                  閉じる
                </Button>
              </div>
            </>
          )}
        </Card>
      )}
    </>
  )
}
