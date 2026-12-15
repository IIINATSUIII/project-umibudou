import { describe, expect, it } from 'vitest'
import type { QuestionnaireData, QuestionnaireListItem, Reservation } from '@/types'
import { getHealthAlerts } from '../questionnaireHealth'
import {
  DEFAULT_QUESTIONNAIRE_LIST_FILTER,
  filterQuestionnaireList,
  identityStatus,
  needsAttention,
  sortQuestionnaireList,
  toQuestionnaireListItems,
  todayInTokyo,
} from '../questionnaireList'

const TODAY = '2026-12-04'

function questionnaire(overrides: Partial<QuestionnaireData> = {}): QuestionnaireData {
  return {
    id: 'M-0001',
    reservationId: 'R-1',
    submittedAt: '2026-12-01T00:00:00.000Z',
    lastName: '海野',
    firstName: '太郎',
    lastNameKana: 'ウミノ',
    firstNameKana: 'タロウ',
    birthDate: '1990-01-01',
    gender: 'male',
    address: '沖縄県那覇市1-1',
    phone: '090-1234-5678',
    emergencyName: '海野花子',
    emergencyRelation: '妻',
    emergencyPhone: '090-0000-0000',
    heartDisease: false,
    respiratoryDisease: false,
    earDisease: false,
    epilepsy: false,
    diabetes: false,
    pregnant: false,
    panicDisorder: false,
    medication: false,
    medicationName: '',
    latexAllergy: false,
    sleepHours: null,
    alcoholLastNight: false,
    alcoholToday: false,
    condition: 'good',
    flightWithin48h: false,
    hasCCard: true,
    cCardType: 'OW',
    cCardOrg: 'PADI',
    lastDiveDate: '',
    totalDives: 10,
    agreeRisk: true,
    agreeMedical: true,
    agreePhoto: false,
    ...overrides,
  }
}

function item(overrides: Partial<QuestionnaireListItem> = {}): QuestionnaireListItem {
  return {
    id: 'M-0001',
    reservationId: 'R-1',
    submittedAt: '2026-12-01T00:00:00.000Z',
    lastName: '海野',
    firstName: '太郎',
    lastNameKana: 'ウミノ',
    firstNameKana: 'タロウ',
    phone: '090-1234-5678',
    customerId: 'C-0001',
    staffReviewStatus: '確認済',
    staffCheckStatus: '確認済',
    healthAlertCount: 0,
    diveDate: TODAY,
    courseName: '体験ダイビング',
    reservationStatus: 'STS-03',
    cancellationRequestPending: false,
    ...overrides,
  }
}

const reservation = {
  id: 'R-1',
  diveDate: '2026-12-10',
  courseName: 'ファンダイブ',
  status: 'STS-03',
  cancellationRequestStatus: 'pending',
} as Reservation

describe('health alerts', () => {
  it('shows hypertension once even when both the old and new columns are true', () => {
    expect(getHealthAlerts(questionnaire({ hypertension: true, highBloodPressure: true }))).toEqual(['高血圧'])
  })

  it('includes the medication name with the medication alert', () => {
    expect(getHealthAlerts(questionnaire({ medication: true, medicationName: '降圧剤' }))).toEqual(['服薬中（降圧剤）'])
  })
})

describe('questionnaire list items (Issue #126)', () => {
  it('joins the dive date, course and cancellation request from the reservation', () => {
    const [row] = toQuestionnaireListItems([questionnaire()], [reservation])
    expect(row).toMatchObject({
      id: 'M-0001',
      diveDate: '2026-12-10',
      courseName: 'ファンダイブ',
      reservationStatus: 'STS-03',
      cancellationRequestPending: true,
    })
  })

  it('returns only the alert count and never the health answers, address or emergency contact', () => {
    const [row] = toQuestionnaireListItems(
      [questionnaire({ heartDisease: true, medication: true, medicationName: '降圧剤', qrToken: 'secret-token' })],
      [reservation],
    )
    expect(row.healthAlertCount).toBe(2)
    for (const key of ['heartDisease', 'medicationName', 'address', 'emergencyName', 'emergencyPhone', 'birthDate', 'qrToken']) {
      expect(row).not.toHaveProperty(key)
    }
  })

  it('leaves the dive date empty when the reservation is missing', () => {
    expect(toQuestionnaireListItems([questionnaire()], [])[0].diveDate).toBe('')
  })

  it('excludes a submission that is still pending', () => {
    expect(toQuestionnaireListItems([questionnaire({ submissionState: 'pending' })], [reservation])).toEqual([])
  })

  it('includes pending PostgreSQL submissions and highlights only the ones that need a recovery link', () => {
    const [pending, issued, cancelled] = toQuestionnaireListItems([
      questionnaire({ submissionState: 'pending', qrUsed: true }),
      questionnaire({ submissionState: 'pending', participantStatus: 'replaced', replacementToken: 'recovery' }),
      questionnaire({ submissionState: 'pending', participantStatus: 'cancelled' }),
    ], [reservation], { includePending: true })

    expect([pending, issued, cancelled].map(({ pendingSubmission }) => pendingSubmission))
      .toEqual(['needsRecovery', 'recoveryIssued', 'inactive'])
    expect([pending, issued, cancelled].map(needsAttention)).toEqual([true, false, false])
    const filter = { ...DEFAULT_QUESTIONNAIRE_LIST_FILTER, period: 'all' } as const
    expect(filterQuestionnaireList([pending], { ...filter, checkin: 'checkedIn' }, TODAY)).toEqual([])
    expect(filterQuestionnaireList([pending], { ...filter, checkin: 'notCheckedIn' }, TODAY)).toEqual([pending])
  })
})

