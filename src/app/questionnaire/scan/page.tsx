'use client'

import { useCallback, useEffect, useRef, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  ClipboardCheck,
  Loader2,
  QrCode,
  RefreshCw,
  Search,
  UserCheck,
  UserPlus,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import AppShell from '@/components/AppShell'
import StaffQuestionnaireCheck from '@/components/StaffQuestionnaireCheck'
import CheckinInbox from '@/components/CheckinInbox'
import MobileCheckinSetup from '@/components/MobileCheckinSetup'
import { staffLoginUrl } from '@/lib/staffLoginDestination'
import { useAuth } from '@/lib/authContext'
import {
  addRoster,
  fetchCustomers,
  fetchQuestionnaireById,
  fetchQuestionnaires,
  fetchReservations,
} from '@/lib/api'
import type { Customer, QuestionnaireData, Reservation } from '@/types'
import { matchesQuestionnaire } from '@/lib/questionnaireUtils'
import { getQuestionnaireScanError } from '@/lib/questionnaireToken'
import {
  describeReasons,
  findCustomerCandidates,
  PENDING_NEW_CUSTOMER_NOTE,
} from '@/lib/customerMatching'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Input, Select } from '@/components/ui/input'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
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

/** 新規顧客の登録が途中で止まった問診（仮の顧客IDだけ記録済み）。続きから登録し直せる */
function isPendingNewCustomer(questionnaire: QuestionnaireData): boolean {
  return Boolean(questionnaire.staffReviewNotes?.startsWith(PENDING_NEW_CUSTOMER_NOTE))
}

/** 反映先の初期選択。登録途中の仮IDは台帳にまだ存在しないため選ばない */
function initialCustomerId(questionnaire: QuestionnaireData): string {
  return isPendingNewCustomer(questionnaire) ? '' : questionnaire.customerId ?? ''
}

const HEALTH_FLAGS: [keyof QuestionnaireData, string][] = [
  ['heartDisease', '心臓・循環器系疾患'],
  ['respiratoryDisease', '呼吸器系疾患'],
  ['earDisease', '耳・副鼻腔の疾患'],
  ['epilepsy', 'てんかん・失神'],
  ['diabetes', '糖尿病'],
  ['pregnant', '妊娠中'],
  ['hypertension', '高血圧'],
  ['highBloodPressure', '高血圧'],
  ['panicDisorder', 'パニック障害・閉所恐怖症'],
  ['medication', '服薬中'],
  ['latexAllergy', 'ラテックスアレルギー'],
  ['flightWithin48h', '48時間以内にフライト'],
  ['alcoholToday', '当日飲酒'],
  ['alcoholLastNight', '前日飲酒'],
]

type Detector = {
  detect(video: HTMLVideoElement): Promise<{ rawValue?: string }[]>
}
type DetectorWindow = Window & {
  BarcodeDetector?: new (options?: { formats: string[] }) => Detector
}

type ConfirmResolve =
  | { type: 'existing'; customer: Customer }
  | { type: 'new' }

