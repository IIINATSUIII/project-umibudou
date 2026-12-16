import { copyFile, mkdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import nextEnv from '@next/env'
import { google } from 'googleapis'
import pg from 'pg'

const { Client } = pg
const { loadEnvConfig } = nextEnv

const QUESTIONNAIRES_SHEET = '問診票'

// ─── アプリと共通の書込ロック ─────────────────────────────────
// --apply では、アプリの withStoreWriteLock（src/lib/storeLock.ts）と同じロックを取り、
// 対象の読み込みから書き込みまでをその中で行う。読み込み後にスタッフが保存したメモを上書きしないため。
// ロックの仕組み（ロック用のフォルダ名・Firestore の文書名・待ち時間）を変えるときは、両方を合わせて変更すること。

const LOCK_WAIT_MS = 10000
const LOCK_BUSY_MESSAGE = 'アプリが保存処理中のため、書込ロックを取得できませんでした。時間をおいて再実行してください。'
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function lockOwner() {
  return JSON.stringify({ owner: randomUUID(), acquiredAt: new Date().toISOString(), by: 'cleanup-legacy-staff-check' })
}

/** ローカルJSON用。アプリと同じ `<LOCAL_DATA_DIR>/.write-lock` フォルダで排他する。 */
export async function withLocalWriteLock(directory, work, { waitMs = LOCK_WAIT_MS } = {}) {
  await mkdir(directory, { recursive: true })
  const lockPath = path.join(directory, '.write-lock')
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      await mkdir(lockPath)
      break
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err
      if (Date.now() >= deadline) throw new Error(LOCK_BUSY_MESSAGE)
      await wait(30)
    }
  }
  const ownerFile = path.join(lockPath, 'owner.json')
  const owner = lockOwner()
  try {
    await writeFile(ownerFile, owner, 'utf8')
  } catch (err) {
    await rmdir(lockPath)
    throw err
  }
  try {
    return await work()
  } finally {
    // 処理が長引いてアプリに引き継がれていたら（期限切れ）、アプリのロックは消さない
    const current = await readFile(ownerFile, 'utf8').catch(() => '')
    if (current === owner) {
      await unlink(ownerFile)
      await rmdir(lockPath)
    } else {
      console.warn('書込ロックが期限切れで引き継がれていたため、解除しませんでした。')
    }
  }
}

/** Sheets用。アプリと同じ Firestore の文書 `odpLocks/write` を作れた間だけ排他する。 */
async function withFirestoreWriteLock(work, { waitMs = LOCK_WAIT_MS } = {}) {
  const project = process.env.GOOGLE_DATASTORE_LOCK_PROJECT_ID
  if (!project) {
    throw new Error('--source=sheets --apply には GOOGLE_DATASTORE_LOCK_PROJECT_ID が必要です（アプリと同じ書込ロックを取るため）')
  }
  const auth = new google.auth.JWT({
    email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
    key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
    scopes: ['https://www.googleapis.com/auth/datastore'],
  })
  const documents = google.firestore({ version: 'v1', auth }).projects.databases.documents
  const parent = `projects/${project}/databases/(default)/documents`
  const owner = lockOwner()
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      await documents.createDocument({
        parent,
        collectionId: 'odpLocks',
        documentId: 'write',
        requestBody: {
          fields: {
            owner: { stringValue: owner },
            acquiredAt: { timestampValue: new Date().toISOString() },
          },
        },
      })
      break
    } catch (err) {
      if (err?.code !== 409) throw err
      if (Date.now() >= deadline) throw new Error(LOCK_BUSY_MESSAGE)
      await wait(100)
    }
  }
  try {
    return await work()
  } finally {
    // 自分のロックだけを消す（期限切れでアプリに引き継がれていたら消さない）
    const name = `${parent}/odpLocks/write`
    try {
      const { data } = await documents.get({ name })
      if (data.fields?.owner?.stringValue === owner) {
        await documents.delete({ name, ...(data.updateTime ? { 'currentDocument.updateTime': data.updateTime } : {}) })
      } else {
        console.warn('書込ロックが期限切れで引き継がれていたため、解除しませんでした。')
      }
    } catch (err) {
      if (![400, 404, 409, 412].includes(err?.code)) throw err
    }
  }
}

/**
 * 本人確認（名寄せ）処理が自動生成する確認メモの定型文パターン（#95 以前・以降を含む）。
 * 健康確認のスタッフメモにこれらが入っている場合、旧読み込み処理による流用と判定する。
 */