describe('questionnaire list filters', () => {
  const filter = DEFAULT_QUESTIONNAIRE_LIST_FILTER

  it('shows today and later dives by default so staff can review before arrival', () => {
    const rows = [
      item({ id: 'past', diveDate: '2026-12-03' }),
      item({ id: 'today', diveDate: TODAY }),
      item({ id: 'future', diveDate: '2026-12-20' }),
      item({ id: 'unknown', diveDate: '' }),
    ]
    expect(filterQuestionnaireList(rows, filter, TODAY).map((row) => row.id)).toEqual(['today', 'future'])
    expect(filterQuestionnaireList(rows, { ...filter, period: 'today' }, TODAY).map((row) => row.id)).toEqual(['today'])
    expect(filterQuestionnaireList(rows, { ...filter, period: 'past' }, TODAY).map((row) => row.id)).toEqual(['past'])
    expect(filterQuestionnaireList(rows, { ...filter, period: 'all' }, TODAY)).toHaveLength(4)
  })

  it('searches by name, kana and phone digits', () => {
    const rows = [item({ id: 'a' }), item({ id: 'b', lastName: '山田', lastNameKana: 'ヤマダ', phone: '080-9999-0000' })]
    expect(filterQuestionnaireList(rows, { ...filter, query: '海野' }, TODAY).map((row) => row.id)).toEqual(['a'])
    expect(filterQuestionnaireList(rows, { ...filter, query: 'ヤマダ' }, TODAY).map((row) => row.id)).toEqual(['b'])
    expect(filterQuestionnaireList(rows, { ...filter, query: '99990000' }, TODAY).map((row) => row.id)).toEqual(['b'])
  })

  it('filters by identity review status', () => {
    const rows = [
      item({ id: 'review', staffReviewStatus: '要対応' }),
      item({ id: 'linked', staffReviewStatus: '' }),
      item({ id: 'unlinked', staffReviewStatus: '', customerId: undefined }),
    ]
    expect(rows.map(identityStatus)).toEqual(['needsReview', 'linked', 'unlinked'])
    expect(filterQuestionnaireList(rows, { ...filter, identity: 'needsReview' }, TODAY).map((row) => row.id)).toEqual(['review'])
    expect(filterQuestionnaireList(rows, { ...filter, identity: 'unlinked' }, TODAY).map((row) => row.id)).toEqual(['unlinked'])
  })

  it('treats an unsaved staff check as 未確認 and filters by it', () => {
    const rows = [item({ id: 'unsaved', staffCheckStatus: undefined }), item({ id: 'done' })]
    expect(filterQuestionnaireList(rows, { ...filter, healthCheck: '未確認' }, TODAY).map((row) => row.id)).toEqual(['unsaved'])
  })

  it('filters by check-in state and health alerts', () => {
    const rows = [item({ id: 'in', qrUsed: true }), item({ id: 'alert', healthAlertCount: 1 })]
    expect(filterQuestionnaireList(rows, { ...filter, checkin: 'checkedIn' }, TODAY).map((row) => row.id)).toEqual(['in'])
    expect(filterQuestionnaireList(rows, { ...filter, checkin: 'notCheckedIn' }, TODAY).map((row) => row.id)).toEqual(['alert'])
    expect(filterQuestionnaireList(rows, { ...filter, alertsOnly: true }, TODAY).map((row) => row.id)).toEqual(['alert'])
  })

  it('marks questionnaires that need staff action', () => {
    expect(needsAttention(item({ staffReviewStatus: '要対応' }))).toBe(true)
    expect(needsAttention(item({ staffCheckStatus: '要対応' }))).toBe(true)
    expect(needsAttention(item({ healthAlertCount: 2, staffCheckStatus: undefined }))).toBe(true)
    // 要注意があってもスタッフが確認済みなら対応不要
    expect(needsAttention(item({ healthAlertCount: 2 }))).toBe(false)
    expect(needsAttention(item())).toBe(false)
    const rows = [item({ id: 'ok' }), item({ id: 'todo', staffCheckStatus: '要対応' })]
    expect(filterQuestionnaireList(rows, { ...filter, attentionOnly: true }, TODAY).map((row) => row.id)).toEqual(['todo'])
  })
})

describe('questionnaire list order', () => {
  it('lists upcoming dives nearest first, with ones needing action on top within a day', () => {
    const rows = [
      item({ id: 'later', diveDate: '2026-12-06' }),
      item({ id: 'ok', diveDate: TODAY, submittedAt: '2026-12-03T00:00:00.000Z' }),
      item({ id: 'todo', diveDate: TODAY, staffReviewStatus: '要対応', submittedAt: '2026-12-01T00:00:00.000Z' }),
    ]
    expect(sortQuestionnaireList(rows, 'upcoming').map((row) => row.id)).toEqual(['todo', 'ok', 'later'])
  })

  it('lists past dives newest first and unknown dates last', () => {
    const rows = [
      item({ id: 'old', diveDate: '2026-11-01' }),
      item({ id: 'unknown', diveDate: '' }),
      item({ id: 'recent', diveDate: '2026-12-01' }),
    ]
    expect(sortQuestionnaireList(rows, 'all').map((row) => row.id)).toEqual(['recent', 'old', 'unknown'])
  })
})

it('uses the Okinawa calendar day for "today"', () => {
  expect(todayInTokyo(new Date('2026-12-03T15:30:00.000Z'))).toBe('2026-12-04')
})
