import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  analyzeQuestionnaires,
  classifyLegacyStaffCheck,
  cleanupJsonFile,
  cleanupPostgresWithClient,
  cleanupSheetsWithClient,
  isIdentityReviewTemplateNote,
  parseArgs,
} from './cleanup-legacy-staff-check.mjs'

describe('isIdentityReviewTemplateNote', () => {
  it('本人確認の定型文（#95以前・以降）を正しく判定する', () => {
    expect(isIdentityReviewTemplateNote('既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。')).toBe(true)
    expect(isIdentityReviewTemplateNote('顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。')).toBe(true)
    expect(
      isIdentityReviewTemplateNote(
        '同一人物と思われる顧客が台帳に複数あります。本人確認のうえ反映先を選び、重複している顧客は統合してください。 候補：C-0001（メール・生年月日・氏名が一致）',
      ),
    ).toBe(true)
    expect(
      isIdentityReviewTemplateNote(
        '連絡先だけが一致する顧客がいます（家族の共有連絡先の可能性）。別人であれば新規顧客として登録してください。 候補：C-0001（メールが一致）',
      ),
    ).toBe(true)
    expect(
      isIdentityReviewTemplateNote(
        '顧客 C-0001 に自動で紐付けました。電話番号・住所が台帳と異なります。本人確認のうえ「顧客台帳へ反映」してください。',
      ),
    ).toBe(true)
    expect(
      isIdentityReviewTemplateNote(
        '新規顧客として登録中（C-0005）。完了していない場合はもう一度「新規顧客として登録」を押してください。',
      ),
    ).toBe(true)
  })

  it('スタッフが書いた健康確認メモや空欄は定型文とみなさない', () => {
    expect(isIdentityReviewTemplateNote('')).toBe(false)
    expect(isIdentityReviewTemplateNote('喘息の既往歴あり、医師許可書を当日確認')).toBe(false)
    expect(isIdentityReviewTemplateNote('高血圧のため服薬内容を確認中')).toBe(false)
  })
})

describe('classifyLegacyStaffCheck', () => {
  it('両方が要対応で健康確認メモが本人確認の定型文なら reset 対象になる', () => {
    expect(
      classifyLegacyStaffCheck({
        id: 'M-0001',
        staffReviewStatus: '要対応',
        staffCheckStatus: '要対応',
        staffCheckNote: '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。',
        doctorClearance: '',
      }),
    ).toEqual({ action: 'reset', reason: 'identity_review_template_note' })
  })

  it('スタッフが健康確認メモを書いたもの・医師許可書確認済みのものは変更しない（skip_manual）', () => {
    expect(
      classifyLegacyStaffCheck({
        id: 'M-0002',
        staffReviewStatus: '要対応',
        staffCheckStatus: '要対応',
        staffCheckNote: '服薬中のためガイドに共有済み',
      }),
    ).toEqual({ action: 'skip_manual', reason: 'custom_check_note' })

    expect(
      classifyLegacyStaffCheck({
        id: 'M-0003',
        staffReviewStatus: '要対応',
        staffCheckStatus: '要対応',
        staffCheckNote: '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。',
        doctorClearance: '持参あり',
      }),
    ).toEqual({ action: 'skip_manual', reason: 'has_doctor_clearance' })

    // Sheets の行：新しい列は空のセル（''）、旧列にだけ許可書の記録がある
    expect(
      classifyLegacyStaffCheck({
        id: 'M-0004',
        staffReviewStatus: '要対応',
        staffCheckStatus: '要対応',
        staffCheckNote: '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。',
        doctorClearance: '',
        doctorDivingPermit: '持参あり',
      }),
    ).toEqual({ action: 'skip_manual', reason: 'has_doctor_clearance' })

    // PostgreSQL の行：doctor_clearance が空でも doctor_diving_permit に記録がある
    expect(
      classifyLegacyStaffCheck({
        id: 'M-0005',
        staff_review_status: '要対応',
        staff_check_status: '要対応',
        staff_check_note: '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。',
        doctor_clearance: '',
        doctor_diving_permit: '持参あり',
      }),
    ).toEqual({ action: 'skip_manual', reason: 'has_doctor_clearance' })

    expect(
      classifyLegacyStaffCheck({
        id: 'M-0004',
        staffReviewStatus: '要対応',
        staffCheckStatus: '要対応',
        staffCheckNote: '',
      }),
    ).toEqual({ action: 'skip_manual', reason: 'empty_check_note' })
  })

  it('どちらか一方が要対応でない問診は unaffected', () => {
    expect(
      classifyLegacyStaffCheck({
        id: 'M-0005',
        staffReviewStatus: '確認済',
        staffCheckStatus: '要対応',
        staffCheckNote: '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。',
      }),
    ).toEqual({ action: 'unaffected', reason: 'not_both_pending' })
  })

  it('健康確認の項目がない旧データは、アプリの表示と同じく本人確認の状態・メモで判定する', () => {
    // JSON のキーがない／Sheets の列がない行：アプリは本人確認の要対応・定型文を健康確認として表示している
    expect(
      classifyLegacyStaffCheck({
        id: 'M-0006',
        staffReviewStatus: '要対応',
        staffReviewNotes: '顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。',
      }),
    ).toEqual({ action: 'reset', reason: 'identity_review_template_note' })

    // 状態の項目だけあり、メモの項目がない行も、メモは本人確認のメモで判定する
    expect(
      classifyLegacyStaffCheck({
        id: 'M-0007',
        staffReviewStatus: '要対応',
        staffReviewNotes: '顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。',
        staffCheckStatus: '要対応',
      }),
    ).toEqual({ action: 'reset', reason: 'identity_review_template_note' })

    // PostgreSQL の行：列はあり、空は null。アプリは「未確認」と表示するので対象外
    expect(
      classifyLegacyStaffCheck({
        id: 'M-0008',
        staff_review_status: '要対応',
        staff_review_notes: '顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。',
        staff_check_status: null,
        staff_check_note: null,
      }),
    ).toEqual({ action: 'unaffected', reason: 'not_both_pending' })
  })
})