function ScanContent() {
  const user = useAuth()
  const router = useRouter()
  const searchParams = useSearchParams()
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const initialLookupRef = useRef('')
  const lookupSequenceRef = useRef(0)

  const [query, setQuery] = useState(searchParams.get('token') ?? searchParams.get('id') ?? '')
  const [questionnaires, setQuestionnaires] = useState<QuestionnaireData[]>([])
  const [reservations, setReservations] = useState<Reservation[]>([])
  const [result, setResult] = useState<QuestionnaireData | null>(null)
  const [customers, setCustomers] = useState<Customer[]>([])
  const [selectedCustomerId, setSelectedCustomerId] = useState('')
  const [customerLoadError, setCustomerLoadError] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolveError, setResolveError] = useState('')
  const [confirmResolve, setConfirmResolve] = useState<ConfirmResolve | null>(null)
  const [candidates, setCandidates] = useState<QuestionnaireData[]>([])
  const [error, setError] = useState('')
  const [cameraError, setCameraError] = useState('')
  const [loading, setLoading] = useState(true)
  const [cameraOn, setCameraOn] = useState(false)
  const [added, setAdded] = useState(false)
  const [adding, setAdding] = useState(false)
  const [inboxRevision, setInboxRevision] = useState(0)
  const [checkInMethod, setCheckInMethod] = useState<'QR読取' | '手動照合'>('手動照合')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const [qs, rs] = await Promise.all([
        fetchQuestionnaires({ fresh: true }),
        fetchReservations({ fresh: true }),
      ])
      const today = new Date().toLocaleDateString('sv-SE', {
        timeZone: 'Asia/Tokyo',
      })
      const ids = new Set(rs.filter((r) => r.diveDate === today).map((r) => r.id))
      setQuestionnaires(qs.filter((q) => ids.has(q.reservationId)))
      setReservations(rs)
      setError('')
    } catch {
      setError('問診データを読み込めませんでした。通信状態を確認してください。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (user === undefined) return
    if (!user) {
      router.push(staffLoginUrl('/questionnaire/scan'))
      return
    }
    load()
    const timer = window.setInterval(load, 5 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [user, router, load])

  const lookup = useCallback(
    async (value: string, method: 'QR読取' | '手動照合' = '手動照合') => {
      const lookupSequence = ++lookupSequenceRef.current
      const q = value.trim()
      setQuery(q)
      setCandidates([])
      setResult(null)
      setAdded(false)
      setSelectedCustomerId('')
      setResolveError('')
      setCustomerLoadError(false)
      setError('')
      if (!q) return
      setCheckInMethod(method)
      let found = questionnaires.find((item) => item.qrToken === q)
      if (method === 'QR読取') {
        try {
          const response = await fetch(
            `/api/questionnaires/checkin?token=${encodeURIComponent(q)}`,
            { cache: 'no-store' }
          )
          const data = (await response.json().catch(() => ({}))) as {
            error?: string
            questionnaire?: QuestionnaireData
            reservation?: Reservation
          }
          if (lookupSequence !== lookupSequenceRef.current) return
          if (!response.ok || !data.questionnaire || !data.reservation) {
            setError(
              data.error ?? '受付情報を確認できませんでした。時間をおいて再度お試しください。'
            )
            return
          }
          found = data.questionnaire
          setQuestionnaires((current) => [
            ...current.filter((item) => item.id !== found!.id),
            found!,
          ])
          setReservations((current) => [
            ...current.filter((item) => item.id !== data.reservation!.id),
            data.reservation!,
          ])
        } catch {
          if (lookupSequence === lookupSequenceRef.current) {
            setError('受付情報を確認できませんでした。通信状態を確認してください。')
          }
          return
        }
      } else if (!found) {
        found = questionnaires.find((item) => item.id === q)
      }
      const lookupError = getQuestionnaireScanError(found, q, method)
      if (!found) {
        setError(lookupError ?? 'MSG-11：該当する問診情報が見つかりません。')
        return
      }
      if (lookupError) {
        setError(lookupError)
        return
      }
      setResult(found)
      setSelectedCustomerId(initialCustomerId(found))
      if (found.staffReviewStatus === '要対応') {
        void fetchCustomers().then(setCustomers).catch(() => setCustomerLoadError(true))
      }
    },
    [questionnaires]
  )

  useEffect(() => {
    const initial = searchParams.get('token') ?? searchParams.get('id')
    if (!initial) {
      initialLookupRef.current = ''
      return
    }
    const isQrToken = Boolean(searchParams.get('token'))
    if (initial !== initialLookupRef.current && (isQrToken || questionnaires.length > 0)) {
      initialLookupRef.current = initial
      void lookup(initial, isQrToken ? 'QR読取' : '手動照合')
    }
  }, [questionnaires, searchParams, lookup])

  async function startCamera() {
    lookupSequenceRef.current++
    setCameraError('')
    const DetectorClass = (window as DetectorWindow).BarcodeDetector
    if (!DetectorClass) {
      setCameraError('このブラウザはQR読取に対応していません。手動検索をご利用ください。')
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
      })
      streamRef.current = stream
      setCameraOn(true)
    } catch {
      setCameraError('カメラを起動できませんでした。権限を確認するか、手動検索をご利用ください。')
    }
  }

  function stopCamera() {
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    setCameraOn(false)
  }

  useEffect(() => {
    if (!cameraOn || !streamRef.current || !videoRef.current) return
    const video = videoRef.current
    const stream = streamRef.current
    const DetectorClass = (window as DetectorWindow).BarcodeDetector
    if (!DetectorClass) return
    let active = true
    video.srcObject = stream
    const detector = new DetectorClass({ formats: ['qr_code'] })
    const scan = async () => {
      if (!active) return
      try {
        const codes = await detector.detect(video)
        const value = codes[0]?.rawValue
        if (value) {
          stopCamera()
          lookup(value, 'QR読取')
          return
        }
      } catch {
        /* 次フレームで再試行 */
      }
      if (active) window.requestAnimationFrame(scan)
    }
    video
      .play()
      .then(() => window.requestAnimationFrame(scan))
      .catch(() => setCameraError('カメラ映像を再生できませんでした。'))
    return () => {
      active = false
      video.pause()
      video.srcObject = null
    }
  }, [cameraOn, lookup])

  useEffect(() => () => stopCamera(), [])

  function manualSearch(e: React.FormEvent) {
    e.preventDefault()
    lookupSequenceRef.current++
    const term = query.trim()
    if (!term) {
      setError('氏名または電話番号を入力してください。')
      setCandidates([])
      setResult(null)
      return
    }
    const exact = questionnaires.find((q) => q.qrToken === term || q.id === term)
    if (exact) {
      lookup(term, exact.qrToken === term ? 'QR読取' : '手動照合')
      return
    }
    if (/^[A-Za-z0-9_-]{20,128}$/.test(term)) {
      void lookup(term, 'QR読取')
      return
    }
    const found = questionnaires.filter((q) => matchesQuestionnaire(q, term))
    if (found.length === 0) {
      setError('MSG-11：該当する問診情報が見つかりません。')
      setCandidates([])
      setResult(null)
    } else if (found.length === 1) {
      lookup(found[0].qrToken || found[0].id, '手動照合')
    } else {
      setCheckInMethod('手動照合')
      setError('候補から問診情報を選択してください。')
      setCandidates(found)
      setResult(null)
    }
  }

  async function handleAdd() {
    if (!result) return
    setAdding(true)
    try {
      await addRoster({
        questionnaireId: result.id,
        method: checkInMethod,
        qrToken: checkInMethod === 'QR読取' ? result.qrToken : undefined,
      })
      setAdded(true)
      setResult({ ...result, qrUsed: true })
      setInboxRevision((value) => value + 1)
      setQuestionnaires((current) =>
        current.map((item) => (item.id === result.id ? { ...item, qrUsed: true } : item))
      )
      toast.success(`${result.lastName} ${result.firstName} 様を名簿に追加しました`)
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : '名簿への追加に失敗しました。時間をおいて再度お試しください。'
      setError(msg)
      toast.error(msg)
    } finally {
      setAdding(false)
    }
  }

  async function selectIncoming(id: string) {
    const sequence = ++lookupSequenceRef.current
    stopCamera()
    setError('')
    setResult(null)
    setCandidates([])
    setAdded(false)
    setResolveError('')
    setCustomerLoadError(false)
    try {
      const current = await fetchQuestionnaireById(id)
      if (sequence !== lookupSequenceRef.current) return
      if (!current.qrToken) throw new Error('受付QRが見つかりませんでした。')
      await lookup(current.qrToken, 'QR読取')
    } catch (cause) {
      if (sequence !== lookupSequenceRef.current) return
      setError(cause instanceof Error ? cause.message : '問診情報を取得できませんでした。')
    }
  }

  async function submitResolution(body: { customerId: string } | { createCustomer: true }) {
    if (!result) return
    setResolving(true)
    setResolveError('')
    try {
      const response = await fetch('/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ questionnaireId: result.id, ...body }),
      })
      const data = (await response.json()) as {
        error?: string
        questionnaire?: QuestionnaireData
      }
      if (!response.ok) throw new Error(data.error ?? '顧客台帳への反映に失敗しました。')
      const updated = data.questionnaire ?? (await fetchQuestionnaireById(result.id))
      setResult(updated)
      setSelectedCustomerId(initialCustomerId(updated))
      setQuestionnaires((prev) => prev.map((q) => (q.id === updated.id ? updated : q)))
      toast.success('顧客台帳へ反映しました')
    } catch (err) {
      const msg = err instanceof Error ? err.message : '顧客台帳への反映に失敗しました。'
      setResolveError(msg)
      toast.error(msg)
    } finally {
      setResolving(false)
    }
  }

  function requestResolveExisting() {
    if (!result || result.staffReviewStatus !== '要対応' || !selectedCustomerId) return
    const customer = customers.find((item) => item.id === selectedCustomerId)
    if (!customer) {
      setResolveError('顧客を選択してください。')
      return
    }
    setConfirmResolve({ type: 'existing', customer })
  }

  function requestRegisterNew() {
    if (
      !result ||
      result.staffReviewStatus !== '要対応' ||
      (result.customerId && !isPendingNewCustomer(result))
    )
      return
    setConfirmResolve({ type: 'new' })
  }

  const matchCandidates =
    result && result.staffReviewStatus === '要対応'
      ? findCustomerCandidates(customers, result)
      : []
  const candidateIds = new Set(matchCandidates.map(({ customer }) => customer.id))
  const otherCustomers = customers.filter((customer) => !candidateIds.has(customer.id))

  const reservation = result && reservations.find((r) => r.id === result.reservationId)
  const alerts = result ? HEALTH_FLAGS.filter(([key]) => result[key] === true) : []

  if (user === undefined || loading) {
    return (
      <AppShell title="QR受付">
        <div className="grid gap-5 lg:grid-cols-12">
          <Skeleton className="h-80 rounded-xl lg:col-span-5" />
          <Skeleton className="h-80 rounded-xl lg:col-span-7" />
        </div>
      </AppShell>
    )
  }

  return (
    <AppShell
      title="QR受付"
      subtitle="QR読取・問診確認"
      actions={
        <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5" />
          <span>更新</span>
        </Button>
      }
    >
      <div className="grid items-start gap-5 lg:grid-cols-12">
        {/* 左カラム (5/12): 受付待ち・QR読取・スマホ準備 */}
        <div className="space-y-4 lg:col-span-5">
          <CheckinInbox
            onSelect={selectIncoming}
            disabled={adding || resolving}
            refreshKey={inboxRevision}
          />

          <Card className="rounded-xl shadow-none">
            <CardHeader className="border-b border-slate-100 px-4 py-3">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <QrCode className="h-4 w-4 text-ocean-600" />
                <span>QR読取・手動検索</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-4 space-y-3">
              <Button
                type="button"
                variant={cameraOn ? 'destructiveOutline' : 'default'}
                size="lg"
                onClick={cameraOn ? stopCamera : startCamera}
                className="w-full"
              >
                {cameraOn ? (
                  <>
                    <CameraOff className="h-4 w-4" />
                    <span>カメラを停止</span>
                  </>
                ) : (
                  <>
                    <Camera className="h-4 w-4" />
                    <span>カメラを起動</span>
                  </>
                )}
              </Button>

              {cameraOn && (
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  className="aspect-video w-full rounded-lg bg-slate-900 object-cover"
                />
              )}

              {cameraError && (
                <Alert variant="warning">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="text-xs">{cameraError}</AlertDescription>
                </Alert>
              )}

              <form onSubmit={manualSearch} className="flex gap-2">
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="氏名・電話番号・QRトークン"
                  className="flex-1"
                />
                <Button type="submit" variant="secondary">
                  <Search className="h-4 w-4" />
                  <span>検索</span>
                </Button>
              </form>

              <p className="text-xs text-slate-500">
                当日分の問診を事前ロード済み。QR読取時は最新の問診・予約状態をサーバーで照合します。
              </p>
            </CardContent>
          </Card>

          {error && (
            <Alert variant="destructive" role="alert">
              <AlertCircle className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {candidates.length > 0 && (
            <Card className="overflow-hidden rounded-xl shadow-none">
              <CardHeader className="border-b border-slate-100 px-4 py-2.5">
                <CardTitle className="text-xs font-semibold text-slate-500">
                  該当候補（{candidates.length}件）
                </CardTitle>
              </CardHeader>
              <div className="divide-y divide-slate-100">
                {candidates.map((q) => (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => lookup(q.qrToken || q.id)}
                    className="flex w-full items-center justify-between px-4 py-3 text-left text-sm transition-colors hover:bg-slate-50"
                  >
                    <span className="font-semibold text-slate-900">
                      {q.lastName} {q.firstName}
                    </span>
                    <span className="font-mono text-xs text-slate-500">{q.phone}</span>
                  </button>
                ))}
              </div>
            </Card>
          )}

          <MobileCheckinSetup />
        </div>

        {/* 右カラム (7/12): 問診確認・受付ワークスペース */}
        <div className="space-y-4 lg:col-span-7">
          {!result ? (
            <Card className="flex min-h-[320px] flex-col items-center justify-center gap-3 rounded-xl border-dashed p-8 text-center shadow-none">
              <span className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                <ClipboardCheck className="h-6 w-6" />
              </span>
              <div className="space-y-1">
                <p className="text-sm font-semibold text-slate-700">問診票が選択されていません</p>
                <p className="text-xs text-slate-500">
                  左の「スマホからの受付待ち」から選ぶか、QR読取・手動検索で問診票を表示してください。
                </p>
              </div>
            </Card>
          ) : (
            <section className="space-y-4">
              {reservation?.cancellationRequestStatus === 'pending' && (
                <Alert variant="destructive" role="alert">
                  <AlertTriangle className="h-4 w-4" />
                  <div>
                    <AlertTitle>この予約にはお客様からのキャンセル申請があります（未対応）</AlertTitle>
                    <AlertDescription className="mt-1">
                      参加されるか本人に確認してから受付してください。参加しない場合は予約管理で申請を承認してください。
                    </AlertDescription>
                  </div>
                </Alert>
              )}

              {result.staffReviewStatus === '要対応' && (
                <Card className="rounded-xl border-amber-200 bg-amber-50/40 shadow-none">
                  <CardHeader className="border-b border-amber-100 px-4 py-3">
                    <CardTitle className="flex items-center gap-2 text-sm font-semibold text-amber-900">
                      <AlertTriangle className="h-4 w-4 text-amber-600" />
                      <span>本人確認が必要です</span>
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-4 space-y-3">
                    <p className="text-xs sm:text-sm text-amber-900">
                      {result.staffReviewNotes ||
                        'この問診票は本人確認が必要です。内容を確認してください。'}
                    </p>
                    <div>
                      <label
                        htmlFor="review-customer"
                        className="mb-1 block text-xs font-medium text-amber-950"
                      >
                        本人確認後、反映する顧客を選択
                      </label>
                      <Select
                        id="review-customer"
                        value={selectedCustomerId}
                        onChange={(e) => setSelectedCustomerId(e.target.value)}
                        disabled={resolving || customerLoadError}
                        className="w-full border-amber-300"
                      >
                        <option value="">顧客IDを選択してください</option>
                        {matchCandidates.length > 0 && (
                          <optgroup label="照合候補（一致度の高い順）">
                            {matchCandidates.map(({ customer, reasons }) => (
                              <option key={customer.id} value={customer.id}>
                                {customer.id} · {customer.lastName} {customer.firstName} ·{' '}
                                {customer.birthDate || '生年月日なし'} · {describeReasons(reasons)}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label="その他の顧客">
                          {otherCustomers.map((customer) => (
                            <option key={customer.id} value={customer.id}>
                              {customer.id} · {customer.lastName} {customer.firstName} ·{' '}
                              {customer.phone}
                            </option>
                          ))}
                        </optgroup>
                      </Select>
                      <p className="mt-1 text-xs text-amber-800">
                        氏名・生年月日・連絡先をご本人に確認してから選んでください。
                      </p>
                    </div>
                    {customerLoadError && (
                      <p role="alert" className="text-xs text-red-700">
                        顧客一覧を取得できませんでした。ページを再読み込みしてください。
                      </p>
                    )}
                    {resolveError && (
                      <p role="alert" className="text-xs text-red-700">
                        {resolveError}
                      </p>
                    )}
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Button
                        type="button"
                        onClick={requestResolveExisting}
                        disabled={resolving || !selectedCustomerId || customerLoadError}
                        className="flex-1 bg-amber-600 text-white hover:bg-amber-700"
                      >
                        <UserCheck className="h-4 w-4" />
                        <span>
                          {resolving ? '顧客台帳へ反映中…' : '本人確認して顧客台帳へ反映'}
                        </span>
                      </Button>
                      {(!result.customerId || isPendingNewCustomer(result)) && (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={requestRegisterNew}
                          disabled={resolving}
                          className="flex-1 border-amber-400 bg-white text-amber-900 hover:bg-amber-50"
                        >
                          <UserPlus className="h-4 w-4" />
                          <span>別人として新規登録</span>
                        </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              )}

              {result.staffReviewStatus === '確認済' && (
                <Alert variant="success">
                  <CheckCircle2 className="h-4 w-4" />
                  <AlertDescription>
                    {result.staffReviewNotes || '本人確認済みで、顧客台帳へ反映されています。'}
                  </AlertDescription>
                </Alert>
              )}

              {alerts.length > 0 && (
                <Alert variant="destructive" className="border-2 border-red-300">
                  <AlertTriangle className="h-4 w-4" />
                  <div>
                    <AlertTitle className="font-bold">要注意項目（{alerts.length}件）</AlertTitle>
                    <ul className="mt-1.5 space-y-1 text-xs sm:text-sm">
                      {alerts.map(([, label]) => (
                        <li key={label}>
                          ・{label}
                          {label === '服薬中' && result.medicationName
                            ? `（${result.medicationName}）`
                            : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                </Alert>
              )}

              {/* 問診内容カード */}
              <Card className="overflow-hidden rounded-xl shadow-none">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/80 px-4 py-3.5">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">
                      {result.lastName} {result.firstName}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {result.lastNameKana} {result.firstNameKana}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Badge variant="ocean">{checkInMethod}</Badge>
                    {reservation?.courseName && (
                      <Badge variant="secondary">{reservation.courseName}</Badge>
                    )}
                  </div>
                </div>

                <CardContent className="p-4 space-y-4">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <InfoItem label="生年月日" value={result.birthDate} />
                    <InfoItem label="電話番号" value={result.phone} mono />
                    <InfoItem
                      label="体調"
                      value={
                        result.condition === 'good'
                          ? '良い'
                          : result.condition === 'normal'
                            ? '普通'
                            : '悪い'
                      }
                    />
                    <InfoItem
                      label="睡眠時間"
                      value={
                        result.sleepCategory ||
                        (result.sleepHours == null ? '未回答' : `${result.sleepHours}時間`)
                      }
                    />
                    <InfoItem
                      label="Cカード"
                      value={result.hasCCard ? `${result.cCardType}（${result.cCardOrg}）` : 'なし'}
                    />
                    <InfoItem
                      label="総本数"
                      value={result.totalDives == null ? '未回答' : `${result.totalDives}本`}
                    />
                    <InfoItem
                      label="フライト予定"
                      value={result.flightWithin48h ? 'あり（48h以内）' : 'なし'}
                    />
                    <InfoItem
                      label="前回のダイブ"
                      value={result.lastDivePeriod || result.lastDiveDate || '未回答'}
                    />
                    <InfoItem label="体調の詳細" value={result.conditionDetails || '－'} />
                    <InfoItem
                      label="医師許可書（自己申告）"
                      value={
                        result.medicalCertificate === undefined
                          ? '未回答'
                          : result.medicalCertificate
                            ? 'あり'
                            : 'なし'
                      }
                    />
                    <InfoItem
                      label="許可書（スタッフ確認）"
                      value={result.doctorClearance || '未確認'}
                    />
                    <InfoItem label="予約コース" value={reservation?.courseName ?? '-'} />
                  </div>

                  <div className="space-y-1.5 border-t border-slate-100 pt-3 text-xs text-slate-600">
                    <p>
                      <span className="font-medium text-slate-500">住所：</span>
                      {result.address}
                    </p>
                    <p>
                      <span className="font-medium text-slate-500">緊急連絡先：</span>
                      {result.emergencyName}（{result.emergencyRelation}）{' '}
                      <span className="font-mono">{result.emergencyPhone}</span>
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <span className="font-medium text-slate-500">同意状況：</span>
                      <ConsentBadge label="リスク" ok={Boolean(result.agreeRisk)} />
                      <ConsentBadge label="医療処置" ok={Boolean(result.agreeMedical)} />
                      <ConsentBadge label="写真" ok={Boolean(result.agreePhoto)} optional />
                    </div>
                  </div>
                </CardContent>
              </Card>

              <StaffQuestionnaireCheck
                key={result.id}
                questionnaire={result}
                onSaved={(updated) => {
                  setResult(updated)
                  setQuestionnaires((prev) =>
                    prev.map((q) => (q.id === updated.id ? updated : q))
                  )
                }}
              />

              <Button
                type="button"
                variant="success"
                size="lg"
                disabled={adding || added}
                onClick={handleAdd}
                className="w-full"
              >
                {adding ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>名簿へ追加中…</span>
                  </>
                ) : added ? (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    <span>名簿に追加しました</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    <span>名簿へ追加</span>
                  </>
                )}
              </Button>
            </section>
          )}
        </div>
      </div>

      {/* 本人確認・新規顧客登録 確認ダイアログ */}
      <AlertDialog
        open={confirmResolve !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmResolve(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmResolve?.type === 'new'
                ? '新しい顧客として台帳に登録しますか？'
                : '既存の顧客台帳へ反映しますか？'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmResolve?.type === 'new' && result
                ? `${result.lastName} ${result.firstName} 様は既存の顧客とは別人として、新しい顧客を台帳に登録します。`
                : confirmResolve?.type === 'existing' && result
                  ? `${result.lastName} ${result.firstName} 様の問診票を、本人確認した顧客 ${confirmResolve.customer.id}（${confirmResolve.customer.lastName} ${confirmResolve.customer.firstName}）へ反映します。氏名・連絡先・健康情報を問診の内容で更新し、この予約の来店回数を一度だけ加算します。`
                  : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>キャンセル</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (!confirmResolve) return
                const action = confirmResolve
                setConfirmResolve(null)
                if (action.type === 'new') {
                  void submitResolution({ createCustomer: true })
                } else {
                  void submitResolution({ customerId: action.customer.id })
                }
              }}
            >
              実行する
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AppShell>
  )
}

function InfoItem({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-lg bg-slate-50/70 px-3 py-2">
      <p className="text-[11px] text-slate-500">{label}</p>
      <p className={`mt-0.5 text-sm font-medium text-slate-900 ${mono ? 'font-mono' : ''}`}>
        {value}
      </p>
    </div>
  )
}

function ConsentBadge({
  label,
  ok,
  optional,
}: {
  label: string
  ok: boolean
  optional?: boolean
}) {
  return (
    <Badge
      variant={ok ? 'success' : optional ? 'outline' : 'destructive'}
      className="rounded-md text-[11px]"
    >
      {ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
      <span>{label}</span>
    </Badge>
  )
}

export default function ScanPage() {
  return (
    <Suspense>
      <ScanContent />
    </Suspense>
  )
}