const IDENTITY_REVIEW_EXACT_NOTES = new Set([
  '既存顧客情報と一致しました。本人確認後に顧客台帳へ反映してください。',
  '顧客IDが未設定の問診です。本人確認後に顧客台帳へ反映してください。',
])

const IDENTITY_REVIEW_PREFIXES = [
  '同一人物と思われる顧客が台帳に複数あります。本人確認のうえ反映先を選び、重複している顧客は統合してください。',
  '氏名と生年月日が一致する顧客がいますが、メールアドレスが異なります。本人確認のうえ反映先を選んでください。',
  '連絡先や氏名の一部が一致する顧客がいます。本人確認のうえ反映先を選ぶか、新規顧客として登録してください。',
  '連絡先だけが一致する顧客がいます（家族の共有連絡先の可能性）。別人であれば新規顧客として登録してください。',
  '新規顧客として登録中',
]

const IDENTITY_REVIEW_REGEXES = [
  /^顧客\s+\S+\s+に自動で紐付けました。.+が台帳と異なります。本人確認のうえ「顧客台帳へ反映」してください。$/,
]

function text(value) {
  if (value === null || value === undefined) return ''
  return typeof value === 'string' ? value.trim() : String(value).trim()
}

/** 文字列が本人確認（名寄せ）の定型文かどうかを判定する */
export function isIdentityReviewTemplateNote(note) {
  const value = text(note)
  if (!value) return false
  if (IDENTITY_REVIEW_EXACT_NOTES.has(value)) return true
  if (IDENTITY_REVIEW_PREFIXES.some((prefix) => value.startsWith(prefix))) return true
  return IDENTITY_REVIEW_REGEXES.some((re) => re.test(value))
}

/**
 * 問診票レコードが「旧読み込みの流用によって健康確認が要対応のまま残っている」状態かを判定する。
 *
 * - reset: スタッフによる健康確認は未実施と判断できる（staffCheckStatus='未確認', staffCheckNote='' へ戻す対象）
 * - skip_manual: 同じ「要対応」だが、許可書確認済み・手入力メモあり・メモ空欄など安全に自動判定できないため変更しない
 * - unaffected: そもそも対象外（両方が「要対応」ではない）
 */
export function classifyLegacyStaffCheck(record) {
  const reviewStatus = text(record.staffReviewStatus ?? record.staff_review_status)
  // アプリの読み込み（storeSchema の normalizeQuestionnaire）と同じく、健康確認の項目そのものがない
  // 旧データ（JSON のキーがない／Sheets の列がない）は、本人確認の状態・メモを健康確認として表示している。
  // その行も対象に含める。PostgreSQL は列が必ずあり、空は null になるので、この読み替えはしない。
  const hasCheckStatusField = record.staffCheckStatus !== undefined || record.staff_check_status !== undefined
  const hasCheckNoteField = record.staffCheckNote !== undefined || record.staff_check_note !== undefined
  const checkStatus = text(hasCheckStatusField
    ? record.staffCheckStatus ?? record.staff_check_status
    : record.staffReviewStatus)
  if (reviewStatus !== '要対応' || checkStatus !== '要対応') {
    return { action: 'unaffected', reason: 'not_both_pending' }
  }

  // Sheets は空のセルも '' として読むため、?? ではなく「空でない最初の値」を使う。
  // 新しい列（doctorClearance）が空でも、旧列（doctorDivingPermit）に記録があれば確認済みとして扱う。
  const doctorClearance = [
    record.doctorClearance,
    record.doctor_clearance,
    record.doctorDivingPermit,
    record.doctor_diving_permit,
  ].map(text).find(Boolean) ?? ''
  if (doctorClearance) {
    return { action: 'skip_manual', reason: 'has_doctor_clearance' }
  }

  const checkNote = text(hasCheckNoteField
    ? record.staffCheckNote ?? record.staff_check_note
    : record.staffReviewNotes)
  if (!checkNote) {
    return { action: 'skip_manual', reason: 'empty_check_note' }
  }
  if (!isIdentityReviewTemplateNote(checkNote)) {
    return { action: 'skip_manual', reason: 'custom_check_note' }
  }

  return { action: 'reset', reason: 'identity_review_template_note' }
}

/** 問診票一覧から対象を分類してサマリーとリセット対象ID一覧を返す */
export function analyzeQuestionnaires(records) {
  const resetIds = []
  const skippedManual = []
  for (const record of records) {
    const id = text(record.id)
    const classification = classifyLegacyStaffCheck(record)
    if (classification.action === 'reset') {
      resetIds.push(id)
    } else if (classification.action === 'skip_manual') {
      skippedManual.push({ id, reason: classification.reason })
    }
  }
  return {
    total: records.length,
    resetIds,
    skippedManual,
  }
}

