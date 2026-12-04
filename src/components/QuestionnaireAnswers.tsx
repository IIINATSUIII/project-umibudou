import type { QuestionnaireData } from '@/types'

/** 問診票の回答内容（基本情報・当日の体調・経験・連絡先・同意）を表示する */
export default function QuestionnaireAnswers({
  questionnaire: q,
  courseName,
}: {
  questionnaire: QuestionnaireData
  courseName?: string
}) {
  return (
    <>
      <div className="bg-white rounded-xl border overflow-hidden">
        <div className="bg-ocean-600 text-white px-4 py-3">
          <p className="font-bold text-lg">
            {q.lastName} {q.firstName}
          </p>
          <p className="text-sm opacity-80">
            {q.lastNameKana} {q.firstNameKana}
          </p>
        </div>
        <div className="p-4 grid grid-cols-2 gap-3">
          <Item label="生年月日" value={q.birthDate} />
          <Item label="電話番号" value={q.phone} />
          <Item
            label="体調"
            value={q.condition === 'good' ? '😊 良い' : q.condition === 'normal' ? '😐 普通' : '😔 悪い'}
          />
          <Item
            label="睡眠時間"
            value={q.sleepCategory || (q.sleepHours == null ? '未回答' : `${q.sleepHours}時間`)}
          />
          <Item label="Cカード" value={q.hasCCard ? `${q.cCardType}（${q.cCardOrg}）` : 'なし'} />
          <Item label="総本数" value={q.totalDives == null ? '未回答' : `${q.totalDives}本`} />
          <Item label="フライト予定" value={q.flightWithin48h ? 'あり' : 'なし'} />
          <Item label="前回のダイブ" value={q.lastDivePeriod || q.lastDiveDate || '未回答'} />
          <Item label="体調の詳細" value={q.conditionDetails || '－'} />
          <Item
            label="医師許可書（自己申告）"
            value={q.medicalCertificate === undefined ? '未回答' : q.medicalCertificate ? 'あり' : 'なし'}
          />
          <Item label="許可書（スタッフ確認）" value={q.doctorClearance || '未確認'} />
          <Item label="予約コース" value={courseName || '-'} />
        </div>
      </div>
      <div className="bg-white rounded-xl border p-4 text-sm space-y-1">
        <p>住所：{q.address}</p>
        <p>
          緊急連絡先：{q.emergencyName}（{q.emergencyRelation}）{' '}
          {q.emergencyPhone}
        </p>
        <p>
          同意：リスク {q.agreeRisk ? '✅' : '❌'} ／医療処置{' '}
          {q.agreeMedical ? '✅' : '❌'} ／写真{' '}
          {q.agreePhoto ? '✅' : '⬜'}
        </p>
      </div>
    </>
  )
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-sm font-medium text-gray-800">{value}</p>
    </div>
  )
}