describe('parseArgs', () => {
  it('json / sheets / postgres と --apply を解釈する', () => {
    expect(parseArgs(['--source=json'])).toEqual({ source: 'json', apply: false })
    expect(parseArgs(['--source=sheets', '--apply'])).toEqual({ source: 'sheets', apply: true })
    expect(parseArgs(['--source=postgres', '--apply'])).toEqual({ source: 'postgres', apply: true })
    expect(() => parseArgs([])).toThrow()
    expect(() => parseArgs(['--source=unknown'])).toThrow()
  })
})

describe('cleanupJsonFile', () => {
  let dir

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'umibudou-110-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('dry-run では書き換えず、--apply 時のみ対象を未確認・メモ空欄へ戻しバックアップを残す', async () => {
    const filePath = path.join(dir, 'questionnaires.json')
    const initial = [
      {
        id: 'M-0001',
        staffReviewStatus: '要対応',
        staffReviewNotes: '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。',
        staffCheckStatus: '要対応',
        staffCheckNote: '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。',
      },
      {
        id: 'M-0002',
        staffReviewStatus: '要対応',
        staffReviewNotes: '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。',
        staffCheckStatus: '要対応',
        staffCheckNote: '医師許可書を当日確認する',
      },
      {
        id: 'M-0003',
        staffReviewStatus: '未確認',
        staffCheckStatus: '確認済',
        staffCheckNote: '問題なし',
      },
    ]
    writeFileSync(filePath, JSON.stringify(initial, null, 2), 'utf8')

    const dry = await cleanupJsonFile(filePath, { apply: false })
    expect(dry.resetIds).toEqual(['M-0001'])
    expect(dry.skippedManual).toEqual([{ id: 'M-0002', reason: 'custom_check_note' }])
    expect(dry.applied).toBe(false)
    expect(JSON.parse(readFileSync(filePath, 'utf8'))[0].staffCheckStatus).toBe('要対応')

    const applied = await cleanupJsonFile(filePath, { apply: true })
    expect(applied.applied).toBe(true)
    expect(existsSync(`${filePath}.before-staff-check-cleanup`)).toBe(true)

    const after = JSON.parse(readFileSync(filePath, 'utf8'))
    expect(after[0].staffCheckStatus).toBe('未確認')
    expect(after[0].staffCheckNote).toBe('')
    // 本人確認側の状態・メモは維持される
    expect(after[0].staffReviewStatus).toBe('要対応')
    expect(after[0].staffReviewNotes).toBe('既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。')
    // スタッフが書いた健康確認メモは変更されない
    expect(after[1].staffCheckStatus).toBe('要対応')
    expect(after[1].staffCheckNote).toBe('医師許可書を当日確認する')
    // ロックは解放されている
    expect(existsSync(path.join(dir, '.write-lock'))).toBe(false)
  })

  it('健康確認のキーがない旧データも --apply で対象になり、未確認・メモ空欄を明示して保存する', async () => {
    const filePath = path.join(dir, 'questionnaires.json')
    const note = '顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。'
    writeFileSync(filePath, JSON.stringify([
      { id: 'M-0001', staffReviewStatus: '要対応', staffReviewNotes: note },
    ], null, 2), 'utf8')

    const applied = await cleanupJsonFile(filePath, { apply: true })
    expect(applied.resetIds).toEqual(['M-0001'])

    const [after] = JSON.parse(readFileSync(filePath, 'utf8'))
    expect(after.staffCheckStatus).toBe('未確認')
    expect(after.staffCheckNote).toBe('')
    expect(after.staffReviewStatus).toBe('要対応')
    expect(after.staffReviewNotes).toBe(note)
  })

  it('アプリが書込ロックを持っている間は --apply しない。ロック解放後は、その時点の内容で判定する', async () => {
    const filePath = path.join(dir, 'questionnaires.json')
    const template = '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。'
    writeFileSync(filePath, JSON.stringify([
      { id: 'M-0001', staffReviewStatus: '要対応', staffCheckStatus: '要対応', staffCheckNote: template },
    ]), 'utf8')
    expect((await cleanupJsonFile(filePath)).resetIds).toEqual(['M-0001'])

    // アプリの保存中（ロックあり）
    mkdirSync(path.join(dir, '.write-lock'))
    await expect(cleanupJsonFile(filePath, { apply: true, lockWaitMs: 50 })).rejects.toThrow('書込ロック')
    expect(JSON.parse(readFileSync(filePath, 'utf8'))[0].staffCheckNote).toBe(template)

    // 保存中にスタッフが健康確認のメモを書いた
    writeFileSync(filePath, JSON.stringify([
      { id: 'M-0001', staffReviewStatus: '要対応', staffCheckStatus: '要対応', staffCheckNote: '耳抜きに不安あり' },
    ]), 'utf8')
    rmSync(path.join(dir, '.write-lock'), { recursive: true })

    const applied = await cleanupJsonFile(filePath, { apply: true })
    expect(applied.resetIds).toEqual([])
    expect(JSON.parse(readFileSync(filePath, 'utf8'))[0].staffCheckNote).toBe('耳抜きに不安あり')
  })
})

