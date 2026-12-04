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
import { useAuth } from '@/lib/authContext'
import { fetchQuestionnaireById, fetchQuestionnaireListItems } from '@/lib/api'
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
  const router = useRouter()
  const searchParams = useSearchParams()
  const { id } = useParams<{ id: string }>()
  const fromScan = searchParams.get('from') === 'scan'
  const [questionnaire, setQuestionnaire] = useState<QuestionnaireData | null>(null)
  const [summary, setSummary] = useState<QuestionnaireListItem | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const [detail, items] = await Promise.all([
        fetchQuestionnaireById(id),
        fetchQuestionnaireListItems({ id, fresh: true }),
      ])
      setQuestionnaire(detail)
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
