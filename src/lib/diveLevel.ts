import type { Customer, QuestionnaireData, RosterEntry } from '@/types'

export type DiveLevelInfo = {
  hasCCard?: boolean
  cCardType?: string
  cCardOrg?: string
  totalDives?: number | null
  lastDivePeriod?: string
  lastDiveDate?: string
}

export function formatTotalDives(totalDives?: number | null): string {
  if (totalDives === null || totalDives === undefined || !Number.isFinite(totalDives)) {
    return '未回答'
  }
  return `${totalDives}本`
}

export function formatCCardSummary(info: DiveLevelInfo): string {
  if (!info.hasCCard) return 'Cカードなし'
  const card = info.cCardType?.trim() || 'Cカードあり'
  const org = info.cCardOrg?.trim()
  return org ? `${card}（${org}）` : card
}

export function formatLastDiveSummary(info: DiveLevelInfo): string {
  return info.lastDivePeriod?.trim() || info.lastDiveDate?.trim() || '未回答'
}

/**
 * 名簿一覧にダイブレベル情報（Cカード・経験本数・最終ダイブ時期）のみを結合する（Issue #176）。
 * 問診票の健康情報や顧客台帳の連絡先・メモは一切含めない。
 */
export function attachDiveLevelToRoster(
  roster: RosterEntry[],
  questionnaires: QuestionnaireData[],
  customers: Customer[]
): RosterEntry[] {
  const qById = new Map(questionnaires.map((q) => [q.id, q]))
  const cById = new Map(customers.map((c) => [c.id, c]))

  return roster.map((entry) => {
    const q = entry.questionnaireId ? qById.get(entry.questionnaireId) : undefined
    const c = entry.customerId ? cById.get(entry.customerId) : undefined
    if (!q && !c) return entry

    return {
      ...entry,
      hasCCard: q ? q.hasCCard : c?.hasCCard,
      cCardType: q?.cCardType || c?.cCardType || '',
      cCardOrg: q?.cCardOrg || c?.cCardOrg || '',
      totalDives: q?.totalDives ?? c?.totalDives ?? null,
      lastDivePeriod: q?.lastDivePeriod || q?.lastDiveDate || c?.lastDivePeriod || c?.lastDiveDate || '',
    }
  })
}
