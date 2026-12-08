'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import Navigation from '@/components/Navigation'
import PermissionGuard from '@/components/PermissionGuard'
import StaffQuestionnaireCheck from '@/components/StaffQuestionnaireCheck'
import QuestionnaireAnswers from '@/components/QuestionnaireAnswers'
import QuestionnaireHealthAlerts from '@/components/QuestionnaireHealthAlerts'
import QuestionnaireIdentityReview from '@/components/QuestionnaireIdentityReview'
import CancellationRequestAlert from '@/components/CancellationRequestAlert'
import { useAuth, usePermission } from '@/lib/authContext'
import { ApiRequestError, fetchQuestionnaireById, fetchQuestionnaireListItems } from '@/lib/api'
import { staffLoginUrl } from '@/lib/staffLoginDestination'
import { reservationStatusLabel } from '@/lib/reservationStatus'
import { todayInTokyo } from '@/lib/questionnaireList'
import type { QuestionnaireData, QuestionnaireListItem } from '@/types'

function LoadingScreen() {
  return <div className="min-h-screen flex items-center justify-center text-gray-400 text-sm">読み込み中…</div>
}

/** 問診票詳細（Issue #126）。ダイブ日に関係なく、問診票IDで直接開ける。 */
export default function QuestionnaireDetailPage() {
  return (
    <PermissionGuard permission="questionnaires.read" title="問診票の閲覧権限がありません">
      <Suspense fallback={<LoadingScreen />}>
        <QuestionnaireDetail />
      </Suspense>
    </PermissionGuard>
  )
}