describe('cleanupSheetsWithClient', () => {
  const template = '顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。'
  const headers = ['id', 'staffReviewStatus', 'staffCheckStatus', 'staffCheckNote', 'doctorClearance']

  function fakeSheets(rowsRef, log) {
    return {
      spreadsheets: {
        values: {
          get: async () => {
            log.push('read')
            return { data: { values: [headers, ...rowsRef.rows] } }
          },
          batchUpdate: async ({ requestBody }) => {
            log.push('write')
            rowsRef.written = requestBody.data
          },
        },
      },
    }
  }

  it('--apply では、書込ロックの中でシートを読み直してから書き込む', async () => {
    const log = []
    const rowsRef = { rows: [['M-0020', '要対応', '要対応', template, '']] }
    const withLock = async (work) => {
      log.push('lock')
      try {
        return await work()
      } finally {
        log.push('unlock')
      }
    }

    const result = await cleanupSheetsWithClient(fakeSheets(rowsRef, log), 'sheet-id', { apply: true, withLock })

    expect(result.applied).toBe(true)
    expect(log).toEqual(['lock', 'read', 'write', 'unlock'])
    expect(rowsRef.written).toEqual([
      { range: '問診票!C2', values: [['未確認']] },
      { range: '問診票!D2', values: [['']] },
    ])
  })

  it('dry-run のあとにスタッフがメモを書いた行は、--apply で書き換えない', async () => {
    const log = []
    const rowsRef = { rows: [['M-0020', '要対応', '要対応', template, '']] }
    const sheets = fakeSheets(rowsRef, log)
    expect((await cleanupSheetsWithClient(sheets, 'sheet-id')).resetIds).toEqual(['M-0020'])

    rowsRef.rows = [['M-0020', '要対応', '要対応', '当日、医師許可書を確認する', '']]
    const result = await cleanupSheetsWithClient(sheets, 'sheet-id', { apply: true, withLock: (work) => work() })

    expect(result.resetIds).toEqual([])
    expect(log).not.toContain('write')
  })

  it('書込ロックを渡さない --apply は実行しない', async () => {
    const log = []
    const sheets = fakeSheets({ rows: [['M-0020', '要対応', '要対応', template, '']] }, log)

    await expect(cleanupSheetsWithClient(sheets, 'sheet-id', { apply: true })).rejects.toThrow('書込ロック')
    expect(log).toEqual([])
  })
})

