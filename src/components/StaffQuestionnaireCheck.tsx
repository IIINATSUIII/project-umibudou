'use client'

import { useId, useState } from 'react'
import { usePermission } from '@/lib/authContext'
import { ClipboardCheck, Loader2, Save } from 'lucide-react'
import { toast } from 'sonner'
import type { QuestionnaireData } from '@/types'
import { isMinorAtDive } from '@/lib/questionnaireValidation'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Select, Textarea } from '@/components/ui/input'

/** 書き込み権限がない役職向け。保存ボタンを出さず、今の確認内容だけを表示する */
function StaffQuestionnaireCheckReadOnly({
  questionnaire,
  diveDate,
}: {
  questionnaire: QuestionnaireData
  diveDate?: string
}) {
  const showGuardianConsent =
    isMinorAtDive(questionnaire.birthDate, diveDate) || Boolean(questionnaire.guardianConsentStatus)
  return (
    <section className="bg-white rounded-xl border p-4 space-y-2 text-sm">
      <h3 className="font-semibold">スタッフ確認</h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-gray-500">医師許可書の持参確認</dt>
        <dd>{questionnaire.doctorClearance || '未確認'}</dd>
        {showGuardianConsent && (
          <>
            <dt className="text-gray-500">保護者同意の確認</dt>
            <dd>{questionnaire.guardianConsentStatus || '未確認'}</dd>
          </>
        )}
        <dt className="text-gray-500">確認状態</dt>
        <dd>{questionnaire.staffCheckStatus || '未確認'}</dd>
        <dt className="text-gray-500">スタッフメモ</dt>
        <dd className="whitespace-pre-wrap">{questionnaire.staffCheckNote || 'なし'}</dd>
      </dl>
      <p className="text-xs text-gray-500">閲覧のみです。確認内容の保存には、問診の更新権限が必要です。</p>
    </section>
  )
}

export default function StaffQuestionnaireCheck(props: {
  questionnaire: QuestionnaireData
  diveDate?: string
  onSaved: (q: QuestionnaireData) => void
}) {
  const canWriteQuestionnaires = usePermission('questionnaires.write')
  if (!canWriteQuestionnaires) {
    return <StaffQuestionnaireCheckReadOnly questionnaire={props.questionnaire} diveDate={props.diveDate} />
  }
  return <StaffQuestionnaireCheckForm {...props} />
}

function StaffQuestionnaireCheckForm({
  questionnaire,
  diveDate,
  onSaved,
}: {
  questionnaire: QuestionnaireData
  diveDate?: string
  onSaved: (q: QuestionnaireData) => void
}) {
  const formId = useId()
  const showGuardianConsent =
    isMinorAtDive(questionnaire.birthDate, diveDate) || Boolean(questionnaire.guardianConsentStatus)
  const [doctorClearance, setClearance] = useState<
    NonNullable<QuestionnaireData['doctorClearance']>
  >(questionnaire.doctorClearance || '')
  const [guardianConsentStatus, setGuardianConsentStatus] = useState<
    NonNullable<QuestionnaireData['guardianConsentStatus']>
  >(questionnaire.guardianConsentStatus === '未確認' ? '' : (questionnaire.guardianConsentStatus || ''))
  const [staffCheckStatus, setStatus] = useState(questionnaire.staffCheckStatus || '未確認')
  const [staffCheckNote, setNote] = useState(questionnaire.staffCheckNote || '')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')

  async function save() {
    if (saving) return
    setSaving(true)
    setMessage('')
    try {
      const delta = {
        doctorClearance,
        staffCheckStatus,
        staffCheckNote,
        ...(showGuardianConsent ? { guardianConsentStatus } : {}),
      }
      const response = await fetch('/api/questionnaires', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: questionnaire.id, ...delta }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok || body.ok !== true) {
        throw new Error(body.error || '保存結果を確認できませんでした')
      }
      onSaved({ ...questionnaire, ...delta })
      setMessage('保存しました')
      toast.success('スタッフ確認内容を保存しました')
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存できませんでした'
      setMessage(msg)
      toast.error(msg)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="rounded-xl shadow-none">
      <CardHeader className="border-b border-slate-100 px-4 py-3">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold text-slate-800">
          <ClipboardCheck className="h-4 w-4 text-ocean-600" />
          <span>スタッフ確認</span>
        </CardTitle>
      </CardHeader>
      <CardContent className="p-4">
        <fieldset disabled={saving} className="space-y-3.5 text-sm">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={formId + "-doctorClearance"} className="mb-1 block text-xs font-medium text-slate-600">
                医師許可書の持参確認
              </label>
              <Select
                id={formId + "-doctorClearance"}
                value={doctorClearance}
                onChange={(e) => setClearance(e.target.value as typeof doctorClearance)}
                className="w-full"
              >
                <option value="">未確認</option>
                <option value="持参あり">持参あり</option>
                <option value="なし">なし</option>
              </Select>
            </div>
            <div>
              <label htmlFor={formId + "-staffCheckStatus"} className="mb-1 block text-xs font-medium text-slate-600">確認状態</label>
              <Select
                id={formId + "-staffCheckStatus"}
                value={staffCheckStatus}
                onChange={(e) => setStatus(e.target.value as typeof staffCheckStatus)}
                className="w-full"
              >
                <option>未確認</option>
                <option>要対応</option>
                <option>確認済</option>
              </Select>
            </div>
          </div>

          {showGuardianConsent && (
            <div>
              <label htmlFor={formId + "-guardianConsentStatus"} className="mb-1 block text-xs font-medium text-slate-600">
                保護者同意の確認（未成年）
              </label>
              <Select
                id={formId + "-guardianConsentStatus"}
                value={guardianConsentStatus}
                onChange={(e) => setGuardianConsentStatus(e.target.value as typeof guardianConsentStatus)}
                className="w-full"
              >
                <option value="">未確認</option>
                <option value="同伴確認済">同伴確認済</option>
                <option value="事前同意書受領済">事前同意書受領済</option>
              </Select>
            </div>
          )}

          <div>
            <label htmlFor={formId + "-staffCheckNote"} className="mb-1 block text-xs font-medium text-slate-600">スタッフメモ</label>
            <Textarea
              id={formId + "-staffCheckNote"}
              value={staffCheckNote}
              onChange={(e) => setNote(e.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="確認事項・引き継ぎメモなど"
              className="resize-none"
            />
          </div>

          <div className="flex items-center gap-3">
            <Button type="button" onClick={save} size="sm" disabled={saving}>
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              <span>{saving ? '保存中…' : '確認内容を保存'}</span>
            </Button>
            {message && (
              <p role="status" className="text-xs text-slate-600">
                {message}
              </p>
            )}
          </div>
        </fieldset>
      </CardContent>
    </Card>
  )
}
