import { describe, expect, it } from 'vitest'
import type { QuestionnaireData, Reservation, RosterEntry } from '@/types'
import {
  buildPendingHealthChecks,
  groupPendingHealthChecksByReservation,
} from '../pendingHealthChecks'
import { buildReservationProgress } from '../reservationProgress'

function makeReservation(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 'R-TODAY',
    diveDate: '2026-12-08',
    timeSlot: 'morning',
    courseName: '体験ダイビング',
    guestName: '山田 太郎',
    guestPhone: '090-1111-2222',
    guestCount: 2,
    channel: 'hp',
    status: 'STS-03',
    ...overrides,
  }
}

function makeQuestionnaire(overrides: Partial<QuestionnaireData> = {}): QuestionnaireData {
  return {
    id: 'Q-1',
    reservationId: 'R-TODAY',
    submittedAt: '2026-12-08T00:00:00.000Z',
    lastName: '山田',
    firstName: '太郎',
    lastNameKana: 'ヤマダ',
    firstNameKana: 'タロウ',
    birthDate: '1990-01-01',
    gender: 'male',
    address: '沖縄県那覇市',
    phone: '090-1111-2222',
    emergencyName: '山田 花子',
    emergencyRelation: '家族',
    emergencyPhone: '090-3333-4444',
    heartDisease: true,
    respiratoryDisease: false,
    earDisease: false,
    epilepsy: false,
    diabetes: false,
    pregnant: false,
    panicDisorder: false,
    medication: true,
    medicationName: '処方薬A',
    latexAllergy: false,
    sleepHours: 7,
    alcoholLastNight: false,
    alcoholToday: false,
    condition: 'good',
    conditionDetails: '詳細メモ',
    flightWithin48h: false,
    hasCCard: false,
    cCardType: '未取得',
    cCardOrg: '',
    lastDiveDate: '初めて',
    totalDives: 0,
    agreeRisk: true,
    agreeMedical: true,
    agreePhoto: true,
    submissionState: 'complete',
    staffCheckStatus: '未確認',
    qrUsed: false,
    ...overrides,
  }
}

