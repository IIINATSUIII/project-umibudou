/**
 * PostgreSQL 経路（DATA_STORE=postgres）の公開問診下書きストア単体テスト（Issue #163）。
 * 平文の再開コードが SQL パラメータに渡らないこと・期限削除・件数上限・復元・削除を検証する。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dbMock = vi.hoisted(() => ({
  query: vi.fn(),
  clientQuery: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  query: dbMock.query,
  withTransaction: async <T,>(work: (client: { query: typeof dbMock.clientQuery }) => Promise<T>) =>
    work({ query: dbMock.clientQuery }),
}))

import {
  DraftLimitExceededError,
  deleteQuestionnaireDraft,
  hashDraftResumeCode,
  normalizeDraftResumeCode,
  restoreQuestionnaireDraft,
  saveQuestionnaireDraft,
} from '@/lib/questionnaireDraftStore'

describe('PostgreSQL 経路の公開問診下書きストア（Issue #163）', () => {
  beforeEach(() => {
    vi.stubEnv('DATA_STORE', 'postgres')
    dbMock.query.mockReset()
    dbMock.clientQuery.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('新規保存で期限切れを削除し、平文コードではなく SHA-256 ハッシュのみを INSERT する', async () => {
    dbMock.clientQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // DELETE expired
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 }) // COUNT active
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }) // INSERT

    const saved = await saveQuestionnaireDraft({
      reservationId: 'R-PG-1',
      step: 'basic',
      formData: { lastName: '合成', firstName: '花子' },
      expiresAt: '2026-10-08T15:00:00.000Z',
      nowMs: Date.parse('2026-10-07T00:00:00.000Z'),
    })

    expect(saved.rotated).toBe(false)
    expect(dbMock.clientQuery).toHaveBeenCalledTimes(3)
    const insertCall = dbMock.clientQuery.mock.calls[2]
    expect(insertCall[0]).toContain('INSERT INTO questionnaire_drafts')
    const insertParams = insertCall[1] as unknown[]
    const expectedHash = hashDraftResumeCode(normalizeDraftResumeCode(saved.resumeCode)!)
    expect(insertParams[2]).toBe(expectedHash)
    expect(JSON.stringify(insertParams)).not.toContain(saved.resumeCode)
    expect(JSON.stringify(insertParams)).not.toContain(saved.resumeCode.replace(/-/g, ''))
  })

  it('予約ごとの有効下書き件数が上限に達している場合は DraftLimitExceededError を投げる', async () => {
    dbMock.clientQuery
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // DELETE expired
      .mockResolvedValueOnce({ rows: [{ count: '10' }], rowCount: 1 }) // COUNT active

    await expect(
      saveQuestionnaireDraft({
        reservationId: 'R-PG-1',
        step: 'basic',
        formData: { lastName: '合成' },
        expiresAt: '2026-10-08T15:00:00.000Z',
        maxDraftsPerReservation: 10,
      }),
    ).rejects.toBeInstanceOf(DraftLimitExceededError)
  })

  it('復元は予約ID・再開コードハッシュ・有効期限を照合して正規化済みコードと入力を返す', async () => {
    const code = '0123-4567-89AB-CDEF-GHJK-MNPQ'
    const expectedHash = hashDraftResumeCode(normalizeDraftResumeCode(code)!)
    dbMock.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // DELETE expired
      .mockResolvedValueOnce({
        rows: [
          {
            step: 'health',
            formData: { lastName: '合成', heartDisease: false },
            updatedAt: new Date('2026-10-07T01:00:00.000Z'),
            expiresAt: new Date('2026-10-08T01:00:00.000Z'),
          },
        ],
        rowCount: 1,
      })

    const restored = await restoreQuestionnaireDraft('R-PG-1', code.toLowerCase().replace(/-/g, ''))

    expect(restored).toEqual({
      resumeCode: code,
      step: 'health',
      formData: { lastName: '合成', heartDisease: false },
      updatedAt: '2026-10-07T01:00:00.000Z',
      expiresAt: '2026-10-08T01:00:00.000Z',
    })
    expect(dbMock.query.mock.calls[1][1]).toEqual([
      'R-PG-1',
      expectedHash,
      expect.any(String),
    ])
  })

  it('破棄は予約ID・再開コードハッシュで削除し、対象行が消えたときだけ true を返す', async () => {
    const code = '0123-4567-89AB-CDEF-GHJK-MNPQ'
    const expectedHash = hashDraftResumeCode(normalizeDraftResumeCode(code)!)
    dbMock.query.mockResolvedValueOnce({
      rows: [{ reservationId: 'R-PG-1', resumeCodeHash: expectedHash }],
      rowCount: 1,
    })

    expect(await deleteQuestionnaireDraft('R-PG-1', code)).toBe(true)
    expect(dbMock.query.mock.calls[0][1]).toEqual(['R-PG-1', expectedHash, expect.any(String)])
  })
})
