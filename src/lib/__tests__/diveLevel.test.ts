import { describe, expect, it } from 'vitest'
import type { Customer, QuestionnaireData, RosterEntry } from '@/types'
import {
  attachDiveLevelToRoster,
  formatCCardSummary,
  formatLastDiveSummary,
  formatTotalDives,
} from '@/lib/diveLevel'
import { sortCustomers } from '@/lib/customer'

const baseRoster: RosterEntry = {
  id: 'ROST-1',
  diveDate: '2026-08-10',
  reservationId: 'R-1',
  questionnaireId: 'Q-1',
  customerId: 'C-1',
  name: '山田 太郎',
  nameKana: 'ヤマダ タロウ',
  birthDate: '1990-01-01',
  age: 36,
  gender: 'male',
  address: '沖縄県那覇市',
  phone: '090-1111-2222',
  emergencyContact: '山田 花子',
  emergencyPhone: '090-3333-4444',
  course: 'ファンダイビング',
  staffName: '担当A',
  checkedInAt: '2026-08-10T08:30:00.000Z',
  checkInMethod: 'QR読取',
}

describe('ダイブレベル表示整形（#176）', () => {
  it('経験本数・Cカード・最終ダイブ時期を適切に整形する', () => {
    expect(formatTotalDives(0)).toBe('0本')
    expect(formatTotalDives(45)).toBe('45本')
    expect(formatTotalDives(null)).toBe('未回答')
    expect(formatTotalDives(undefined)).toBe('未回答')

    expect(formatCCardSummary({ hasCCard: false })).toBe('Cカードなし')
    expect(formatCCardSummary({ hasCCard: true, cCardType: 'AOW', cCardOrg: 'PADI' })).toBe('AOW（PADI）')
    expect(formatCCardSummary({ hasCCard: true, cCardType: 'OW' })).toBe('OW')

    expect(formatLastDiveSummary({ lastDivePeriod: '半年以内' })).toBe('半年以内')
    expect(formatLastDiveSummary({ lastDiveDate: '2026-01-01' })).toBe('2026-01-01')
    expect(formatLastDiveSummary({})).toBe('未回答')
  })
})

describe('attachDiveLevelToRoster（#176）', () => {
  it('問診票・顧客台帳からダイブレベル項目のみを結合し、健康情報やメモを含めない', () => {
    const questionnaire = {
      id: 'Q-1',
      hasCCard: true,
      cCardType: 'AOW',
      cCardOrg: 'PADI',
      totalDives: 32,
      lastDivePeriod: '1ヶ月以内',
      heartDisease: true,
      medicationName: '極秘薬',
    } as unknown as QuestionnaireData

    const customer = {
      id: 'C-1',
      hasCCard: true,
      cCardType: 'OW',
      totalDives: 10,
      healthNotes: '秘密の健康メモ',
      guideNotes: '秘密のガイドメモ',
    } as unknown as Customer

    const [enriched] = attachDiveLevelToRoster([baseRoster], [questionnaire], [customer])
    expect(enriched.hasCCard).toBe(true)
    expect(enriched.cCardType).toBe('AOW')
    expect(enriched.cCardOrg).toBe('PADI')
    expect(enriched.totalDives).toBe(32)
    expect(enriched.lastDivePeriod).toBe('1ヶ月以内')
    expect('heartDisease' in enriched).toBe(false)
    expect('medicationName' in enriched).toBe(false)
    expect('healthNotes' in enriched).toBe(false)
    expect('guideNotes' in enriched).toBe(false)
  })

  it('問診票が見つからない場合は顧客台帳のダイブレベルにフォールバックする', () => {
    const customer = {
      id: 'C-1',
      hasCCard: true,
      cCardType: 'OW',
      cCardOrg: 'NAUI',
      totalDives: 8,
      lastDivePeriod: '1年以内',
    } as unknown as Customer

    const [enriched] = attachDiveLevelToRoster([baseRoster], [], [customer])
    expect(enriched.cCardType).toBe('OW')
    expect(enriched.cCardOrg).toBe('NAUI')
    expect(enriched.totalDives).toBe(8)
    expect(enriched.lastDivePeriod).toBe('1年以内')
  })
})

describe('顧客台帳の経験本数ソート（#176）', () => {
  const customers = [
    { id: 'C-NULL', totalDives: null, visitCount: 5, lastVisit: '2026-08-01' },
    { id: 'C-5', totalDives: 5, visitCount: 1, lastVisit: '2026-08-02' },
    { id: 'C-120', totalDives: 120, visitCount: 2, lastVisit: '2026-08-03' },
  ] as unknown as Customer[]

  it('経験本数が多い順・少ない順で並べ替え、未回答(null)は常に末尾にする', () => {
    expect(sortCustomers(customers, 'totalDivesDesc').map((c) => c.id)).toEqual([
      'C-120',
      'C-5',
      'C-NULL',
    ])
    expect(sortCustomers(customers, 'totalDivesAsc').map((c) => c.id)).toEqual([
      'C-5',
      'C-120',
      'C-NULL',
    ])
  })
})
