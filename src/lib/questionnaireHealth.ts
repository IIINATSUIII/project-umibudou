import type { QuestionnaireData } from '@/types'

/**
 * 問診票で「要注意」として表示する申告項目と表示名。
 * hypertension / highBloodPressure は新旧の列名違いで同じ申告のため、表示は1件にまとめる。
 */
export const HEALTH_FLAGS: readonly (readonly [keyof QuestionnaireData, string])[] = [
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

/** 該当する要注意項目の表示名（服薬中は薬の名前つき）。同じ表示名は1回だけ返す。 */
export function getHealthAlerts(questionnaire: QuestionnaireData): string[] {
  const labels: string[] = []
  for (const [key, label] of HEALTH_FLAGS) {
    if (questionnaire[key] !== true) continue
    const text = label === '服薬中' && questionnaire.medicationName
      ? `${label}（${questionnaire.medicationName}）`
      : label
    if (!labels.includes(text)) labels.push(text)
  }
  return labels
}
