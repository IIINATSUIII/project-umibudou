import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { renderToStaticMarkup } from 'react-dom/server'
import type { PermissionKey } from '@/lib/permissions'
import type { QuestionnaireData, Reservation } from '@/types'
import { calculateAgeAtDive, isMinorAtDive } from '@/lib/questionnaireValidation'
import { needsAttention, toQuestionnaireListItems } from '@/lib/questionnaireList'

const mock = vi.hoisted(() => ({
  permissions: new Set<string>(),
  getQuestionnaires: vi.fn(),
  updateQuestionnaire: vi.fn(),
}))

vi.mock('@/lib/authContext', () => ({
  usePermission: (permission: PermissionKey) => mock.permissions.has(permission),
}))
vi.mock('@/lib/dataStore', () => ({
  store: {
    getQuestionnaires: mock.getQuestionnaires,
    updateQuestionnaire: mock.updateQuestionnaire,
  },
  USE_POSTGRES: false,
  USES_SHEETS_STORE: false,
}))
vi.mock('@/lib/session', () => ({
  SESSION_COOKIE: 'odp_session',
  verifySessionToken: async (token: string) =>
    token === 'staff-session' ? { email: 'staff@example.com' } : null,
}))
vi.mock('@/lib/storeLock', () => ({
  StoreBusyError: class StoreBusyError extends Error {},
  withStoreWriteLock: async <T,>(work: () => Promise<T>) => work(),
}))

import StaffQuestionnaireCheck from '@/components/StaffQuestionnaireCheck'
import { PATCH } from '@/app/api/questionnaires/route'

const baseQuestionnaire = (overrides: Partial<QuestionnaireData> = {}): QuestionnaireData => ({
  id: 'Q-MINOR-1',
  reservationId: 'R-1',
  submittedAt: '2026-08-01T10:00:00.000Z',
  lastName: '沖縄',
  firstName: '美海',
  lastNameKana: 'オキナワ',
  firstNameKana: 'ミウミ',
  birthDate: '2010-08-10',
  gender: 'female',
  postalCode: '900-0001',
  address: '沖縄県那覇市',
  phone: '090-0000-0001',
  email: 'minor@example.com',
  emergencyName: '沖縄 親',
  emergencyRelation: '母',
  emergencyPhone: '090-0000-0002',
  heartDisease: false,
  hypertension: false,
  respiratoryDisease: false,
  earDisease: false,
  epilepsy: false,
  diabetes: false,
  pregnant: false,
  panicDisorder: false,
  medication: false,
  medicationName: '',
  latexAllergy: false,
  medicalCertificate: false,
  sleepHours: 7,
  alcoholLastNight: false,
  alcoholToday: false,
  condition: 'good',
  flightWithin48h: false,
  hasCCard: false,
  cCardType: '',
  cCardOrg: '',
  lastDiveDate: '',
  totalDives: null,
  agreeRisk: true,
  agreeMedical: true,
  agreePhoto: true,
  customerId: 'C-1',
  staffCheckStatus: '確認済',
  ...overrides,
})

const baseReservation: Reservation = {
  id: 'R-1',
  diveDate: '2026-08-09',
  timeSlot: 'morning',
  courseName: '体験ダイビング',
  guestName: '沖縄 親',
  guestPhone: '090-0000-0002',
  guestCount: 2,
  channel: 'hp',
  status: 'STS-03',
  questionnaireCompleted: true,
  createdAt: '2026-08-01T00:00:00.000Z',
}

describe('ダイブ日基準の未成年判定（#175）', () => {
  it('ダイブ日が18歳誕生日の前日なら17歳（未成年）、当日なら18歳（成人）と判定する', () => {
    expect(calculateAgeAtDive('2008-08-10', '2026-08-09')).toBe(17)
    expect(isMinorAtDive('2008-08-10', '2026-08-09')).toBe(true)

    expect(calculateAgeAtDive('2008-08-10', '2026-08-10')).toBe(18)
    expect(isMinorAtDive('2008-08-10', '2026-08-10')).toBe(false)
  })

  it('生年月日が空または不正な場合は null / false を返す', () => {
    expect(calculateAgeAtDive('', '2026-08-10')).toBeNull()
    expect(isMinorAtDive('invalid', '2026-08-10')).toBe(false)
    expect(calculateAgeAtDive('2027-01-01', '2026-08-10')).toBeNull()
  })

  it('うるう年生まれや不正暦日のダイブ日を正しく処理する', () => {
    expect(calculateAgeAtDive('2008-02-29', '2026-02-28')).toBe(17)
    expect(isMinorAtDive('2008-02-29', '2026-02-28')).toBe(true)
    expect(calculateAgeAtDive('2008-02-29', '2026-03-01')).toBe(18)
    expect(isMinorAtDive('2008-02-29', '2026-03-01')).toBe(false)

    // 不正暦日の diveDate は日本時間の本日へフォールバックする
    expect(calculateAgeAtDive('2008-02-29', '2026-02-31')).toBe(
      calculateAgeAtDive('2008-02-29'),
    )
  })
})