describe('cleanupPostgresWithClient', () => {
  it('PostgreSQL の対象行だけをトランザクションで更新し、必要時は sheets_outbox へ積む', async () => {
    const calls = []
    const client = {
      query: async (sql, values) => {
        calls.push({ sql: sql.replace(/\s+/g, ' ').trim(), values })
        if (sql.includes('SELECT id,')) {
          return {
            rows: [
              {
                id: 'M-0010',
                staff_review_status: '要対応',
                staff_review_notes: '顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。',
                staff_check_status: '要対応',
                staff_check_note: '顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。',
                doctor_clearance: '',
                doctor_diving_permit: '',
              },
              {
                id: 'M-0011',
                staff_review_status: '要対応',
                staff_review_notes: '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。',
                staff_check_status: '要対応',
                staff_check_note: '耳抜きに不安あり',
                doctor_clearance: '',
                doctor_diving_permit: '',
              },
            ],
          }
        }
        return { rows: [], rowCount: 1 }
      },
    }

    const dry = await cleanupPostgresWithClient(client, { apply: false })
    expect(dry.resetIds).toEqual(['M-0010'])
    expect(dry.skippedManual).toEqual([{ id: 'M-0011', reason: 'custom_check_note' }])
    expect(calls).toHaveLength(1)

    const applied = await cleanupPostgresWithClient(client, { apply: true, syncSheets: true })
    expect(applied.applied).toBe(true)
    expect(calls.some((c) => c.sql.startsWith('UPDATE questionnaires SET staff_check_status'))).toBe(true)
    expect(calls.some((c) => c.sql.includes('INSERT INTO sheets_outbox'))).toBe(true)
    const summary = analyzeQuestionnaires([
      { id: 'M-0010', staff_review_status: '要対応', staff_check_status: '未確認', staff_check_note: '' },
    ])
    expect(summary.resetIds).toEqual([])
  })

  it('--apply では、判定の読み込みから更新までを1つのトランザクションで行い、対象行を行ロックする', async () => {
    const calls = []
    const client = {
      query: async (sql) => {
        const text = sql.replace(/\s+/g, ' ').trim()
        calls.push(text)
        if (text.startsWith('SELECT count(*)')) return { rows: [{ count: 5 }] }
        if (text.startsWith('SELECT id,')) {
          return {
            rows: [{
              id: 'M-0010', staff_review_status: '要対応', staff_check_status: '要対応',
              staff_check_note: '顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。',
              doctor_clearance: '', doctor_diving_permit: '',
            }],
          }
        }
        return { rows: [], rowCount: 1 }
      },
    }

    const result = await cleanupPostgresWithClient(client, { apply: true })

    expect(result).toMatchObject({ total: 5, resetIds: ['M-0010'], applied: true })
    expect(calls[0]).toBe('BEGIN')
    expect(calls[2]).toMatch(/^SELECT id,.*FOR UPDATE$/)
    expect(calls[3]).toMatch(/^UPDATE questionnaires/)
    expect(calls.at(-1)).toBe('COMMIT')
  })

  it('--apply で対象がなければ、何も更新せずにトランザクションを閉じる', async () => {
    const calls = []
    const client = {
      query: async (sql) => {
        calls.push(sql.replace(/\s+/g, ' ').trim())
        return { rows: [] }
      },
    }

    const result = await cleanupPostgresWithClient(client, { apply: true })

    expect(result.applied).toBe(false)
    expect(calls.some((sql) => sql.startsWith('UPDATE'))).toBe(false)
    expect(calls.at(-1)).toBe('ROLLBACK')
  })
})
