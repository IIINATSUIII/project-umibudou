'use client'

import { useState } from 'react'
import { ClipboardCheck, Loader2, Save } from 'lucide-react'
import { toast } from 'sonner'
import type { QuestionnaireData } from '@/types'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Select, Textarea } from '@/components/ui/input'

export default function StaffQuestionnaireCheck({
  questionnaire,
  onSaved,
}: {
  questionnaire: QuestionnaireData
  onSaved: (q: QuestionnaireData) => void
}) {
  const [doctorClearance, setClearance] = useState<
    NonNullable<QuestionnaireData['doctorClearance']>
  >(questionnaire.doctorClearance || '')
  const [staffCheckStatus, setStatus] = useState(questionnaire.staffCheckStatus || '未確認')
  const [staffCheckNote, setNote] = useState(questionnaire.staffCheckNote || '')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')

  async function save() {
    if (saving) return
    setSaving(true)
    setMessage('')
    try {
      const delta = { doctorClearance, staffCheckStatus, staffCheckNote }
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
              <label className="mb-1 block text-xs font-medium text-slate-600">
                医師許可書の持参確認
              </label>
              <Select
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
              <label className="mb-1 block text-xs font-medium text-slate-600">確認状態</label>
              <Select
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

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">スタッフメモ</label>
            <Textarea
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