export function parseArgs(args) {
  let source
  let apply = false
  for (const arg of args) {
    if (arg === '--apply') {
      if (apply) throw new Error('Duplicate --apply flag')
      apply = true
    } else if (arg.startsWith('--source=')) {
      if (source) throw new Error('Duplicate --source flag')
      source = arg.slice('--source='.length)
    } else {
      throw new Error('Usage: npm run db:cleanup-staff-check -- --source=json|sheets|postgres [--apply]')
    }
  }
  if (!['json', 'sheets', 'postgres'].includes(source)) {
    throw new Error('An explicit --source=json, --source=sheets, or --source=postgres is required')
  }
  return { source, apply }
}

function columnLetter(index) {
  let letter = ''
  let current = index
  while (current >= 0) {
    letter = String.fromCharCode((current % 26) + 65) + letter
    current = Math.floor(current / 26) - 1
  }
  return letter
}

/**
 * JSON（LOCAL_DATA_DIR/questionnaires.json）の洗い出しと更新。
 * --apply では、アプリと同じ書込ロックの中で読み込みから書き込みまでを行う。
 */
export async function cleanupJsonFile(filePath, { apply = false, lockWaitMs } = {}) {
  if (!apply) return cleanupJsonFileUnlocked(filePath, { apply: false })
  return withLocalWriteLock(
    path.dirname(filePath),
    () => cleanupJsonFileUnlocked(filePath, { apply: true }),
    lockWaitMs === undefined ? {} : { waitMs: lockWaitMs },
  )
}

async function cleanupJsonFileUnlocked(filePath, { apply }) {
  const raw = await readFile(filePath, 'utf8')
  const records = JSON.parse(raw)
  if (!Array.isArray(records)) throw new Error('questionnaires.json must contain a JSON array')

  const summary = analyzeQuestionnaires(records)
  if (!apply || summary.resetIds.length === 0) {
    return { ...summary, applied: false }
  }

  const resetSet = new Set(summary.resetIds)
  const updated = records.map((record) =>
    resetSet.has(text(record.id))
      ? { ...record, staffCheckStatus: '未確認', staffCheckNote: '' }
      : record,
  )

  try {
    await copyFile(filePath, `${filePath}.before-staff-check-cleanup`, constants.COPYFILE_EXCL)
  } catch (err) {
    if (!['ENOENT', 'EEXIST'].includes(err?.code || '')) throw err
  }

  const temp = `${filePath}.${randomUUID()}.tmp`
  await writeFile(temp, JSON.stringify(updated, null, 2), 'utf8')
  try {
    await rename(temp, filePath)
  } catch (err) {
    await unlink(temp).catch(() => undefined)
    throw err
  }

  return { ...summary, applied: true }
}

async function createSheetsClient() {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL
  const key = process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n')
  const spreadsheetId = process.env.GOOGLE_SPREADSHEET_ID
  if (!email || !key || !spreadsheetId) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_EMAIL, GOOGLE_PRIVATE_KEY, and GOOGLE_SPREADSHEET_ID are required for --source=sheets')
  }
  const auth = new google.auth.JWT({
    email,
    key,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  })
  return {
    sheets: google.sheets({ version: 'v4', auth }),
    spreadsheetId,
  }
}

async function cleanupSheets({ apply = false } = {}) {
  const { sheets, spreadsheetId } = await createSheetsClient()
  return cleanupSheetsWithClient(sheets, spreadsheetId, { apply, withLock: withFirestoreWriteLock })
}

/**
 * Sheets の洗い出しと更新。--apply では withLock（アプリと同じ書込ロック）の中で
 * シートを読み直してから行番号を決めて書き込む。ロックの外で読んだ内容では書き込まない。
 */
export async function cleanupSheetsWithClient(sheets, spreadsheetId, { apply = false, withLock } = {}) {
  if (!apply) return cleanupSheetsUnlocked(sheets, spreadsheetId, { apply: false })
  if (typeof withLock !== 'function') throw new Error('Sheets の --apply には書込ロックが必要です')
  return withLock(() => cleanupSheetsUnlocked(sheets, spreadsheetId, { apply: true }))
}