function QuestionnaireDetail() {
  const user = useAuth()
  const canWriteQuestionnaires = usePermission('questionnaires.write')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { id } = useParams<{ id: string }>()
  const fromScan = searchParams.get('from') === 'scan'
  const [questionnaire, setQuestionnaire] = useState<QuestionnaireData | null>(null)
  const [summary, setSummary] = useState<QuestionnaireListItem | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [holdReasonInput, setHoldReasonInput] = useState('')
  const [holdSaving, setHoldSaving] = useState(false)
  const [holdMessage, setHoldMessage] = useState('')

  const load = useCallback(async () => {
    try {
      const [detail, items] = await Promise.all([
        fetchQuestionnaireById(id),
        fetchQuestionnaireListItems({ id, fresh: true }),
      ])
      setQuestionnaire(detail)
      setHoldReasonInput(detail.checkinHoldReason ?? '')
      setSummary(items[0] ?? null)
      setError('')
    } catch {
      setError('問診票が見つからないか、読み込めませんでした。通信状態を確認してください。')
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    if (user === undefined) return
    if (!user) {
      router.push(staffLoginUrl(`/questionnaires/${id}`))
      return
    }
    void load()
  }, [user, router, id, load])

  if (user === undefined || loading) return <LoadingScreen />

  const backLink = fromScan
    ? { href: `/questionnaire/scan?id=${encodeURIComponent(id)}`, label: '← QR受付へ戻る' }
    : { href: '/questionnaires', label: '← 問診票一覧へ' }
  const isToday = summary?.diveDate === todayInTokyo()
  const isHeld = Boolean(questionnaire?.checkinHoldReason?.trim())

  async function handleSaveHold(nextReason: string) {
    if (!questionnaire) return
    setHoldSaving(true)
    setHoldMessage('')
    try {
      const res = await fetch('/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: questionnaire.id, checkinHoldReason: nextReason }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new ApiRequestError(body?.error || '保留状態の保存に失敗しました', res.status)
      }
      if (body.questionnaire) {
        setQuestionnaire(body.questionnaire as QuestionnaireData)
        setHoldReasonInput((body.questionnaire as QuestionnaireData).checkinHoldReason ?? '')
      }
      setHoldMessage(nextReason.trim() ? '受付を保留にしました。解除するまで名簿へ追加できません。' : '受付保留を解除しました。')
    } catch (err) {
      setHoldMessage(err instanceof ApiRequestError ? err.message : '保留状態の保存に失敗しました。')
    } finally {
      setHoldSaving(false)
    }
  }

  return (
    <div className="min-h-screen">
      <Navigation />
      <main className="max-w-5xl mx-auto px-4 py-6 pb-20 md:pb-6 space-y-4">
        <div className="flex items-center gap-3">
          <Link href={backLink.href} className="text-sm text-ocean-700 hover:underline">{backLink.label}</Link>
          <div className="flex-1" />
          {questionnaire && (
            <button onClick={() => void load()} className="text-xs border rounded-lg px-2 py-1">更新</button>
          )}
        </div>

        {error && (
          <div role="alert" className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-700">
            {error}
          </div>
        )}

        {questionnaire && (
          <>
            <div>
              <h1 className="text-xl font-bold text-gray-800">
                🩺 {questionnaire.lastName} {questionnaire.firstName} 様の問診票
              </h1>
              <p className="text-sm text-gray-500 mt-1">
                ダイブ日 {summary?.diveDate || '不明'}
                {summary?.courseName && ` ・ ${summary.courseName}`}
                {summary?.reservationStatus && ` ・ 予約 ${reservationStatusLabel(summary.reservationStatus)}`}
                {' ・ '}
                {questionnaire.qrUsed ? '受付済' : '未受付'}
                {isHeld && (
                  <span className="ml-2 inline-block text-xs px-2 py-0.5 rounded bg-red-100 text-red-800">
                    受付保留中
                  </span>
                )}
              </p>
            </div>

            <div className="grid gap-4 md:grid-cols-2 items-start">
              <section className="space-y-4" aria-label="確認と対応">
                {summary?.cancellationRequestPending && <CancellationRequestAlert />}
                <QuestionnaireHealthAlerts questionnaire={questionnaire} />
                <QuestionnaireIdentityReview
                  key={questionnaire.id}
                  questionnaire={questionnaire}
                  onUpdated={setQuestionnaire}
                />
                <StaffQuestionnaireCheck
                  key={`check-${questionnaire.id}`}
                  questionnaire={questionnaire}
                  onSaved={setQuestionnaire}
                />
                {canWriteQuestionnaires && !questionnaire.qrUsed && (
                  <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-2.5">
                    <h2 className="text-sm font-semibold text-gray-800">代替受付・保留管理</h2>
                    <p className="text-xs text-gray-500">
                      問診・同意・本人確認が揃わない場合は保留にしておくと、誤って名簿へ追加されるのを防げます。
                    </p>
                    <input
                      type="text"
                      value={holdReasonInput}
                      onChange={(e) => setHoldReasonInput(e.target.value)}
                      maxLength={200}
                      placeholder="保留理由（例: 医師許可書未確認、保護者同意確認待ち）"
                      className="w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ocean-500"
                    />
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={holdSaving || !holdReasonInput.trim()}
                        onClick={() => void handleSaveHold(holdReasonInput)}
                        className="text-xs px-3 py-1.5 rounded border border-red-300 bg-red-50 text-red-800 hover:bg-red-100 disabled:opacity-50"
                      >
                        受付を保留にする
                      </button>
                      {isHeld && (
                        <button
                          type="button"
                          disabled={holdSaving}
                          onClick={() => void handleSaveHold('')}
                          className="text-xs px-3 py-1.5 rounded border border-ocean-300 text-ocean-700 hover:bg-ocean-50 disabled:opacity-50"
                        >
                          保留を解除する
                        </button>
                      )}
                    </div>
                    {holdMessage && (
                      <p role="status" className="text-xs text-gray-700">{holdMessage}</p>
                    )}
                  </div>
                )}
                {!questionnaire.qrUsed && isToday && !fromScan && (
                  <Link
                    href={`/questionnaire/scan?id=${encodeURIComponent(questionnaire.id)}`}
                    className="block w-full rounded-lg border border-green-600 bg-white px-3 py-2 text-center text-sm font-medium text-green-700 hover:bg-green-50"
                  >
                    QR受付画面で名簿へ追加する
                  </Link>
                )}
              </section>
              <section className="space-y-4" aria-label="回答内容">
                <QuestionnaireAnswers questionnaire={questionnaire} courseName={summary?.courseName} />
              </section>
            </div>
          </>
        )}
      </main>
    </div>
  )
}
