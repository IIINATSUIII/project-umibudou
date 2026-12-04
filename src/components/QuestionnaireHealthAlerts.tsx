import type { QuestionnaireData } from '@/types'
import { getHealthAlerts } from '@/lib/questionnaireHealth'

/** 問診票の要注意項目アラート。該当がなければ何も表示しない。 */
export default function QuestionnaireHealthAlerts({ questionnaire }: { questionnaire: QuestionnaireData }) {
  const alerts = getHealthAlerts(questionnaire)
  if (alerts.length === 0) return null
  return (
    <div className="bg-red-50 border-2 border-red-300 rounded-xl p-4">
      <p className="font-bold text-red-700 mb-2">⚠️ 要注意項目</p>
      <ul className="text-sm text-red-700 space-y-1">
        {alerts.map((label) => (
          <li key={label}>・{label}</li>
        ))}
      </ul>
    </div>
  )
}
