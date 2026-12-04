'use client'

import { useCallback, useEffect, useRef, useState, Suspense } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import Link from 'next/link'
import StaffQuestionnaireCheck from '@/components/StaffQuestionnaireCheck'
import Navigation from '@/components/Navigation'
import PermissionGuard from '@/components/PermissionGuard'
import CheckinInbox from '@/components/CheckinInbox'
import MobileCheckinSetup from '@/components/MobileCheckinSetup'
import { staffLoginUrl } from '@/lib/staffLoginDestination'
import { useAuth, usePermission } from '@/lib/authContext'
import { addRoster, fetchCustomers, fetchQuestionnaireById, fetchQuestionnaires, fetchReservations, reassignQuestionnaireCustomer } from '@/lib/api'
import type { Customer, QuestionnaireData, Reservation } from '@/types'
import { matchesQuestionnaire } from '@/lib/questionnaireUtils'
import { getQuestionnaireScanError } from '@/lib/questionnaireToken'
import { describeReasons, findCustomerCandidates, isAutoLinkedProfileReview, PENDING_NEW_CUSTOMER_NOTE } from '@/lib/customerMatching'
import { hasConfirmedCustomer } from '@/lib/visitCount'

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

function ScanContent() {
  const user = useAuth()
  // フックは毎回同じ順番で呼ぶ必要があるため、&& で短絡させずに両方を先に呼ぶ。
  const canWriteQuestionnaires = usePermission('questionnaires.write')
  const canWriteCustomers = usePermission('customers.write')
  const canReassignCustomer = canWriteQuestionnaires && canWriteCustomers
  const router = useRouter()
  const searchParams = useSearchParams()
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const initialLookupRef = useRef('')
  const lookupSequenceRef = useRef(0)
  const [query, setQuery] = useState(
    searchParams.get('token') ?? searchParams.get('id') ?? ''
  )
  const [questionnaires, setQuestionnaires] = useState<QuestionnaireData[]>([])
  const [reservations, setReservations] = useState<Reservation[]>([])
  const [result, setResult] = useState<QuestionnaireData | null>(null)
  const [customers, setCustomers] = useState<Customer[]>([])
  const [selectedCustomerId, setSelectedCustomerId] = useState('')
  const [customerLoadError, setCustomerLoadError] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [resolveError, setResolveError] = useState('')
  const [reassignOpen, setReassignOpen] = useState(false)
  const [reassignCustomerId, setReassignCustomerId] = useState('')
  const [reassigning, setReassigning] = useState(false)
  const [reassignError, setReassignError] = useState('')
  const [reassignNotice, setReassignNotice] = useState<{ previousCustomerId: string; warning: string } | null>(null)
  const [candidates, setCandidates] = useState<QuestionnaireData[]>([])
  const [error, setError] = useState('')
  const [cameraError, setCameraError] = useState('')
  const [loading, setLoading] = useState(true)
  const [cameraOn, setCameraOn] = useState(false)
  const [added, setAdded] = useState(false)
  const [adding, setAdding] = useState(false)
  const [inboxRevision, setInboxRevision] = useState(0)
  const [checkInMethod, setCheckInMethod] = useState<'QR読取' | '手動照合'>(
    '手動照合'
  )

  const load = useCallback(async () => {
    setLoading(true)
    try {
      // QR照合の事前ロードは5分間隔なので、送信直後の問診も漏れないよう最新を読む
      const [qs, rs] = await Promise.all([
        fetchQuestionnaires({ fresh: true }),
        fetchReservations({ fresh: true }),
      ])
      const today = new Date().toLocaleDateString('sv-SE', {
        timeZone: 'Asia/Tokyo',
      })
      const ids = new Set(
        rs.filter((r) => r.diveDate === today).map((r) => r.id)
      )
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
      setReassignOpen(false)
      setReassignCustomerId('')
      setReassignError('')
      setReassignNotice(null)
      setCustomerLoadError(false)
      setError('')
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
      setCandidates([])
      setResult(null)
    } else if (found.length === 1)
      lookup(found[0].qrToken || found[0].id, '手動照合')
    else {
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
      setInboxRevision(value => value + 1)
      setQuestionnaires((current) => current.map((item) =>
        item.id === result.id ? { ...item, qrUsed: true } : item,
      ))
    } catch (error) {
      setError(error instanceof Error ? error.message : '名簿への追加に失敗しました。時間をおいて再度お試しください。')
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
      // 新しく提出された問診も取得し、mainの既存QR照合で予約状態を再確認する。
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
      const data = await response.json() as { error?: string; questionnaire?: QuestionnaireData }
      if (!response.ok) throw new Error(data.error ?? '顧客台帳への反映に失敗しました。')
      const updated = data.questionnaire ?? await fetchQuestionnaireById(result.id)
      setResult(updated)
      setSelectedCustomerId(initialCustomerId(updated))
      setQuestionnaires((prev) => prev.map((q) => q.id === updated.id ? updated : q))
    } catch (err) {
      setResolveError(err instanceof Error ? err.message : '顧客台帳への反映に失敗しました。')
    } finally {
      setResolving(false)
    }
  }

  async function resolveExistingCustomer() {
    if (!result || result.staffReviewStatus !== '要対応' || !selectedCustomerId) return
    const customer = customers.find((item) => item.id === selectedCustomerId)
    if (!customer) {
      setResolveError('顧客を選択してください。')
      return
    }
    const guestName = `${result.lastName} ${result.firstName}`
    const customerName = `${customer.lastName} ${customer.firstName}`
    if (!window.confirm(
      `${guestName} 様の問診票を、本人確認した顧客 ${customer.id}（${customerName}）へ反映します。氏名・連絡先・健康情報を問診の内容で更新します。来店回数は名簿へ追加（受付）した予約だけ一度加算します。よろしいですか？`
    )) return
    await submitResolution({ customerId: customer.id })
  }

  async function registerAsNewCustomer() {
    if (!result || result.staffReviewStatus !== '要対応' || (result.customerId && !isPendingNewCustomer(result))) return
    if (!window.confirm(
      `${result.lastName} ${result.firstName} 様は既存の顧客とは別人として、新しい顧客を台帳に登録します。よろしいですか？`
    )) return
    await submitResolution({ createCustomer: true })
  }

  function openReassignPanel() {
    setReassignOpen(true)
    setReassignError('')
    setReassignCustomerId('')
    if (customers.length === 0) {
      void fetchCustomers().then(setCustomers).catch(() => setCustomerLoadError(true))
    }
  }

  async function handleReassign(target: { customerId: string } | { createCustomer: true }) {
    if (!result || !result.customerId) return
    const targetLabel = 'createCustomer' in target
      ? '新規顧客として登録して付け替え'
      : (() => {
          const c = customers.find((item) => item.id === target.customerId)
          return c ? `${c.id}（${c.lastName} ${c.firstName}）へ付け替え` : `${target.customerId} へ付け替え`
        })()
    if (!window.confirm(
      `この問診票の顧客紐付けを ${result.customerId} から ${targetLabel} ます。\n\n` +
      `・元の顧客（${result.customerId}）からは、この予約の来店加算を取り消します（同じ予約に他の問診が残っている場合を除く）。\n` +
      `・元の顧客のプロフィールや申告内容は自動では戻せないため、必要に応じて顧客詳細画面で手修正してください。\n\nよろしいですか？`
    )) return

    setReassigning(true)
    setReassignError('')
    try {
      const res = await reassignQuestionnaireCustomer(result.id, target)
      setResult(res.questionnaire)
      setQuestionnaires((prev) => prev.map((q) => q.id === res.questionnaire.id ? res.questionnaire : q))
      setReassignOpen(false)
      setReassignCustomerId('')
      setReassignNotice({ previousCustomerId: res.previousCustomerId, warning: res.warning })
      void fetchCustomers().then(setCustomers).catch(() => undefined)
    } catch (err) {
      setReassignError(err instanceof Error ? err.message : '顧客の付け替えに失敗しました。')
    } finally {
      setReassigning(false)
    }
  }

  const matchCandidates = result && result.staffReviewStatus === '要対応'
    ? findCustomerCandidates(customers, result)
    : []
  const candidateIds = new Set(matchCandidates.map(({ customer }) => customer.id))
  const otherCustomers = customers.filter((customer) => !candidateIds.has(customer.id))

  const reservation =
    result && reservations.find((r) => r.id === result.reservationId)
  const alerts = result
    ? HEALTH_FLAGS.filter(([key]) => result[key] === true)
    : []
  if (user === undefined || loading)
    return (
      <div className="min-h-screen flex items-center justify-center text-gray-400 text-sm">
        読み込み中…
      </div>
    )
  return (
    <div className="min-h-screen">
      <Navigation />
      <main className="max-w-lg mx-auto px-4 py-6 pb-20 md:pb-6 space-y-4">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-bold text-gray-800 flex-1">
            📷 QRコード読取・問診確認
          </h1>
          <button
            onClick={load}
            className="text-xs border rounded-lg px-2 py-1"
          >
            更新
          </button>
        </div>
        <CheckinInbox onSelect={selectIncoming} disabled={adding || resolving} refreshKey={inboxRevision} />
        <MobileCheckinSetup />
        <section className="bg-white rounded-xl border p-4 space-y-3">
          <button
            onClick={cameraOn ? stopCamera : startCamera}
            className="w-full bg-ocean-600 text-white py-3 rounded-lg font-medium"
          >
            {cameraOn ? 'カメラを停止' : '📷 カメラを起動'}
          </button>
          {cameraOn && (
            <video
              ref={videoRef}
              muted
              playsInline
              className="w-full rounded-lg bg-black aspect-video object-cover"
            />
          )}
          {cameraError && (
            <p className="text-sm text-orange-700 bg-orange-50 p-3 rounded-lg">
              {cameraError}
            </p>
          )}
          <form onSubmit={manualSearch} className="flex gap-2">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="氏名・電話番号・QRトークン"
              className="flex-1 border rounded-lg px-3 py-2 text-sm"
            />
            <button className="bg-gray-700 text-white px-4 rounded-lg text-sm">
              検索
            </button>
          </form>
          <p className="text-xs text-gray-500">
            当日分の問診を事前ロード済み。QR読取時は最新の問診・予約状態をサーバーで照合します。
          </p>
        </section>
        {error && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700">
            {error}
          </div>
        )}
        {candidates.length > 0 && (
          <section className="bg-white rounded-xl border divide-y">
            {candidates.map((q) => (
              <button
                key={q.id}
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
          <section className="space-y-4">
            {reservation?.cancellationRequestStatus === 'pending' && (
              <div role="alert" className="bg-rose-50 border border-rose-300 rounded-xl p-4 text-sm text-rose-900">
                <p className="font-semibold">この予約にはお客様からのキャンセル申請があります（未対応）</p>
                <p className="mt-1">参加されるか本人に確認してから受付してください。参加しない場合は予約管理で申請を承認してください。</p>
              </div>
            )}
            {result.staffReviewStatus === '要対応' && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
                <p className="text-sm text-amber-900">
                  {result.staffReviewNotes || 'この問診票は本人確認が必要です。内容を確認してください。'}
                </p>
                <div>
                  <label htmlFor="review-customer" className="block text-sm font-medium text-amber-950 mb-1">
                    本人確認後、反映する顧客を選択
                  </label>
                  <select id="review-customer" value={selectedCustomerId}
                    onChange={(e) => setSelectedCustomerId(e.target.value)}
                    disabled={resolving || customerLoadError}
                    className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-gray-800">
                    <option value="">顧客IDを選択してください</option>
                    {matchCandidates.length > 0 && (
                      <optgroup label="照合候補（一致度の高い順）">
                        {matchCandidates.map(({ customer, reasons }) => (
                          <option key={customer.id} value={customer.id}>
                            {customer.id} · {customer.lastName} {customer.firstName} · {customer.birthDate || '生年月日なし'} · {describeReasons(reasons)}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    <optgroup label="その他の顧客">
                      {otherCustomers.map((customer) => (
                        <option key={customer.id} value={customer.id}>
                          {customer.id} · {customer.lastName} {customer.firstName} · {customer.phone}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                  <p className="mt-1 text-xs text-amber-900">
                    氏名・生年月日・連絡先をご本人に確認してから選んでください。
                  </p>
                </div>
                {customerLoadError && (
                  <p role="alert" className="text-sm text-red-700">顧客一覧を取得できませんでした。ページを再読み込みしてください。</p>
                )}
                {resolveError && <p role="alert" className="text-sm text-red-700">{resolveError}</p>}
                <button onClick={() => void resolveExistingCustomer()}
                  disabled={resolving || !selectedCustomerId || customerLoadError}
                  className="w-full rounded-lg bg-amber-700 px-3 py-2 text-sm font-medium text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50">
                  {resolving ? '顧客台帳へ反映中…' : '本人確認して顧客台帳へ反映'}
                </button>
                {(!result.customerId || isPendingNewCustomer(result)) && (
                  <button onClick={() => void registerAsNewCustomer()}
                    disabled={resolving}
                    className="w-full rounded-lg border border-amber-700 bg-white px-3 py-2 text-sm font-medium text-amber-800 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50">
                    別人のため新規顧客として登録
                  </button>
                )}
              </div>
            )}
            {result.staffReviewStatus === '確認済' && (
              <div className="bg-green-50 border border-green-200 rounded-xl p-3 text-sm text-green-800 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <p>{result.staffReviewNotes || '本人確認済みで、顧客台帳へ反映されています。'}</p>
                  {canReassignCustomer && result.customerId && !reassignOpen && (
                    <button
                      type="button"
                      onClick={openReassignPanel}
                      className="text-xs text-ocean-700 hover:text-ocean-900 underline shrink-0"
                    >
                      顧客を付け替える
                    </button>
                  )}
                </div>
                {result.customerId && (
                  <p className="text-xs text-green-700">
                    紐付け中の顧客：{' '}
                    <Link href={`/customers/${result.customerId}`} className="underline font-medium">
                      {result.customerId}
                    </Link>
                  </p>
                )}
              </div>
            )}
            {result.staffReviewStatus !== '要対応' && result.staffReviewStatus !== '確認済' && result.customerId && canReassignCustomer && !reassignOpen && (
              <div className="bg-gray-50 border border-gray-200 rounded-xl p-3 text-xs text-gray-700 flex items-center justify-between gap-2">
                <span>
                  紐付け中の顧客：{' '}
                  <Link href={`/customers/${result.customerId}`} className="text-ocean-700 underline font-medium">
                    {result.customerId}
                  </Link>
                </span>
                <button
                  type="button"
                  onClick={openReassignPanel}
                  className="text-ocean-700 hover:text-ocean-900 underline shrink-0"
                >
                  誤って紐付けた顧客を付け替える
                </button>
              </div>
            )}
            {reassignNotice && (
              <div role="status" className="bg-amber-50 border border-amber-300 rounded-xl p-3 text-xs text-amber-900 space-y-1">
                <p className="font-semibold">顧客の付け替えを完了しました。</p>
                <p>{reassignNotice.warning}</p>
                <p>
                  <Link href={`/customers/${reassignNotice.previousCustomerId}`} className="underline font-medium text-amber-950">
                    元の顧客（{reassignNotice.previousCustomerId}）の詳細画面を開いて確認・手修正する →
                  </Link>
                </p>
              </div>
            )}
            {reassignOpen && result.customerId && canReassignCustomer && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold text-amber-950">
                    顧客の紐付けを付け替える（現在：{result.customerId}）
                  </p>
                  <button
                    type="button"
                    disabled={reassigning}
                    onClick={() => setReassignOpen(false)}
                    className="text-xs text-amber-800 hover:underline"
                  >
                    閉じる
                  </button>
                </div>
                <p className="text-xs text-amber-900">
                  元の顧客からこの予約の来店加算を取り消し、新しい顧客へ反映します。元の顧客のプロフィール・申告内容は自動では戻らないため、付け替え後に顧客詳細で手修正してください。
                </p>
                <div>
                  <label htmlFor="reassign-customer" className="block text-xs font-medium text-amber-950 mb-1">
                    付け替え先の顧客を選択
                  </label>
                  <select
                    id="reassign-customer"
                    value={reassignCustomerId}
                    onChange={(e) => setReassignCustomerId(e.target.value)}
                    disabled={reassigning || customerLoadError}
                    className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm text-gray-800"
                  >
                    <option value="">付け替え先の顧客を選択してください</option>
                    {customers
                      .filter((c) => c.id !== result.customerId)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.id} · {c.lastName} {c.firstName} · {c.birthDate || '生年月日なし'} · {c.phone}
                        </option>
                      ))}
                  </select>
                </div>
                {reassignError && <p role="alert" className="text-sm text-red-700">{reassignError}</p>}
                <div className="flex flex-col gap-2">
                  <button
                    type="button"
                    disabled={reassigning || !reassignCustomerId || customerLoadError}
                    onClick={() => void handleReassign({ customerId: reassignCustomerId })}
                    className="w-full rounded-lg bg-amber-700 px-3 py-2 text-sm font-medium text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {reassigning ? '付け替え中…' : '選択した顧客へ付け替える'}
                  </button>
                  <button
                    type="button"
                    disabled={reassigning}
                    onClick={() => void handleReassign({ createCustomer: true })}
                    className="w-full rounded-lg border border-amber-700 bg-white px-3 py-2 text-sm font-medium text-amber-800 hover:bg-amber-50 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    新規顧客を作成して付け替える
                  </button>
                </div>
              </div>
            )}
            {alerts.length > 0 && (
              <div className="bg-red-50 border-2 border-red-300 rounded-xl p-4">
                <p className="font-bold text-red-700 mb-2">⚠️ 要注意項目</p>
                <ul className="text-sm text-red-700 space-y-1">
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
            )}
            <div className="bg-white rounded-xl border overflow-hidden">
              <div className="bg-ocean-600 text-white px-4 py-3">
                <p className="font-bold text-lg">
                  {result.lastName} {result.firstName}
                </p>
                <p className="text-sm opacity-80">
                  {result.lastNameKana} {result.firstNameKana}
                </p>
              </div>
              <div className="p-4 grid grid-cols-2 gap-3">
                <I label="生年月日" value={result.birthDate} />
                <I label="電話番号" value={result.phone} />
                <I
                  label="体調"
                  value={
                    result.condition === 'good'
                      ? '😊 良い'
                      : result.condition === 'normal'
                        ? '😐 普通'
                        : '😔 悪い'
                  }
                />
                <I
                  label="睡眠時間"
                  value={
                    result.sleepCategory ||
                    (result.sleepHours == null
                      ? '未回答'
                      : `${result.sleepHours}時間`)
                  }
                />
                <I
                  label="Cカード"
                  value={
                    result.hasCCard
                      ? `${result.cCardType}（${result.cCardOrg}）`
                      : 'なし'
                  }
                />
                <I
                  label="総本数"
                  value={
                    result.totalDives == null
                      ? '未回答'
                      : `${result.totalDives}本`
                  }
                />
                <I
                  label="フライト予定"
                  value={result.flightWithin48h ? 'あり' : 'なし'}
                />
                <I
                  label="前回のダイブ"
                  value={
                    result.lastDivePeriod || result.lastDiveDate || '未回答'
                  }
                />
                <I label="体調の詳細" value={result.conditionDetails || '－'} />
                <I
                  label="医師許可書（自己申告）"
                  value={
                    result.medicalCertificate === undefined
                      ? '未回答'
                      : result.medicalCertificate
                        ? 'あり'
                        : 'なし'
                  }
                />
                <I
                  label="許可書（スタッフ確認）"
                  value={result.doctorClearance || '未確認'}
                />
                <I label="予約コース" value={reservation?.courseName ?? '-'} />
              </div>
            </div>
            <div className="bg-white rounded-xl border p-4 text-sm space-y-1">
              <p>住所：{result.address}</p>
              <p>
                緊急連絡先：{result.emergencyName}（{result.emergencyRelation}）{' '}
                {result.emergencyPhone}
              </p>
              <p>
                同意：リスク {result.agreeRisk ? '✅' : '❌'} ／医療処置{' '}
                {result.agreeMedical ? '✅' : '❌'} ／写真{' '}
                {result.agreePhoto ? '✅' : '⬜'}
              </p>
            </div>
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
            <button
              disabled={adding || added}
              onClick={handleAdd}
              className="w-full bg-green-600 disabled:bg-gray-300 text-white py-3 rounded-lg font-medium"
            >
              {adding
                ? '追加中…'
                : added
                  ? '✅ 名簿に追加しました'
                  : '名簿へ追加'}
            </button>
            <p className="text-xs text-gray-500">{visitCountGuide(result)}</p>
          </section>
        )}
      </main>
    </div>
  )
}
/** 名簿追加（受付）で来店回数がどうなるかの案内（Issue #96、docs/13） */
function visitCountGuide(questionnaire: QuestionnaireData): string {
  if (isAutoLinkedProfileReview(questionnaire)) {
    return `名簿へ追加（受付）すると、顧客 ${questionnaire.customerId} の来店回数を一度だけ加算します。連絡先などの違いは、上で本人確認して顧客台帳へ反映してください。`
  }
  if (hasConfirmedCustomer(questionnaire)) {
    return '名簿へ追加（受付）すると、この予約の来店回数を顧客台帳へ一度だけ加算します。'
  }
  if (questionnaire.staffReviewStatus === '要対応') {
    return '名簿への追加（受付）はできます。来店回数は、上で本人確認して顧客台帳へ反映（または新規顧客として登録）した時点で加算されます。'
  }
  return 'この問診は顧客台帳に紐付いていないため、名簿へ追加しても来店回数には入りません。'
}

function I({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-sm font-medium text-gray-800">{value}</p>
    </div>
  )
}
export default function ScanPage() {
  return (
    <PermissionGuard
      anyOf={['questionnaires.read', 'questionnaires.write', 'roster.write']}
      title="QR受付・問診確認の権限がありません"
    >
      <Suspense>
        <ScanContent />
      </Suspense>
    </PermissionGuard>
  )
}