describe('問診票一覧の未成年・保護者同意フラグ（#175）', () => {
  it('未成年かつ保護者同意が未確認なら needsAttention が true になり、確認済で false になる', () => {
    const unconfirmed = toQuestionnaireListItems([baseQuestionnaire()], [baseReservation])[0]
    expect(unconfirmed.isMinor).toBe(true)
    expect(unconfirmed.ageAtDive).toBe(15)
    expect(needsAttention(unconfirmed)).toBe(true)

    const accompanied = toQuestionnaireListItems(
      [baseQuestionnaire({ guardianConsentStatus: '同伴確認済' })],
      [baseReservation]
    )[0]
    expect(accompanied.isMinor).toBe(true)
    expect(needsAttention(accompanied)).toBe(false)

    const preSigned = toQuestionnaireListItems(
      [baseQuestionnaire({ guardianConsentStatus: '事前同意書受領済' })],
      [baseReservation]
    )[0]
    expect(needsAttention(preSigned)).toBe(false)
  })

  it('提出未完了票（pendingSubmission）は未成年であっても未完了ステータス基準で判定する', () => {
    const [recoveryIssued] = toQuestionnaireListItems(
      [baseQuestionnaire({ submissionState: 'pending', participantStatus: 'replaced', replacementToken: 'tok-1' })],
      [baseReservation],
      { includePending: true },
    )
    expect(recoveryIssued.pendingSubmission).toBe('recoveryIssued')
    expect(needsAttention(recoveryIssued)).toBe(false)

    const [needsRecovery] = toQuestionnaireListItems(
      [baseQuestionnaire({ submissionState: 'pending' })],
      [baseReservation],
      { includePending: true },
    )
    expect(needsRecovery.pendingSubmission).toBe('needsRecovery')
    expect(needsAttention(needsRecovery)).toBe(true)
  })
})

describe('PATCH /api/questionnaires — guardianConsentStatus（#175）', () => {
  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', 'test-only-session-secret')
    mock.getQuestionnaires.mockReset()
    mock.updateQuestionnaire.mockReset()
    mock.getQuestionnaires.mockResolvedValue([baseQuestionnaire()])
    mock.updateQuestionnaire.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('同伴確認済・事前同意書受領済を保存できる', async () => {
    const res = await PATCH(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: 'odp_session=staff-session' },
        body: JSON.stringify({ id: 'Q-MINOR-1', guardianConsentStatus: '事前同意書受領済' }),
      })
    )
    expect(res.status).toBe(200)
    expect(mock.updateQuestionnaire).toHaveBeenCalledWith(
      'Q-MINOR-1',
      expect.objectContaining({ guardianConsentStatus: '事前同意書受領済' })
    )
  })

  it('不正な保護者同意ステータスは 400 で拒否する', async () => {
    const res = await PATCH(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: 'odp_session=staff-session' },
        body: JSON.stringify({ id: 'Q-MINOR-1', guardianConsentStatus: '口頭OK' }),
      })
    )
    expect(res.status).toBe(400)
    expect(mock.updateQuestionnaire).not.toHaveBeenCalled()

    const nullRes = await PATCH(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: 'odp_session=staff-session' },
        body: JSON.stringify({ id: 'Q-MINOR-1', guardianConsentStatus: null }),
      })
    )
    expect(nullRes.status).toBe(400)
    expect(nullRes.headers.get('cache-control')).toBe('no-store')

    const unauth = await PATCH(
      new NextRequest('http://localhost/api/questionnaires', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'Q-MINOR-1', guardianConsentStatus: '同伴確認済' }),
      })
    )
    expect(unauth.status).toBe(401)
    expect(mock.updateQuestionnaire).not.toHaveBeenCalled()
  })
})

describe('StaffQuestionnaireCheck — 保護者同意UI（#175）', () => {
  beforeEach(() => {
    mock.permissions = new Set()
  })

  it('未成年なら編集権限ありで保護者同意セレクトを表示し、閲覧のみでは状態を表示する', () => {
    mock.permissions = new Set(['questionnaires.read', 'questionnaires.write'])
    const editableHtml = renderToStaticMarkup(
      <StaffQuestionnaireCheck
        questionnaire={baseQuestionnaire()}
        diveDate="2026-08-09"
        onSaved={() => undefined}
      />
    )
    expect(editableHtml).toContain('保護者同意の確認（未成年）')
    expect(editableHtml).toContain('同伴確認済')
    expect(editableHtml).toContain('事前同意書受領済')

    mock.permissions = new Set(['questionnaires.read'])
    const readonlyHtml = renderToStaticMarkup(
      <StaffQuestionnaireCheck
        questionnaire={baseQuestionnaire({ guardianConsentStatus: '同伴確認済' })}
        diveDate="2026-08-09"
        onSaved={() => undefined}
      />
    )
    expect(readonlyHtml).toContain('保護者同意の確認')
    expect(readonlyHtml).toContain('同伴確認済')
    expect(readonlyHtml).not.toContain('<select')
  })

  it('成人の場合は保護者同意欄を表示しない', () => {
    mock.permissions = new Set(['questionnaires.read', 'questionnaires.write'])
    const adultHtml = renderToStaticMarkup(
      <StaffQuestionnaireCheck
        questionnaire={baseQuestionnaire({ birthDate: '1995-05-01' })}
        diveDate="2026-08-09"
        onSaved={() => undefined}
      />
    )
    expect(adultHtml).not.toContain('保護者同意の確認')
  })
})