describe('当日の健康確認待ち参加者の追跡 (#159)', () => {
  it('2人予約で未確認の1人を名簿追加すると受付は1/2になり、その人は受付済み・健康確認待ちとして一覧に残る', () => {
    const reservation = makeReservation({ guestCount: 2 })
    const q1 = makeQuestionnaire({ id: 'Q-1', lastName: '山田', firstName: '太郎', staffCheckStatus: '未確認', qrUsed: true })
    const q2 = makeQuestionnaire({ id: 'Q-2', lastName: '山田', firstName: '花子', staffCheckStatus: '要対応', qrUsed: false })
    const roster: Pick<RosterEntry, 'id' | 'reservationId' | 'questionnaireId'>[] = [
      { id: 'L-1', reservationId: 'R-TODAY', questionnaireId: 'Q-1' },
    ]

    const progress = buildReservationProgress([reservation], [q1, q2], roster)
    expect(progress.get('R-TODAY')).toEqual({ guestCount: 2, questionnaires: 2, checkedIn: 1 })

    const pending = buildPendingHealthChecks({
      reservations: [reservation],
      questionnaires: [q1, q2],
      roster,
      targetDate: '2026-12-08',
    })
    expect(pending).toHaveLength(2)
    // 受付済みの確認待ちが先頭に来る
    expect(pending[0]).toMatchObject({
      questionnaireId: 'Q-1',
      guestName: '山田 太郎',
      staffCheckStatus: '未確認',
      checkedIn: true,
    })
    expect(pending[1]).toMatchObject({
      questionnaireId: 'Q-2',
      guestName: '山田 花子',
      staffCheckStatus: '要対応',
      checkedIn: false,
    })

    // 確認済みに更新すると一覧から外れ、もう1人の状態と受付数(1/2)は変わらない
    const q1Confirmed: QuestionnaireData = { ...q1, staffCheckStatus: '確認済' }
    const afterConfirm = buildPendingHealthChecks({
      reservations: [reservation],
      questionnaires: [q1Confirmed, q2],
      roster,
      targetDate: '2026-12-08',
    })
    expect(afterConfirm.map((item) => item.questionnaireId)).toEqual(['Q-2'])
    expect(buildReservationProgress([reservation], [q1Confirmed, q2], roster).get('R-TODAY')?.checkedIn).toBe(1)
  })

  it('旧データで staffCheckStatus が空欄・未設定の票を確認待ちに含め、途中保存・枠外・キャンセル予約は除外する', () => {
    const todayRes = makeReservation({ id: 'R-TODAY', diveDate: '2026-12-08' })
    const cancelledRes = makeReservation({ id: 'R-CANCEL', diveDate: '2026-12-08', status: 'STS-04' })
    const tomorrowRes = makeReservation({ id: 'R-TOMORROW', diveDate: '2026-12-09' })

    const qLegacyBlank = makeQuestionnaire({
      id: 'Q-legacy',
      reservationId: 'R-TODAY',
      staffCheckStatus: undefined,
    })
    const qPendingSave = makeQuestionnaire({
      id: 'Q-pending-save',
      reservationId: 'R-TODAY',
      submissionState: 'pending',
    })
    const qReplaced = makeQuestionnaire({
      id: 'Q-replaced',
      reservationId: 'R-TODAY',
      participantStatus: 'replaced',
    })
    const qCancelled = makeQuestionnaire({
      id: 'Q-cancelled-res',
      reservationId: 'R-CANCEL',
    })
    const qTomorrow = makeQuestionnaire({
      id: 'Q-tomorrow',
      reservationId: 'R-TOMORROW',
    })

    const items = buildPendingHealthChecks({
      reservations: [todayRes, cancelledRes, tomorrowRes],
      questionnaires: [qLegacyBlank, qPendingSave, qReplaced, qCancelled, qTomorrow],
      roster: [],
      targetDate: '2026-12-08',
    })
    expect(items.map((item) => item.questionnaireId)).toEqual(['Q-legacy'])
    expect(items[0].staffCheckStatus).toBe('未確認')
  })

  it('返却データに診断内容や服薬名などの健康情報本文を含めない', () => {
    const items = buildPendingHealthChecks({
      reservations: [makeReservation()],
      questionnaires: [makeQuestionnaire()],
      roster: [],
      targetDate: '2026-12-08',
    })
    expect(items).toHaveLength(1)
    const keys = Object.keys(items[0])
    expect(keys).not.toContain('heartDisease')
    expect(keys).not.toContain('medicationName')
    expect(keys).not.toContain('conditionDetails')

    const grouped = groupPendingHealthChecksByReservation(items)
    expect(grouped.get('R-TODAY')).toMatchObject({
      total: 1,
      checkedInPending: 0,
      notCheckedInPending: 1,
    })
  })

  it('roster=null 時は qrUsed で判定し、roster=[] 時は名簿を正とし、返金済(STS-06)・cancelled・空文字も正しく扱う', () => {
    const todayRes = makeReservation({ id: 'R-TODAY', diveDate: '2026-12-08' })
    const refundedRes = makeReservation({ id: 'R-REFUND', diveDate: '2026-12-08', status: 'STS-06' })

    const qEmptyStatus = makeQuestionnaire({
      id: 'Q-empty',
      reservationId: 'R-TODAY',
      staffCheckStatus: '' as unknown as QuestionnaireData['staffCheckStatus'],
      qrUsed: true,
    })
    const qCancelled = makeQuestionnaire({
      id: 'Q-cancelled',
      reservationId: 'R-TODAY',
      participantStatus: 'cancelled',
    })
    const qRefunded = makeQuestionnaire({
      id: 'Q-refunded',
      reservationId: 'R-REFUND',
    })

    // roster が null（権限なし）なら qrUsed: true を受付済みにする
    const withNullRoster = buildPendingHealthChecks({
      reservations: [todayRes, refundedRes],
      questionnaires: [qEmptyStatus, qCancelled, qRefunded],
      roster: null,
      targetDate: '2026-12-08',
    })
    expect(withNullRoster).toHaveLength(1)
    expect(withNullRoster[0]).toMatchObject({
      questionnaireId: 'Q-empty',
      staffCheckStatus: '未確認',
      checkedIn: true,
    })

    // roster が []（名簿取得済み・未登録）なら qrUsed: true でも未受付扱い
    const withEmptyRoster = buildPendingHealthChecks({
      reservations: [todayRes, refundedRes],
      questionnaires: [qEmptyStatus],
      roster: [],
      targetDate: '2026-12-08',
    })
    expect(withEmptyRoster[0].checkedIn).toBe(false)
  })
})
