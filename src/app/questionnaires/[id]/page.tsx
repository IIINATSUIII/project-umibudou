'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import Navigation from '@/components/Navigation'
import PermissionGuard from '@/components/PermissionGuard'
import StaffQuestionnaireCheck from '@/components/StaffQuestionnaireCheck'
import { calculateAgeAtDive, isGuardianConsentConfirmed } from '@/lib/questionnaireValidation'
import QuestionnaireAnswers from '@/components/QuestionnaireAnswers'
import QuestionnaireHealthAlerts from '@/components/QuestionnaireHealthAlerts'
import QuestionnaireIdentityReview from '@/components/QuestionnaireIdentityReview'
import CancellationRequestAlert from '@/components/CancellationRequestAlert'
import { useAuth, usePermission } from '@/lib/authContext'
import {
  ApiRequestError,
  fetchQuestionnaireById,
  fetchQuestionnaireListItems,
  updateQuestionnaireParticipantStatus,
} from '@/lib/api'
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
  const canWriteReservations = usePermission('reservations.write')
  const router = useRouter()
  const searchParams = useSearchParams()
  const { id } = useParams<{ id: string }>()
  const fromScan = searchParams.get('from') === 'scan'
  const [questionnaire, setQuestionnaire] = useState<QuestionnaireData | null>(null)
  const [summary, setSummary] = useState<QuestionnaireListItem | null>(null)
  const [loadedAt, setLoadedAt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [participantNote, setParticipantNote] = useState('')
  const [participantSaving, setParticipantSaving] = useState(false)
  const [participantMessage, setParticipantMessage] = useState('')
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
      setParticipantNote(detail.participantStatusNote ?? '')
      setHoldReasonInput(detail.checkinHoldReason ?? '')
      setSummary(items[0] ?? null)
      setLoadedAt(Date.now())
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
  const participantStatus = questionnaire?.participantStatus ?? 'active'
  const isPending = questionnaire?.submissionState === 'pending'
  const isHeld = Boolean(questionnaire?.checkinHoldReason?.trim())
  const replacementPath = questionnaire?.replacementToken
    ? `/questionnaire/${encodeURIComponent(questionnaire.replacementToken)}`
    : null
  const pendingLinkExpired = isPending && participantStatus === 'replaced' &&
    !questionnaire?.replacementUsedByQuestionnaireId &&
    !(Date.parse(questionnaire?.replacementTokenExpiresAt ?? '') > loadedAt)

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
      setHoldMessage(nextReason.trim() ? '受付を保留にしました。解除するまで受付・名簿追加できません。' : '受付保留を解除しました。')
    } catch (err) {
      setHoldMessage(err instanceof ApiRequestError ? err.message : '保留状態の保存に失敗しました。')
    } finally {
      setHoldSaving(false)
    }
  }

  async function handleParticipantStatusChange(nextStatus: 'active' | 'cancelled' | 'replaced') {
    if (!questionnaire) return
    setParticipantSaving(true)
    setParticipantMessage('')
    try {
      const noteToSend = nextStatus === 'active' ? '' : participantNote
      const updated = await updateQuestionnaireParticipantStatus(
        questionnaire.id,
        nextStatus,
        noteToSend,
        isPending,
      )
      setQuestionnaire(updated)
      setLoadedAt(Date.now())
      setParticipantNote(updated.participantStatusNote ?? '')
      setParticipantMessage(
        nextStatus === 'active'
          ? '参加者の状態を有効に戻しました。'
          : nextStatus === 'replaced'
            ? isPending
              ? '未完了の記録を残し、再提出用の問診リンクを発行しました。'
              : '旧問診・同意を残したまま交代登録し、交代者専用の1回限り問診URLを発行しました。'
            : '問診・同意の記録を残したまま提出枠から除外しました。',
      )
    } catch (err) {
      setParticipantMessage(err instanceof ApiRequestError ? err.message : '参加者状態の更新に失敗しました。')
    } finally {
      setParticipantSaving(false)
    }
  }

  async function handleSaveParticipantNoteOnly() {
    if (!questionnaire) return
    setParticipantSaving(true)
    setParticipantMessage('')
    try {
      const res = await fetch('/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: questionnaire.id, participantStatusNote: participantNote }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new ApiRequestError(body?.error || 'メモの保存に失敗しました', res.status)
      }
      if (body.questionnaire) {
        setQuestionnaire(body.questionnaire as QuestionnaireData)
        setParticipantNote((body.questionnaire as QuestionnaireData).participantStatusNote ?? '')
      }
      setParticipantMessage('メモを保存しました。')
    } catch (err) {
      setParticipantMessage(err instanceof ApiRequestError ? err.message : 'メモの保存に失敗しました。')
    } finally {
      setParticipantSaving(false)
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
                {isPending ? '提出未完了' : questionnaire.qrUsed ? '受付済' : '未受付'}
                {participantStatus !== 'active' && (
                  <span className="ml-2 inline-block text-xs px-2 py-0.5 rounded bg-amber-100 text-amber-900">
                    {participantStatus === 'replaced'
                      ? isPending ? '再提出リンク発行済み' : '参加者交代（提出枠外）'
                      : '一部キャンセル（提出枠外）'}
                  </span>
                )}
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
                {!isPending && (
                  <>
                    {(() => {
                      const ageAtDive = calculateAgeAtDive(questionnaire.birthDate, summary?.diveDate)
                      if (ageAtDive === null || ageAtDive >= 18) return null
                      const confirmed = isGuardianConsentConfirmed(questionnaire.guardianConsentStatus)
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
                            未成年参加者（{ageAtDive}歳）— 保護者同意：{questionnaire.guardianConsentStatus || '未確認'}
                          </p>
                          {!confirmed && (
                            <p className="mt-0.5 text-xs">
                              保護者同伴または事前同意書の受領を確認し、下のスタッフ確認から記録してください。
                            </p>
                          )}
                        </div>
                      )
                    })()}
                    <QuestionnaireHealthAlerts questionnaire={questionnaire} />
                    <QuestionnaireIdentityReview
                      key={questionnaire.id}
                      questionnaire={questionnaire}
                      onUpdated={setQuestionnaire}
                    />
                    <StaffQuestionnaireCheck
                      key={`check-${questionnaire.id}`}
                      questionnaire={questionnaire}
                      diveDate={summary?.diveDate}
                      onSaved={setQuestionnaire}
                    />
                  </>
                )}
                {canWriteQuestionnaires && (
                  <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-2.5">
                    <h2 className="text-sm font-semibold text-gray-800">
                      {isPending ? '未完了の問診を再提出' : '参加者の変更・一部キャンセル（複数人予約）'}
                    </h2>
                    <p className="text-xs text-gray-500">
                      {isPending
                        ? '未完了の記録を残したまま、1回限りの専用リンクで問診を提出し直せます。発行したリンクを参加者に案内してください。'
                        : '提出済みの問診・同意記録を残したまま提出枠から外すと、同じ予約人数のまま交代者が問診を提出できます。'}
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={participantNote}
                        onChange={(e) => setParticipantNote(e.target.value)}
                        maxLength={200}
                        placeholder="メモ（例: 同伴者交代、1名のみキャンセル）"
                        className="flex-1 border border-gray-300 rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-ocean-500"
                      />
                      <button
                        type="button"
                        disabled={participantSaving}
                        onClick={() => void handleSaveParticipantNoteOnly()}
                        className="text-xs px-2.5 py-1.5 rounded border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50 shrink-0"
                      >
                        メモ保存
                      </button>
                    </div>
                    {questionnaire.qrUsed && !isPending ? (
                      <p className="text-xs text-gray-500">受付済みの問診票は交代・一部キャンセルに変更できません。</p>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {!isPending && participantStatus !== 'active' && (
                          <button
                            type="button"
                            disabled={participantSaving}
                            onClick={() => void handleParticipantStatusChange('active')}
                            className="text-xs px-2.5 py-1.5 rounded border border-ocean-300 text-ocean-700 hover:bg-ocean-50 disabled:opacity-50"
                          >
                            有効な参加者に戻す
                          </button>
                        )}
                        {canWriteReservations && (isPending
                          ? (participantStatus === 'active' && summary?.pendingSubmission === 'needsRecovery') || pendingLinkExpired
                          : participantStatus !== 'replaced') && (
                          <button
                            type="button"
                            disabled={participantSaving}
                            onClick={() => void handleParticipantStatusChange('replaced')}
                            className="text-xs px-2.5 py-1.5 rounded border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                          >
                            {isPending
                              ? pendingLinkExpired ? '再提出用リンクを再発行' : '再提出用リンクを発行'
                              : '参加者交代として専用枠を発行'}
                          </button>
                        )}
                        {!isPending && participantStatus !== 'cancelled' && (
                          <button
                            type="button"
                            disabled={participantSaving}
                            onClick={() => void handleParticipantStatusChange('cancelled')}
                            className="text-xs px-2.5 py-1.5 rounded border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-50"
                          >
                            一部キャンセルとして枠を空ける
                          </button>
                        )}
                      </div>
                    )}
                    {participantMessage && (
                      <p role="status" className="text-xs text-gray-700">{participantMessage}</p>
                    )}
                    {participantStatus === 'replaced' && replacementPath && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 space-y-1.5 text-xs">
                        <p className="font-medium text-amber-950">
                          {isPending ? '再提出専用の1回限り問診リンク' : '交代者専用の1回限り問診URL（共有URLからはこの枠を消費できません）'}
                        </p>
                        {questionnaire.replacementUsedByQuestionnaireId ? (
                          <p className="text-green-800 font-medium">
                            使用済み（問診ID {questionnaire.replacementUsedByQuestionnaireId}）
                          </p>
                        ) : pendingLinkExpired ? (
                          <p>再提出リンクの有効期限が切れています。</p>
                        ) : (
                          <div className="flex items-center gap-2">
                            <a href={replacementPath} className="flex-1 truncate bg-white border border-amber-200 rounded px-2 py-1 font-mono text-[11px] text-gray-800 hover:underline">
                              {replacementPath}
                            </a>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(new URL(replacementPath, window.location.origin).href)
                                  setParticipantMessage('問診リンクをコピーしました。')
                                } catch {
                                  setParticipantMessage('自動でコピーできませんでした。リンクのメニューからリンク先をコピーしてください。')
                                }
                              }}
                              className="px-2 py-1 rounded border border-amber-300 bg-white text-amber-900 hover:bg-amber-100 shrink-0"
                            >
                              コピー
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
                {isHeld && !canWriteQuestionnaires && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                    <p className="font-semibold">受付保留の理由</p>
                    <p className="whitespace-pre-wrap break-words">{questionnaire.checkinHoldReason}</p>
                  </div>
                )}
                {!isPending && canWriteQuestionnaires && (!questionnaire.qrUsed || isHeld) && (
                  <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-2.5">
                    <h2 className="text-sm font-semibold text-gray-800">代替受付・保留管理</h2>
                    <p className="text-xs text-gray-500">
                      問診・同意・本人確認が揃わない場合は保留にしておくと、誤って受付・名簿追加されるのを防げます。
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
                      {!questionnaire.qrUsed && (
                        <button
                          type="button"
                          disabled={holdSaving || !holdReasonInput.trim()}
                          onClick={() => void handleSaveHold(holdReasonInput)}
                          className="text-xs px-3 py-1.5 rounded border border-red-300 bg-red-50 text-red-800 hover:bg-red-100 disabled:opacity-50"
                        >
                          受付を保留にする
                        </button>
                      )}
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
                {!isPending && !questionnaire.qrUsed && isToday && !fromScan && (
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
