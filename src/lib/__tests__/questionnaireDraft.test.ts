/**
 * 公開問診票のサーバー側一時保存・再開コード復元（Issue #163）の受け入れ条件テスト。
 * 合成データのみを用い、保存・復元・他予約隔離・誤コード・期限切れ・破棄・送信後無効化・提出数非影響を確認する。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, promises as fs, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import type { QuestionnaireData, Reservation } from '@/types'

const memory = vi.hoisted(() => ({
  reservations: [] as Reservation[],
  qs: [] as QuestionnaireData[],
  getReservations: vi.fn(),
  getQuestionnaires: vi.fn(),
  submitPublicQuestionnaire: vi.fn(),
  lockShouldFail: false,
}))

vi.mock('@/lib/dataStore', () => ({
  store: {
    getReservations: memory.getReservations,
    getQuestionnaires: memory.getQuestionnaires,
    submitPublicQuestionnaire: memory.submitPublicQuestionnaire,
  },
  USE_POSTGRES: true,
  DataStoreError: class DataStoreError extends Error {
    constructor(public readonly code: string) {
      super(code)
    }
  },
}))

const StoreBusyErrorClass = vi.hoisted(() => class StoreBusyError extends Error {})

vi.mock('@/lib/storeLock', () => ({
  withStoreWriteLock: async <T,>(work: () => Promise<T>) => {
    if (memory.lockShouldFail) throw new StoreBusyErrorClass('保存処理中です')
    return work()
  },
  StoreBusyError: StoreBusyErrorClass,
}))

import { POST as draftPost } from '@/app/api/public/questionnaires/draft/route'
import { cleanupExpiredQuestionnaireDrafts } from '@/lib/questionnaireDraftStore'
import { GET as statusGet, POST as submitPost } from '@/app/api/public/questionnaires/route'

const TOKEN_A = 'reservation-a-input-token-with-128-bits'
const TOKEN_B = 'reservation-b-input-token-with-128-bits'
const SUBMISSION_ID = '00000000-0000-4000-8000-000000000163'

const SYNTHETIC_PARTIAL_FORM = {
  lastName: '合成',
  firstName: '太郎',
  lastNameKana: 'ゴウセイ',
  firstNameKana: 'タロウ',
  birthDate: '1995-05-05',
  heartDisease: false,
  hypertension: false,
}

const SYNTHETIC_COMPLETE_FORM = {
  submissionId: SUBMISSION_ID,
  lastName: '合成',
  firstName: '太郎',
  lastNameKana: 'ゴウセイ',
  firstNameKana: 'タロウ',
  birthDate: '1995-05-05',
  gender: 'unanswered',
  postalCode: '900-0001',
  address: '沖縄県那覇市テスト1-2-3',
  phone: '090-0000-0001',
  email: 'synthetic@example.com',
  emergencyName: '合成 花子',
  emergencyRelation: '家族',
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
  medicalCertificate: false,
  latexAllergy: false,
  sleepCategory: '6時間以上',
  alcoholLastNight: false,
  alcoholToday: false,
  condition: 'good',
  conditionDetails: '',
  flightWithin48h: false,
  hasCCard: false,
  cCardType: '未取得',
  cCardOrg: '',
  lastDivePeriod: '初めて',
  totalDives: null,
  agreeRisk: true,
  agreeMedical: true,
  agreePhoto: false,
}

function callDraft(body: unknown) {
  return draftPost(
    new NextRequest('http://localhost/api/public/questionnaires/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
}

describe('公開問診の一時保存・再開コード復元（Issue #163）', () => {
  let tempDir = ''

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-05T00:00:00.000Z'))
    tempDir = mkdtempSync(path.join(tmpdir(), 'umibudou-draft-test-'))
    vi.stubEnv('LOCAL_DATA_DIR', tempDir)
    vi.stubEnv('DATA_STORE', 'json')

    memory.reservations = [
      {
        id: 'R-A',
        diveDate: '2026-10-08',
        guestCount: 2,
        status: 'STS-03',
        questionnaireToken: TOKEN_A,
        questionnaireTokenExpiresAt: '2026-10-08T15:00:00.000Z',
      } as Reservation,
      {
        id: 'R-B',
        diveDate: '2026-10-08',
        guestCount: 2,
        status: 'STS-03',
        questionnaireToken: TOKEN_B,
        questionnaireTokenExpiresAt: '2026-10-08T15:00:00.000Z',
      } as Reservation,
    ]
    memory.qs = []
    memory.lockShouldFail = false
    memory.getReservations.mockReset().mockImplementation(async () => memory.reservations)
    memory.getQuestionnaires.mockReset().mockImplementation(async () => memory.qs)
    memory.submitPublicQuestionnaire.mockReset().mockImplementation(async () => {
      const saved = {
        id: 'M-163',
        reservationId: 'R-A',
        submissionId: SUBMISSION_ID,
        submissionState: 'complete',
        lastName: '合成',
        firstName: '太郎',
        lastNameKana: 'ゴウセイ',
        firstNameKana: 'タロウ',
        qrToken: 'reception-qr-163',
        qrExpiresAt: '2026-10-08T15:00:00.000Z',
        qrUsed: false,
      } as QuestionnaireData
      memory.qs.push(saved)
      return { status: 'saved', questionnaire: saved, requiresStaffReview: false }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    if (tempDir) rmSync(tempDir, { recursive: true, force: true })
  })

  it('一時保存後に本人の再開コードで回答と入力位置を復元でき、保存応答に回答を含めない', async () => {
    const saveRes = await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'health',
      form: SYNTHETIC_PARTIAL_FORM,
    })

    expect(saveRes.status).toBe(200)
    expect(saveRes.headers.get('cache-control')).toBe('no-store')
    const saveBody = await saveRes.json()
    expect(saveBody.ok).toBe(true)
    expect(saveBody.resumeCode).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(?:-[0-9A-HJKMNP-TV-Z]{4}){5}$/)
    expect(saveBody.form).toBeUndefined()
    expect(JSON.stringify(saveBody)).not.toContain('合成')

    // ディスクには平文の再開コードを書かず、ハッシュのみ保存する
    const rawDisk = readFileSync(path.join(tempDir, 'questionnaire-drafts.json'), 'utf8')
    expect(rawDisk).not.toContain(saveBody.resumeCode)
    expect(rawDisk).not.toContain(saveBody.resumeCode.replace(/-/g, ''))

    // 再読み込み相当: ハイフンなし・小文字入力でも本人分を復元できる
    const restoreRes = await callDraft({
      action: 'restore',
      accessToken: TOKEN_A,
      resumeCode: saveBody.resumeCode.replace(/-/g, '').toLowerCase(),
    })

    expect(restoreRes.status).toBe(200)
    expect(restoreRes.headers.get('cache-control')).toBe('no-store')
    const restoreBody = await restoreRes.json()
    expect(restoreBody).toMatchObject({
      ok: true,
      step: 'health',
      form: SYNTHETIC_PARTIAL_FORM,
    })
  })

  it('共有URLだけ・誤ったコード・他予約では復元できない', async () => {
    const saved = await (await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'basic',
      form: SYNTHETIC_PARTIAL_FORM,
    })).json()

    // 共有URLだけ（再開コードなし）
    const noCodeRes = await callDraft({ action: 'restore', accessToken: TOKEN_A })
    expect(noCodeRes.status).toBe(400)

    // 誤ったコード
    const wrongCode = saved.resumeCode.slice(0, -1) + (saved.resumeCode.endsWith('0') ? '1' : '0')
    const wrongCodeRes = await callDraft({
      action: 'restore',
      accessToken: TOKEN_A,
      resumeCode: wrongCode,
    })
    expect(wrongCodeRes.status).toBe(404)

    // 他予約のトークン + 予約Aの正当な再開コード
    const otherRes = await callDraft({
      action: 'restore',
      accessToken: TOKEN_B,
      resumeCode: saved.resumeCode,
    })
    expect(otherRes.status).toBe(404)
  })

  it('期限切れ・明示破棄・本送信完了後は復元できない', async () => {
    // 1. 期限切れ（24時間経過）
    const expiring = await (await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'today',
      form: SYNTHETIC_PARTIAL_FORM,
    })).json()
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1000)
    expect(
      (await callDraft({ action: 'restore', accessToken: TOKEN_A, resumeCode: expiring.resumeCode })).status,
    ).toBe(404)

    // 2. 明示破棄
    const toDiscard = await (await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'basic',
      form: SYNTHETIC_PARTIAL_FORM,
    })).json()
    const discardRes = await callDraft({
      action: 'discard',
      accessToken: TOKEN_A,
      resumeCode: toDiscard.resumeCode,
    })
    expect(discardRes.status).toBe(200)
    expect(await discardRes.json()).toEqual({ ok: true, discarded: true })
    expect(
      (await callDraft({ action: 'restore', accessToken: TOKEN_A, resumeCode: toDiscard.resumeCode })).status,
    ).toBe(404)

    // 3. バリデーション失敗の送信では下書きが消えず、本送信完了で無効化される
    const toSubmit = await (await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'agree',
      form: SYNTHETIC_PARTIAL_FORM,
    })).json()

    const invalidSubmit = await submitPost(
      new NextRequest('http://localhost/api/public/questionnaires', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...SYNTHETIC_COMPLETE_FORM,
          accessToken: TOKEN_A,
          firstName: '',
          draftResumeCode: toSubmit.resumeCode,
        }),
      }),
    )
    expect(invalidSubmit.status).toBe(400)
    expect(
      (await callDraft({ action: 'restore', accessToken: TOKEN_A, resumeCode: toSubmit.resumeCode })).status,
    ).toBe(200)

    const validSubmit = await submitPost(
      new NextRequest('http://localhost/api/public/questionnaires', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...SYNTHETIC_COMPLETE_FORM,
          accessToken: TOKEN_A,
          draftResumeCode: toSubmit.resumeCode,
        }),
      }),
    )
    expect(validSubmit.status).toBe(200)
    // PostgreSQL 経路では同一トランザクションで削除できるよう submitPublicQuestionnaire へ draftResumeCode が渡される
    expect(memory.submitPublicQuestionnaire).toHaveBeenCalledWith(
      expect.objectContaining({
        reservationId: 'R-A',
        draftResumeCode: toSubmit.resumeCode,
      }),
    )
  })

  it('定期処理は期限に達した JSON 下書きだけを保存ファイルから消す', async () => {
    const save = (accessToken: string) => callDraft({
      action: 'save', accessToken, step: 'basic', form: SYNTHETIC_PARTIAL_FORM,
    })
    expect((await save(TOKEN_A)).ok).toBe(true)
    vi.setSystemTime(new Date('2026-10-05T12:00:00.000Z'))
    expect((await save(TOKEN_B)).ok).toBe(true)

    expect(await cleanupExpiredQuestionnaireDrafts(Date.parse('2026-10-06T00:00:00.000Z'))).toBe(1)
    const remaining = JSON.parse(readFileSync(path.join(tempDir, 'questionnaire-drafts.json'), 'utf8'))
    expect(remaining).toEqual([expect.objectContaining({ reservationId: 'R-B' })])
  })

  it('期限削除のファイル置換が失敗しても、未完了の一時ファイルを残さない', async () => {
    const response = await callDraft({
      action: 'save', accessToken: TOKEN_A, step: 'basic', form: SYNTHETIC_PARTIAL_FORM,
    })
    expect(response.ok).toBe(true)
    const original = readFileSync(path.join(tempDir, 'questionnaire-drafts.json'), 'utf8')
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('fixture rename failure'))
    try {
      await expect(cleanupExpiredQuestionnaireDrafts(Date.parse('2026-10-06T00:00:00.000Z')))
        .rejects.toThrow('fixture rename failure')
    } finally {
      rename.mockRestore()
    }
    expect(readdirSync(tempDir)).toEqual(['questionnaire-drafts.json'])
    expect(readFileSync(path.join(tempDir, 'questionnaire-drafts.json'), 'utf8')).toBe(original)
  })

  it('期限削除は残留した下書き専用の一時ファイルだけを回収する', async () => {
    const filename = 'questionnaire-drafts.json.00000000-0000-4000-8000-000000000001.tmp'
    const unrelated = 'questionnaire-drafts.json.manual.tmp'
    writeFileSync(path.join(tempDir, filename), JSON.stringify([SYNTHETIC_PARTIAL_FORM]))
    writeFileSync(path.join(tempDir, unrelated), 'fixture')

    expect(await cleanupExpiredQuestionnaireDrafts()).toBe(0)
    expect(readdirSync(tempDir)).toEqual([unrelated])
  })

  it('Google Sheets 構成ではローカルJSONへ暗黙保存せず 503 を返す', async () => {
    vi.stubEnv('DATA_STORE', 'sheets')
    const res = await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'basic',
      form: SYNTHETIC_PARTIAL_FORM,
    })
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(existsSync(path.join(tempDir, 'questionnaire-drafts.json'))).toBe(false)
  })

  it('1予約あたりの一時保存件数上限を超えると 429 を返し、既存の下書きを壊さない', async () => {
    memory.reservations[0].guestCount = 1 // 上限10件
    const codes: string[] = []
    for (let i = 0; i < 10; i++) {
      const res = await callDraft({
        action: 'save',
        accessToken: TOKEN_A,
        step: 'basic',
        form: { ...SYNTHETIC_PARTIAL_FORM, firstName: `太郎${i}` },
      })
      expect(res.status).toBe(200)
      codes.push((await res.json()).resumeCode)
    }

    const overflow = await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'basic',
      form: SYNTHETIC_PARTIAL_FORM,
    })
    expect(overflow.status).toBe(429)
    expect(overflow.headers.get('cache-control')).toBe('no-store')

    // 既存の下書きは引き続き復元できる
    const firstRestore = await callDraft({
      action: 'restore',
      accessToken: TOKEN_A,
      resumeCode: codes[0],
    })
    expect(firstRestore.status).toBe(200)
  })

  it('破棄済みの再開コードで再保存すると rotated: true と新しい再開コードを返す', async () => {
    const first = await (await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'basic',
      form: SYNTHETIC_PARTIAL_FORM,
    })).json()
    expect(first.rotated).toBe(false)

    await callDraft({ action: 'discard', accessToken: TOKEN_A, resumeCode: first.resumeCode })

    const second = await (await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'health',
      form: SYNTHETIC_PARTIAL_FORM,
      resumeCode: first.resumeCode,
    })).json()
    expect(second.ok).toBe(true)
    expect(second.rotated).toBe(true)
    expect(second.resumeCode).not.toBe(first.resumeCode)
  })

  it('保存ロック競合などの通信・保存失敗時に ok や resumeCode を返さない', async () => {
    memory.lockShouldFail = true
    const res = await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'basic',
      form: SYNTHETIC_PARTIAL_FORM,
    })
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const body = await res.json()
    expect(body.ok).toBeUndefined()
    expect(body.resumeCode).toBeUndefined()
  })

  it('一時保存は提出済み状態・問診件数・受付に影響しない', async () => {
    memory.reservations[0].guestCount = 1
    const saveRes = await callDraft({
      action: 'save',
      accessToken: TOKEN_A,
      step: 'basic',
      form: SYNTHETIC_PARTIAL_FORM,
    })
    expect(saveRes.status).toBe(200)

    expect(memory.qs).toHaveLength(0)
    expect(memory.submitPublicQuestionnaire).not.toHaveBeenCalled()

    const statusRes = await statusGet(
      new NextRequest(`http://localhost/api/public/questionnaires?accessToken=${encodeURIComponent(TOKEN_A)}`),
    )
    expect(statusRes.status).toBe(200)
    expect(await statusRes.json()).toEqual({ submitted: false })
  })

  it('PostgreSQL 移行ファイルに下書きテーブルと期限インデックスが定義されている', () => {
    const sql = readFileSync(
      path.resolve(process.cwd(), 'db', 'migrations', '019_questionnaire_drafts.sql'),
      'utf8',
    )
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS questionnaire_drafts')
    expect(sql).toContain('resume_code_hash')
    expect(sql).toContain('expires_at')
  })
})