async function cleanupSheetsUnlocked(sheets, spreadsheetId, { apply }) {
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range: `${QUESTIONNAIRES_SHEET}!A:ZZ`,
  })
  const rows = res.data.values || []
  if (rows.length <= 1) {
    return { total: 0, resetIds: [], skippedManual: [], applied: false }
  }
  const headers = rows[0]
  const statusCol = headers.indexOf('staffCheckStatus')
  const noteCol = headers.indexOf('staffCheckNote')
  const records = rows.slice(1).map((row) =>
    Object.fromEntries(headers.map((header, idx) => [header, row[idx] ?? ''])),
  )

  const summary = analyzeQuestionnaires(records)
  if (!apply || summary.resetIds.length === 0) {
    return { ...summary, applied: false }
  }
  if (statusCol < 0 || noteCol < 0) {
    throw new Error('問診票シートに staffCheckStatus または staffCheckNote 列が見つかりません')
  }

  const resetSet = new Set(summary.resetIds)
  const data = []
  for (let i = 0; i < records.length; i += 1) {
    if (!resetSet.has(text(records[i].id))) continue
    const rowNumber = i + 2
    data.push({
      range: `${QUESTIONNAIRES_SHEET}!${columnLetter(statusCol)}${rowNumber}`,
      values: [['未確認']],
    })
    data.push({
      range: `${QUESTIONNAIRES_SHEET}!${columnLetter(noteCol)}${rowNumber}`,
      values: [['']],
    })
  }

  await sheets.spreadsheets.values.batchUpdate({
    spreadsheetId,
    requestBody: {
      valueInputOption: 'RAW',
      data,
    },
  })

  return { ...summary, applied: true }
}

/** PostgreSQL（questionnaires テーブル）の洗い出しと更新 */
const POSTGRES_SELECT = `SELECT id, staff_review_status, staff_review_notes, staff_check_status, staff_check_note,
            doctor_clearance, doctor_diving_permit
       FROM questionnaires`

export async function cleanupPostgresWithClient(client, { apply = false, syncSheets = false } = {}) {
  if (!apply) {
    const result = await client.query(`${POSTGRES_SELECT} ORDER BY id`)
    return { ...analyzeQuestionnaires(result.rows), applied: false }
  }

  // 判定と更新を同じトランザクションで行い、判定に使った行を行ロックする。
  // 判定のあとにスタッフが画面で許可書やメモを保存しても、その内容を上書きしないため。
  await client.query('BEGIN')
  try {
    const total = await client.query('SELECT count(*)::int AS count FROM questionnaires')
    const result = await client.query(
      `${POSTGRES_SELECT}
      WHERE staff_review_status = '要対応'
        AND staff_check_status = '要対応'
      ORDER BY id
      FOR UPDATE`,
    )
    const summary = {
      ...analyzeQuestionnaires(result.rows),
      total: Number(total.rows[0]?.count ?? result.rows.length),
    }
    if (summary.resetIds.length === 0) {
      await client.query('ROLLBACK')
      return { ...summary, applied: false }
    }

    await client.query(
      `UPDATE questionnaires
          SET staff_check_status = '未確認',
              staff_check_note = '',
              updated_at = now()
        WHERE id = ANY($1::text[])
          AND staff_review_status = '要対応'
          AND staff_check_status = '要対応'`,
      [summary.resetIds],
    )
    if (syncSheets) {
      await client.query(
        `INSERT INTO sheets_outbox (entity_type, entity_id, operation)
         SELECT 'questionnaire', unnest($1::text[]), 'upsert'`,
        [summary.resetIds],
      )
    }
    await client.query('COMMIT')
    return { ...summary, applied: true }
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  }
}

async function cleanupPostgres({ apply = false } = {}) {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) {
    throw new Error('DATABASE_URL is required for --source=postgres')
  }
  const client = new Client({ connectionString })
  await client.connect()
  try {
    return await cleanupPostgresWithClient(client, {
      apply,
      syncSheets: process.env.SHEETS_SYNC_ENABLED === 'true',
    })
  } finally {
    await client.end()
  }
}

async function main() {
  loadEnvConfig(process.cwd())
  const { source, apply } = parseArgs(process.argv.slice(2))

  let result
  if (source === 'json') {
    const dir = process.env.LOCAL_DATA_DIR || path.join(process.cwd(), 'data')
    result = await cleanupJsonFile(path.join(dir, 'questionnaires.json'), { apply })
  } else if (source === 'sheets') {
    result = await cleanupSheets({ apply })
  } else {
    result = await cleanupPostgres({ apply })
  }

  console.log(
    JSON.stringify(
      {
        source,
        mode: apply ? 'apply' : 'dry-run',
        totalQuestionnaires: result.total,
        resetCount: result.resetIds.length,
        resetIds: result.resetIds,
        skippedManualCount: result.skippedManual.length,
        skippedManual: result.skippedManual,
        applied: result.applied,
      },
      null,
      2,
    ),
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[cleanup-legacy-staff-check]', err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
