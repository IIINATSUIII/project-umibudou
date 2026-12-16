import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuestionnaireData, Reservation } from '@/types'

const mock = vi.hoisted(() => ({ store: {} as Record<string, unknown> }))
vi.mock('@/lib/dataStore', () => ({ store: mock.store }))

import {
  loadQuestionnaireAccessScope,
  loadQuestionnairesForReservation,
  loadReservationById,
  questionnaireAccessScopeFromLists,
} from '@/lib/publicAccessScope'

const reservation = (id: string, token: string) => ({ id, questionnaireToken: token }) as Reservation
const questionnaire = (id: string, reservationId: string, extra: Partial<QuestionnaireData> = {}) =>
  ({ id, reservationId, ...extra }) as QuestionnaireData

const reservations = [reservation('R-1', 'shared-token-1'), reservation('R-2', 'shared-token-2')]
const questionnaires = [
  questionnaire('Q-1', 'R-1'),
  questionnaire('Q-2', 'R-2', { participantStatus: 'replaced', replacementToken: 'replacement-token-2' }),
  questionnaire('Q-3', 'R-2'),
]

afterEach(() => {
  for (const key of Object.keys(mock.store)) delete mock.store[key]
})

describe('公開APIの読み込み範囲', () => {
  it('共有トークンなら、その予約と予約の問診だけを返す', () => {
    const scope = questionnaireAccessScopeFromLists(reservations, questionnaires, 'shared-token-1')
    expect(scope.reservations.map((r) => r.id)).toEqual(['R-1'])
    expect(scope.questionnaires.map((q) => q.id)).toEqual(['Q-1'])
  })

  it('交代用トークンなら、交代元の予約の範囲を返す', () => {
    const scope = questionnaireAccessScopeFromLists(reservations, questionnaires, 'replacement-token-2')
    expect(scope.reservations.map((r) => r.id)).toEqual(['R-2'])
    expect(scope.questionnaires.map((q) => q.id)).toEqual(['Q-2', 'Q-3'])
  })

  it('一致しない・空・長すぎるトークンは何も返さない', () => {
    for (const token of ['unknown', '', 'x'.repeat(201)]) {
      expect(questionnaireAccessScopeFromLists(reservations, questionnaires, token)).toEqual({ reservations: [], questionnaires: [] })
    }
  })

  it('PostgreSQL のように絞り込み読み込みがあるストアでは、全件を読まない', async () => {
    const getReservations = vi.fn()
    const getQuestionnaires = vi.fn()
    Object.assign(mock.store, {
      getReservations,
      getQuestionnaires,
      getQuestionnaireAccessScope: vi.fn().mockResolvedValue({ reservations: [reservations[0]], questionnaires: [questionnaires[0]] }),
      getReservationById: vi.fn().mockResolvedValue(reservations[1]),
      getQuestionnairesByReservationId: vi.fn().mockResolvedValue([questionnaires[2]]),
    })
    expect((await loadQuestionnaireAccessScope('shared-token-1')).reservations).toEqual([reservations[0]])
    expect(await loadReservationById('R-2')).toBe(reservations[1])
    expect(await loadQuestionnairesForReservation('R-2')).toEqual([questionnaires[2]])
    expect(getReservations).not.toHaveBeenCalled()
    expect(getQuestionnaires).not.toHaveBeenCalled()
  })

  it('絞り込み読み込みのないストア（JSON / Sheets）では、全件から同じ範囲を返す', async () => {
    Object.assign(mock.store, {
      getReservations: vi.fn().mockResolvedValue(reservations),
      getQuestionnaires: vi.fn().mockResolvedValue(questionnaires),
    })
    expect((await loadQuestionnaireAccessScope('replacement-token-2')).questionnaires.map((q) => q.id)).toEqual(['Q-2', 'Q-3'])
    expect((await loadReservationById('R-1'))?.id).toBe('R-1')
    expect((await loadQuestionnairesForReservation('R-2')).map((q) => q.id)).toEqual(['Q-2', 'Q-3'])
  })
})
