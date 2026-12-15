import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Customer, QuestionnaireData, RosterEntry } from '@/types'
import {
  attachDiveLevelToRoster,
  formatCCardSummary,
  formatLastDiveSummary,
  formatTotalDives,
} from '@/lib/diveLevel'
import { sortCustomers } from '@/lib/customer'
import { RateLimitedError } from '@/lib/withRetry'

const mock = vi.hoisted(() => ({
  getRosterForList: vi.fn(),
  getQuestionnairesForList: vi.fn(),
  getCustomersForList: vi.fn(),
  getStaffUserById: vi.fn(),
}))

vi.mock('@/lib/listReads', () => ({
  getRosterForList: mock.getRosterForList,
  getQuestionnairesForList: mock.getQuestionnairesForList,
  getCustomersForList: mock.getCustomersForList,
}))
vi.mock('@/lib/session', () => ({
  SESSION_COOKIE: 'odp_session',
  verifySessionToken: async (token: string) => {
    if (token === 'staff-session') return { email: 'staff@example.com' }
    if (token === 'roster-only-session') {
      return { email: 'roster@example.com', userId: 'U-ROSTER', sessionVersion: 1 }
    }
    return null
  },
}))
vi.mock('@/lib/staffAccounts', () => ({
  getStaffUserById: mock.getStaffUserById,
}))

import { GET } from '@/app/api/roster/route'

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
    expect(formatTotalDives(Number.NaN)).toBe('未回答')
    expect(formatTotalDives(-5)).toBe('未回答')

    expect(formatCCardSummary({})).toBe('Cカード未回答')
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

  it('問診票でCカードなし回答のときは顧客台帳の旧Cカード情報を混入させず、未紐付け行は未回答のまま保つ', () => {
    const questionnaire = {
      id: 'Q-1',
      hasCCard: false,
      cCardType: '',
      cCardOrg: '',
      totalDives: 0,
      lastDivePeriod: '   ',
    } as unknown as QuestionnaireData
    const customer = {
      id: 'C-1',
      hasCCard: true,
      cCardType: 'AOW',
      cCardOrg: 'PADI',
      totalDives: 10,
      lastDivePeriod: '1年以内',
    } as unknown as Customer

    const [noCard] = attachDiveLevelToRoster([baseRoster], [questionnaire], [customer])
    expect(noCard.hasCCard).toBe(false)
    expect(noCard.cCardType).toBe('')
    expect(noCard.cCardOrg).toBe('')
    expect(noCard.totalDives).toBe(0)
    expect(noCard.lastDivePeriod).toBe('1年以内')

    const [unlinked] = attachDiveLevelToRoster([baseRoster], [], [])
    expect(unlinked.hasCCard).toBeUndefined()
  })
})

describe('顧客台帳の経験本数ソート（#176）', () => {
  const customers = [
    { id: 'C-NULL', totalDives: null, visitCount: 5, lastVisit: '2026-08-01' },
    { id: 'C-NAN', totalDives: Number.NaN, visitCount: 1, lastVisit: '2026-08-01' },
    { id: 'C-0', totalDives: 0, visitCount: 1, lastVisit: '2026-08-01' },
    { id: 'C-5', totalDives: 5, visitCount: 1, lastVisit: '2026-08-02' },
    { id: 'C-120', totalDives: 120, visitCount: 2, lastVisit: '2026-08-03' },
  ] as unknown as Customer[]

  it('経験本数が多い順・少ない順で並べ替え、未回答(null/NaN)は常に末尾にする', () => {
    expect(sortCustomers(customers, 'totalDivesDesc').map((c) => c.id)).toEqual([
      'C-120',
      'C-5',
      'C-0',
      'C-NULL',
      'C-NAN',
    ])
    expect(sortCustomers(customers, 'totalDivesAsc').map((c) => c.id)).toEqual([
      'C-0',
      'C-5',
      'C-120',
      'C-NULL',
      'C-NAN',
    ])
  })
})

describe('GET /api/roster — ダイブレベル結合と認可・障害耐性（#176）', () => {
  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', 'test-only-session-secret')
    mock.getRosterForList.mockReset()
    mock.getQuestionnairesForList.mockReset()
    mock.getCustomersForList.mockReset()
    mock.getStaffUserById.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('includeDiveLevel=1 なしでは名簿のみ読み、問診・顧客ストアを読まない', async () => {
    mock.getRosterForList.mockResolvedValue([baseRoster])

    const res = await GET(
      new NextRequest('http://localhost/api/roster', {
        headers: { cookie: 'odp_session=staff-session' },
      }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(mock.getRosterForList).toHaveBeenCalledTimes(1)
    expect(mock.getQuestionnairesForList).not.toHaveBeenCalled()
    expect(mock.getCustomersForList).not.toHaveBeenCalled()
  })

  it('roster.read のみの権限では includeDiveLevel=1 でも問診・顧客ストアを読まない', async () => {
    mock.getStaffUserById.mockResolvedValue({
      id: 'U-ROSTER',
      email: 'roster@example.com',
      displayName: '名簿のみ',
      role: 'staff',
      status: 'active',
      sessionVersion: 1,
      permissions: ['roster.read'],
    })
    mock.getRosterForList.mockResolvedValue([baseRoster])

    const res = await GET(
      new NextRequest('http://localhost/api/roster?includeDiveLevel=1', {
        headers: { cookie: 'odp_session=roster-only-session' },
      }),
    )
    expect(res.status).toBe(200)
    expect(mock.getQuestionnairesForList).not.toHaveBeenCalled()
    expect(mock.getCustomersForList).not.toHaveBeenCalled()
  })

  it('顧客ストアがレート制限で失敗しても名簿本体は 200 で返す', async () => {
    mock.getRosterForList.mockResolvedValue([baseRoster])
    mock.getQuestionnairesForList.mockResolvedValue([])
    mock.getCustomersForList.mockRejectedValue(new RateLimitedError('rate limited'))

    const res = await GET(
      new NextRequest('http://localhost/api/roster?includeDiveLevel=1', {
        headers: { cookie: 'odp_session=staff-session' },
      }),
    )
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toHaveLength(1)
    expect(body[0].id).toBe('ROST-1')
  })
})
