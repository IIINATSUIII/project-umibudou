'use client'

import { useCallback, useEffect, useRef, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { Camera, CheckCircle2, ClipboardList, RefreshCw, Search } from 'lucide-react'
import AppShell from '@/components/AppShell'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import PermissionGuard from '@/components/PermissionGuard'
import CheckinInbox from '@/components/CheckinInbox'
import MobileCheckinSetup from '@/components/MobileCheckinSetup'
import QuestionnaireHealthAlerts from '@/components/QuestionnaireHealthAlerts'
import ScanRosterAction from '@/components/ScanRosterAction'
import { formatCCardSummary, formatLastDiveSummary, formatTotalDives } from '@/lib/diveLevel'
import { calculateAgeAtDive, isGuardianConsentConfirmed } from '@/lib/questionnaireValidation'
import CancellationRequestAlert from '@/components/CancellationRequestAlert'
import { staffLoginUrl } from '@/lib/staffLoginDestination'
import { useAuth, usePermission } from '@/lib/authContext'
import { addRoster, ApiRequestError, fetchQuestionnaireById, fetchQuestionnaires, fetchReservations, fetchRoster, fetchVisitHistory } from '@/lib/api'
import type { VisitHistory } from '@/lib/visitHistory'
import { buildPendingHealthChecks } from '@/lib/pendingHealthChecks'

type VisitHistoryView = VisitHistory | { status: 'forbidden' }
import type { QuestionnaireData, Reservation, RosterEntry } from '@/types'
import { matchesQuestionnaire } from '@/lib/questionnaireUtils'
import { getQuestionnaireScanError } from '@/lib/questionnaireToken'
import { isActiveParticipantQuestionnaire } from '@/lib/questionnaireCompletion'
import { isConfirmedReservationStatus } from '@/lib/reservationStatus'
import { isAutoLinkedProfileReview } from '@/lib/customerMatching'
import { hasConfirmedCustomer } from '@/lib/visitCount'
import { buildScanFallbackGuidance, type ScanFallbackKind } from '@/lib/scanFallbackGuidance'
import { useCheckinInbox } from '@/lib/useCheckinInbox'

type Detector = {
  detect(video: HTMLVideoElement): Promise<{ rawValue?: string }[]>
}
type DetectorWindow = Window & {
  BarcodeDetector?: new (options?: { formats: string[] }) => Detector
}

function ScanContent() {
  const user = useAuth()
  const canWriteRoster = usePermission('roster.write')
  const canReadRoster = usePermission('roster.read')
  const canReadQuestionnaires = usePermission('questionnaires.read')
  const canReadReservations = usePermission('reservations.read')
  const router = useRouter()
  const searchParams = useSearchParams()
  const videoRef = useRef<HTMLVideoElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const resultHeadingRef = useRef<HTMLHeadingElement>(null)
  const focusedResultId = useRef<string | undefined>(undefined)
  const streamRef = useRef<MediaStream | null>(null)
  const initialLookupRef = useRef('')
  const lookupSequenceRef = useRef(0)
  const [query, setQuery] = useState(
    searchParams.get('token') ?? searchParams.get('id') ?? ''
  )
  const [questionnaires, setQuestionnaires] = useState<QuestionnaireData[]>([])
  const [reservations, setReservations] = useState<Reservation[]>([])
  const [roster, setRoster] = useState<RosterEntry[] | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [pendingHealthFilter, setPendingHealthFilter] = useState<'all' | 'checkedIn' | 'notCheckedIn'>('all')
  const [result, setResult] = useState<QuestionnaireData | null>(null)
  const [candidates, setCandidates] = useState<QuestionnaireData[]>([])
  const [error, setError] = useState('')
  const [fallbackKind, setFallbackKind] = useState<ScanFallbackKind>('none')
  const [cameraError, setCameraError] = useState('')
  const [loading, setLoading] = useState(true)
  const [cameraOn, setCameraOn] = useState(false)
  const [added, setAdded] = useState(false)
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState('')
  const [inboxRevision, setInboxRevision] = useState(0)
  const inbox = useCheckinInbox(canReadQuestionnaires, { refreshKey: inboxRevision })
  const checkinCount = inbox.error ? null : inbox.items?.length ?? null
  /** 表示中の問診の初回／再来店（Issue #96）。読込中・取得できないときは null */
  const [visitHistory, setVisitHistory] = useState<VisitHistoryView | null>(null)
  const [checkInMethod, setCheckInMethod] = useState<'QR読取' | '手動照合'>(
    '手動照合'
  )
  const [legacyHandoffId, setLegacyHandoffId] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    if (!canReadQuestionnaires) {
      setQuestionnaires([])
      setReservations([])
      setLoadFailed(false)
      setFallbackKind('none')
      setError('問診票の閲覧権限がないため、当日の一覧検索は利用できません。')
      setLoading(false)
      return
    }
    try {
      // QR照合の事前ロードは5分間隔なので、送信直後の問診も漏れないよう最新を読む。
      // 予約閲覧権限がない役職はサーバー側で当日分のみ絞り込む（?today=1）ことで予約一覧を返さず当日分だけに限定する。
      const [qs, rs, rosterList] = await Promise.all([
        fetchQuestionnaires({ fresh: true, today: !canReadReservations }),
        canReadReservations ? fetchReservations({ fresh: true }) : Promise.resolve([] as Reservation[]),
        canReadRoster && canReadQuestionnaires
          ? fetchRoster().catch(() => undefined)
          : Promise.resolve(null),
      ])
      const today = new Date().toLocaleDateString('sv-SE', {
        timeZone: 'Asia/Tokyo',
      })
      if (canReadReservations) {
        const ids = new Set(
          rs.filter((r) => r.diveDate === today).map((r) => r.id)
        )
        setQuestionnaires(qs.filter((q) => ids.has(q.reservationId)))
        setReservations(rs)
      } else {
        setQuestionnaires(qs)
        setReservations([])
      }
      if (rosterList !== undefined) setRoster(rosterList)
      setLoadFailed(false)
      setError('')
      setFallbackKind('none')
    } catch {
      setLoadFailed(true)
      setError('問診データを読み込めませんでした。通信状態を確認してください。')
      setFallbackKind('load_failed')
    } finally {
      setLoading(false)
    }
  }, [canReadReservations, canReadRoster, canReadQuestionnaires])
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
      setLegacyHandoffId('')
      setAdded(false)
      setAddError('')
      setError('')
      setFallbackKind('none')
      if (!q) return
      setCheckInMethod(method)
      let found = questionnaires.find((item) => item.qrToken === q)
      if (method === 'QR読取') {
        try {
          const response = await fetch(`/api/questionnaires/checkin?token=${encodeURIComponent(q)}`, {
            cache: 'no-store',
          })
          const data = await response.json().catch(() => ({})) as {
            error?: string
            questionnaire?: QuestionnaireData
            reservation?: Reservation
          }
          if (lookupSequence !== lookupSequenceRef.current) return
          if (!response.ok || !data.questionnaire || !data.reservation) {
            setError(data.error ?? '受付情報を確認できませんでした。時間をおいて再度お試しください。')
            if (response.status === 404) {
              setFallbackKind('not_found')
            } else if (!response.ok ? response.status >= 500 : true) {
              setFallbackKind('load_failed')
            }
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
            setFallbackKind('load_failed')
          }
          return
        }
      } else if (!found) {
        found = questionnaires.find((item) => item.id === q)
      }
      const lookupError = getQuestionnaireScanError(found, q, method)
      if (!found) {
        setError(lookupError ?? 'MSG-11：該当する問診情報が見つかりません。')
        setFallbackKind('not_found')
        return
      }
      if (lookupError) {
        setError(lookupError)
        return
      }
      setResult(found)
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
      setCameraError(
        'このブラウザはQR読取に対応していません。手動検索をご利用ください。'
      )
      return
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
      })
      streamRef.current = stream
      setCameraOn(true)
    } catch {
      setCameraError(
        'カメラを起動できませんでした。権限を確認するか、手動検索をご利用ください。'
      )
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

  // 照合できた問診の顧客の来店履歴を読む。別の問診に切り替わったら古い結果は捨てる
  const resultId = result?.id
  const resultCustomerId = result?.customerId
  const resultReviewStatus = result?.staffReviewStatus
  useEffect(() => {
    setVisitHistory(null)
    if (!resultId) return
    let active = true
    fetchVisitHistory(resultId)
      .then((history) => { if (active) setVisitHistory(history) })
      .catch(() => undefined)
    return () => { active = false }
  }, [resultId, resultCustomerId, resultReviewStatus])

  function manualSearch(e: React.FormEvent) {
    e.preventDefault()
    if (loadFailed) {
      setFallbackKind('load_failed')
      setError('問診データを読み込めていないため検索できません。再試行（更新）してください。')
      return
    }
    lookupSequenceRef.current++
    const term = query.trim()
    if (!term) {
      setError('氏名または電話番号を入力してください。')
      setFallbackKind('none')
      setCandidates([])
      setResult(null)
      return
    }
    const exact = questionnaires.find(
      (q) => q.qrToken === term || q.id === term
    )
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
      setFallbackKind('not_found')
      setCandidates([])
      setResult(null)
    } else if (found.length === 1) {
      setFallbackKind('none')
      lookup(found[0].qrToken || found[0].id, '手動照合')
    } else {
      setCheckInMethod('手動照合')
      setFallbackKind('none')
      setError('候補から問診情報を選択してください。')
      setCandidates(found)
      setResult(null)
    }
  }
  const rosterEntry = roster?.find((entry) => entry.questionnaireId === resultId)
  // 名簿だけ保存されて来店記録に失敗した場合は、既存の受付を再操作して完了できる。
  const needsRosterRetry = Boolean(rosterEntry && !rosterEntry.visitCancelled && (addError || result?.qrUsed === false))
  const checkedIn = added || Boolean(rosterEntry && !needsRosterRetry)
  const holdReason = result?.checkinHoldReason?.trim()
  const blockedReason = result && !isActiveParticipantQuestionnaire(result)
    ? 'この問診票は参加者交代または一部キャンセルにより受付対象外です。'
    : holdReason
      ? '問診票の詳細で保留理由を確認し、保留を解除してから受付してください。'
      : result && (result.agreeRisk !== true || result.agreeMedical !== true)
        ? '必要な同意を問診票の詳細で確認してください。'
        : ''

  useEffect(() => {
    if (!resultId) {
      focusedResultId.current = undefined
      return
    }
    const heading = resultHeadingRef.current
    if (loading || !heading || focusedResultId.current === resultId) return
    focusedResultId.current = resultId
    heading.focus({ preventScroll: true })
    heading.scrollIntoView({ block: 'nearest' })
  }, [loading, resultId])

  function startNextCheckin() {
    lookupSequenceRef.current++
    stopCamera()
    setQuery('')
    setResult(null)
    setCandidates([])
    setLegacyHandoffId('')
    setAdded(false)
    setError('')
    setAddError('')
    setFallbackKind('none')
    searchInputRef.current?.focus()
  }

  async function handleAdd() {
    if (!result || !canWriteRoster || adding || checkedIn || blockedReason || reservationUnconfirmed) return
    const sequence = lookupSequenceRef.current
    setAdding(true)
    try {
      const addedResult = (await addRoster({
        questionnaireId: result.id,
        method: checkInMethod,
        qrToken: checkInMethod === 'QR読取' ? result.qrToken : undefined,
        source: checkInMethod === '手動照合' && legacyHandoffId === result.id ? 'handoff' : undefined,
      })) as { entry?: RosterEntry } | undefined
      if (sequence === lookupSequenceRef.current) {
        setAddError('')
        setAdded(true)
        setResult((current) => current?.id === result.id ? { ...current, qrUsed: true } : current)
      }
      setInboxRevision(value => value + 1)
      setQuestionnaires((current) => current.map((item) =>
        item.id === result.id ? { ...item, qrUsed: true } : item,
      ))
      if (canReadRoster && canReadQuestionnaires && addedResult?.entry) {
        const savedEntry = addedResult.entry
        setRoster((current) =>
          current
            ? [...current.filter((item) => item.questionnaireId !== result.id), savedEntry]
            : current,
        )
      }
    } catch (error) {
      if (sequence === lookupSequenceRef.current) {
        setAddError(error instanceof Error ? error.message : '名簿への追加に失敗しました。時間をおいて再度お試しください。')
      }
    } finally {
      setAdding(false)
    }
  }

  async function selectIncoming(id: string) {
    const sequence = ++lookupSequenceRef.current
    stopCamera()
    setError('')
    setFallbackKind('none')
    setResult(null)
    setLegacyHandoffId('')
    setCandidates([])
    setAdded(false)
    setAddError('')
    try {
      // 新しく提出された問診も取得し、QR照合で予約状態を再確認する。
      const current = await fetchQuestionnaireById(id)
      if (sequence !== lookupSequenceRef.current) return
      // 旧処理でQRのみ使用済みになった受付待ちは、名簿への手動照合で完了できる。
      if (current.qrUsed) {
        setCheckInMethod('手動照合')
        setLegacyHandoffId(current.id)
        setResult(current)
        return
      }
      if (!current.qrToken) {
        setError('受付QRが見つかりませんでした。')
        return
      }
      await lookup(current.qrToken, 'QR読取')
    } catch (cause) {
      if (sequence !== lookupSequenceRef.current) return
      setError(cause instanceof Error ? cause.message : '問診情報を取得できませんでした。')
      setFallbackKind(cause instanceof ApiRequestError && cause.status === 404 ? 'not_found' : 'load_failed')
    }
  }

  const reservation =
    result && reservations.find((r) => r.id === result.reservationId)
  const reservationUnconfirmed = Boolean(
    reservation && !isConfirmedReservationStatus(reservation.status)
  )
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Tokyo' })
  const fallbackGuidance = buildScanFallbackGuidance({
    kind: fallbackKind,
    canReadReservations,
    today,
  })
  const pendingHealthChecks = canReadQuestionnaires
    ? buildPendingHealthChecks({ reservations, questionnaires, roster, targetDate: today })
    : []
  const filteredPendingHealth = pendingHealthChecks.filter((item) =>
    pendingHealthFilter === 'all'
      ? true
      : pendingHealthFilter === 'checkedIn'
        ? item.checkedIn
        : !item.checkedIn,
  )
  const checkedInPendingCount = pendingHealthChecks.filter((item) => item.checkedIn).length
  if (user === undefined || loading) {
    return (
      <AppShell title="QR受付" checkinCount={checkinCount}>
        <div role="status" className="grid gap-5 lg:grid-cols-2">
          <span className="sr-only">読み込み中…</span>
          <Skeleton className="h-52" />
          <Skeleton className="h-52" />
        </div>
      </AppShell>
    )
  }

  return (
    <AppShell
      title="QR受付"
      checkinCount={checkinCount}
      actions={(
        <Button type="button" variant="outline" size="sm" onClick={load} disabled={adding}>
          <RefreshCw className="size-4" aria-hidden="true" />
          更新
        </Button>
      )}
    >
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <div className="min-w-0 space-y-4">
          <CheckinInbox
            onSelect={selectIncoming}
            disabled={adding}
            {...inbox}
            error={canReadQuestionnaires ? inbox.error : '受付待ちの閲覧権限がありません。'}
          />
          <MobileCheckinSetup />
          <Card className="overflow-hidden rounded-xl shadow-none">
            <CardHeader className="border-b px-4 py-3">
              <CardTitle className="text-base">QR読取・手動照合</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 p-4">
              <Button
                type="button"
                onClick={cameraOn ? stopCamera : startCamera}
                disabled={adding}
                className="w-full"
              >
                <Camera className="size-4" aria-hidden="true" />
                {cameraOn ? 'カメラを停止' : 'カメラを起動'}
              </Button>
              {cameraOn && (
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  className="aspect-video w-full rounded-lg bg-black object-cover"
                />
              )}
              {cameraError && (
                <Alert variant="warning" role="alert">
                  <AlertDescription>{cameraError}</AlertDescription>
                </Alert>
              )}
              <form onSubmit={manualSearch} className="flex gap-2">
                <Input
                  ref={searchInputRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="氏名・電話番号・QRトークン"
                  aria-label="氏名・電話番号・QRトークンで検索"
                  disabled={adding || loadFailed || !canReadQuestionnaires}
                  className="min-w-0 flex-1"
                />
                <Button type="submit" variant="outline" disabled={adding || loadFailed || !canReadQuestionnaires}>
                  <Search className="size-4" aria-hidden="true" />
                  検索
                </Button>
              </form>
            </CardContent>
          </Card>
          {canReadQuestionnaires && (
            <Card className="overflow-hidden rounded-xl shadow-none">
              <CardHeader className="border-b px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-base">
                    当日の健康確認待ち
                    {canReadReservations && !loadFailed ? `（${pendingHealthChecks.length}名）` : ''}
                  </CardTitle>
                  {canReadReservations && !loadFailed && checkedInPendingCount > 0 && (
                    <span className="text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-medium">
                      うち受付済み {checkedInPendingCount}名
                    </span>
                  )}
                </div>
              </CardHeader>
              <CardContent className="p-4 space-y-3">
                {!canReadReservations ? (
                  <p className="text-xs text-amber-900">
                    予約の閲覧権限がないため、当日の健康確認待ち一覧を表示できません。
                  </p>
                ) : loadFailed ? (
                  <p className="text-xs text-amber-900">
                    問診・予約データを読み込めなかったため、健康確認待ちを表示できません。再読み込みしてください。
                  </p>
                ) : (
                  <>
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="健康確認待ちの絞り込み">
                      {([
                        ['all', `すべて (${pendingHealthChecks.length})`],
                        ['checkedIn', `受付済み (${checkedInPendingCount})`],
                        ['notCheckedIn', `未受付 (${pendingHealthChecks.length - checkedInPendingCount})`],
                      ] as const).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          aria-pressed={pendingHealthFilter === key}
                          onClick={() => setPendingHealthFilter(key)}
                          className={`text-xs px-2.5 py-1 rounded border ${
                            pendingHealthFilter === key
                              ? 'bg-ocean-600 text-white border-ocean-600'
                              : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {filteredPendingHealth.length === 0 ? (
                      <p className="text-xs text-slate-500">該当する健康確認待ちの参加者はいません。</p>
                    ) : (
                      <ul className="divide-y divide-gray-100 border border-gray-200 rounded-lg bg-white">
                        {filteredPendingHealth.map((item) => (
                          <li key={item.questionnaireId} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-gray-800">{item.guestName}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded border ${
                                    item.checkedIn
                                      ? 'bg-amber-50 text-amber-900 border-amber-300'
                                      : 'bg-gray-50 text-gray-600 border-gray-200'
                                  }`}
                                >
                                  {item.checkedIn ? '受付済み・確認待ち' : '未受付・確認待ち'}
                                </span>
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                  健康確認: {item.staffCheckStatus}
                                </span>
                              </div>
                              <div className="text-[11px] text-gray-500 mt-0.5">{item.courseName}</div>
                            </div>
                            <Link
                              href={`/questionnaires/${encodeURIComponent(item.questionnaireId)}?from=scan`}
                              className="text-xs px-2 py-1 rounded border border-ocean-300 text-ocean-700 hover:bg-ocean-50 shrink-0"
                            >
                              問診詳細
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        <div className="min-w-0 space-y-4">
          {candidates.length > 0 && (
            <section className="bg-white rounded-xl border divide-y">
              {candidates.map((q) => (
                <button
                  key={q.id}
                  type="button"
                  disabled={adding}
                  onClick={() => lookup(q.qrToken || q.id)}
                  className="w-full text-left p-3 hover:bg-gray-50"
                >
                  <b>
                    {q.lastName} {q.firstName}
                  </b>
                  <span className="ml-3 text-sm text-gray-500">{q.phone}</span>
                </button>
              ))}
            </section>
          )}
          {result && (
            <section className="space-y-4" aria-labelledby="checkin-result-heading">
              <div className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-ocean-100 bg-ocean-50 px-4 py-3 text-ocean-900">
                <div className="min-w-0">
                  <h2
                    id="checkin-result-heading"
                    ref={resultHeadingRef}
                    tabIndex={-1}
                    className="scroll-mt-24 text-lg font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-ocean-600"
                  >
                    {result.lastName} {result.firstName}
                  </h2>
                  <p className="text-sm">{result.lastNameKana} {result.firstNameKana}</p>
                </div>
                <div role="status">
                  {rosterEntry?.visitCancelled ? <Badge variant="warning">海況中止</Badge>
                    : checkedIn ? <Badge variant="success"><CheckCircle2 className="size-3.5" aria-hidden="true" />受付済み</Badge>
                    : needsRosterRetry ? <Badge variant="warning">来店記録の確認が必要</Badge>
                    : holdReason ? <Badge variant="warning">受付保留</Badge>
                    : blockedReason || reservationUnconfirmed ? <Badge variant="warning">受付前に確認が必要</Badge>
                    : result.qrUsed ? <Badge variant="warning">QR使用済み</Badge>
                    : <Badge variant="ocean">名簿追加待ち</Badge>}
                </div>
              </div>
              {reservation?.cancellationRequestStatus === 'pending' && <CancellationRequestAlert />}
              {(() => {
                const ageAtDive = calculateAgeAtDive(result.birthDate, reservation?.diveDate)
                if (ageAtDive === null || ageAtDive >= 18) return null
                const confirmed = isGuardianConsentConfirmed(result.guardianConsentStatus)
                return (
                  <div
                    role="status"
                    className={
                      confirmed
                        ? 'rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900'
                        : 'rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900'
                    }
                  >
                    <p className="font-semibold">
                      未成年参加者（{ageAtDive}歳）— 保護者同意：{result.guardianConsentStatus || '未確認'}
                    </p>
                    {!confirmed && (
                      <p className="mt-0.5 text-xs">
                        保護者同伴または事前の同意書受領を確認してください。
                      </p>
                    )}
                  </div>
                )
              })()}
              <QuestionnaireHealthAlerts questionnaire={result} />
              <Card className="overflow-hidden rounded-xl shadow-none">
                <VisitHistoryLine history={visitHistory} />
                <div className="p-4 space-y-2 text-sm">
                  <p>予約コース：{reservation?.courseName ?? '-'}</p>
                  <p>
                    ダイブレベル：
                    <span className="font-medium text-slate-800">
                      経験 {formatTotalDives(result.totalDives)}
                    </span>
                    {' ／ '}
                    {formatCCardSummary(result)}
                    {' ／ '}最終ダイブ：{formatLastDiveSummary(result)}
                  </p>
                  <p>
                    同意：リスク {result.agreeRisk ? '✅' : '❌'} ／医療処置{' '}
                    {result.agreeMedical ? '✅' : '❌'} ／写真{' '}
                    {result.agreePhoto ? '✅' : '⬜'}
                  </p>
                  <p>
                    本人確認：
                    {result.staffReviewStatus === '要対応'
                      ? <span className="font-semibold text-amber-800">要対応</span>
                      : result.customerId ? '台帳反映済' : '台帳未紐付け'}
                    {' ／ '}健康確認：{result.staffCheckStatus || '未確認'}
                  </p>
                </div>
              </Card>
              {result.staffReviewStatus === '要対応' && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-sm text-amber-900 space-y-1">
                  <p>{result.staffReviewNotes || 'この問診票は本人確認が必要です。'}</p>
                  <p>詳細画面でご本人を確認し、顧客台帳へ反映してください。</p>
                </div>
              )}
              {canReadQuestionnaires && (
                <Button asChild variant="outline" className="h-auto min-h-9 w-full whitespace-normal py-2">
                  <Link href={`/questionnaires/${encodeURIComponent(result.id)}?from=scan`}>
                    {holdReason && !checkedIn ? '問診票の詳細・保留を確認' : '問診票の詳細を確認'}
                  </Link>
                </Button>
              )}
              {addError && (
                <Alert variant="destructive" role="alert">
                  <AlertDescription>{addError}</AlertDescription>
                </Alert>
              )}
              {checkedIn ? (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" onClick={startNextCheckin}>次の受付へ</Button>
                  {canReadRoster && (
                    <Button asChild variant="outline">
                      <Link href="/roster"><ClipboardList className="size-4" aria-hidden="true" />名簿を開く</Link>
                    </Button>
                  )}
                </div>
              ) : blockedReason ? (
                <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
                  {blockedReason}
                </p>
              ) : (
                <ScanRosterAction
                  reservation={reservation}
                  canReadReservations={canReadReservations}
                  canWriteRoster={canWriteRoster}
                  adding={adding}
                  retryingExisting={needsRosterRetry}
                  onAdd={handleAdd}
                  visitCountGuideText={visitCountGuide(result)}
                />
              )}
            </section>
          )}
          {!result && candidates.length === 0 && fallbackGuidance && (
            <Card className="rounded-xl border-amber-200 bg-amber-50/60 p-4 space-y-3 shadow-none">
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-amber-950">{fallbackGuidance.title}</h2>
                <p className="text-xs text-amber-900">{fallbackGuidance.description}</p>
              </div>
              <ol className="list-decimal list-inside space-y-1 text-xs text-amber-950">
                {fallbackGuidance.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              {fallbackGuidance.noPermissionNote && (
                <p className="text-xs text-amber-900 bg-white/80 border border-amber-200 rounded px-2.5 py-1.5">
                  {fallbackGuidance.noPermissionNote}
                </p>
              )}
              <p className="text-xs font-medium text-amber-950 bg-white/80 border border-amber-200 rounded px-2.5 py-1.5">
                {fallbackGuidance.holdNote}
              </p>
              <div className="flex flex-wrap gap-2">
                {fallbackGuidance.showResearch && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setQuery('')
                      setError('')
                      setFallbackKind('none')
                      searchInputRef.current?.focus()
                    }}
                  >
                    検索し直す
                  </Button>
                )}
                {fallbackGuidance.showRetry && (
                  <Button type="button" variant="outline" size="sm" onClick={load} disabled={adding}>
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                    {fallbackGuidance.kind === 'load_failed' ? '再試行（更新）' : '当日問診を再取得'}
                  </Button>
                )}
                {fallbackGuidance.reservationLink && (
                  <Button asChild size="sm">
                    <Link href={fallbackGuidance.reservationLink}>
                      予約管理で当日予約を確認
                    </Link>
                  </Button>
                )}
              </div>
            </Card>
          )}
          {!result && candidates.length === 0 && !fallbackGuidance && (
            <Card className="rounded-xl border-dashed p-6 text-center text-sm text-slate-500 shadow-none">
              受付するお客様を選択すると、問診と来店履歴を確認できます。
            </Card>
          )}
        </div>
      </div>
    </AppShell>
  )
}
/** 初回／再来店の表示（Issue #96）。来店回数は今回の受付を含まない */
function VisitHistoryLine({ history }: { history: VisitHistoryView | null }) {
  if (!history) return null
  if (history.status === 'forbidden' || history.status === 'unconfirmed') {
    const message = history.status === 'forbidden'
      ? '来店履歴：顧客台帳の閲覧権限がないため表示できません'
      : history.reason === 'needs_review'
        ? '来店履歴：詳細画面で本人確認し、顧客台帳へ反映すると表示します'
        : '来店履歴：この問診は顧客台帳に紐付いていないため表示できません'
    return <p className="px-4 py-2 text-sm bg-gray-50 border-b text-gray-600">{message}</p>
  }
  if (history.status === 'first') {
    return (
      <p className="px-4 py-2 text-sm bg-sky-50 border-b text-sky-900">
        <span className="font-bold">🔰 初回のご来店</span>
      </p>
    )
  }
  return (
    <p className="px-4 py-2 text-sm bg-emerald-50 border-b text-emerald-900">
      <span className="font-bold">🔁 再来店（{history.pastVisits + 1}回目）</span>
      <span className="ml-2">
        前回のダイブ：{history.previousDiveDate ? history.previousDiveDate.replaceAll('-', '/') : '記録なし'}
      </span>
    </p>
  )
}

/** 名簿追加（受付）で来店回数がどうなるかの案内（Issue #96、docs/13） */
function visitCountGuide(questionnaire: QuestionnaireData): string {
  if (isAutoLinkedProfileReview(questionnaire)) {
    return `名簿へ追加（受付）すると、顧客 ${questionnaire.customerId} の来店回数を一度だけ加算します。連絡先などの違いは、詳細画面で本人確認して顧客台帳へ反映してください。`
  }
  if (hasConfirmedCustomer(questionnaire)) {
    return '名簿へ追加（受付）すると、この予約の来店回数を顧客台帳へ一度だけ加算します。'
  }
  if (questionnaire.staffReviewStatus === '要対応') {
    return '名簿への追加（受付）はできます。来店回数は、詳細画面で本人確認して顧客台帳へ反映（または新規顧客として登録）した時点で加算されます。'
  }
  return 'この問診は顧客台帳に紐付いていないため、名簿へ追加しても来店回数には入りません。'
}

export default function ScanPage() {
  return (
    <PermissionGuard
      anyOf={['questionnaires.read', 'questionnaires.write', 'roster.write']}
      title="QR受付の権限がありません"
    >
      <Suspense>
        <ScanContent />
      </Suspense>
    </PermissionGuard>
  )
}
