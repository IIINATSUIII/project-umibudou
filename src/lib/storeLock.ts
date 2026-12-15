import { AsyncLocalStorage } from 'async_hooks'
import { randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import path from 'path'

const context = new AsyncLocalStorage<boolean>()
const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms))
export class StoreBusyError extends Error {}

/**
 * ロックの有効期限（リース）。これより古いロックは、取得したプロセスが異常終了して
 * 解除されずに残ったものとみなして引き継ぐ。
 *
 * 以前は期限を持たず、時間切れ・異常終了（開発中の Ctrl+C を含む）で解除が実行されないと、
 * 手でロックを消すまで全ての書き込みが「保存処理中です」で失敗し続けた。
 * 書き込み中のロックを奪わないよう、サーバー処理の最大実行時間より十分長くする。
 */
export const DEFAULT_LOCK_LEASE_MS = 5 * 60 * 1000
/** 期限の下限。短くしすぎると、処理中のロックが奪われて排他が効かなくなる */
export const MIN_LOCK_LEASE_MS = 60 * 1000
/** ロックが空くのを待つ時間（既定10秒。テストでは STORE_LOCK_WAIT_MS で短くする） */
function acquireTimeoutMs(): number {
  const configured = Number(process.env.STORE_LOCK_WAIT_MS)
  return Number.isFinite(configured) && configured > 0 ? configured : 10_000
}

export function lockLeaseMs(): number {
  const configured = Number(process.env.STORE_LOCK_LEASE_MS)
  return Number.isFinite(configured) && configured > 0 ? Math.max(configured, MIN_LOCK_LEASE_MS) : DEFAULT_LOCK_LEASE_MS
}

function isExpired(acquiredAt: number, now = Date.now()): boolean {
  return !Number.isFinite(acquiredAt) || now - acquiredAt >= lockLeaseMs()
}

type FirestoreDocuments = {
  createDocument(params: unknown): Promise<unknown>
  get(params: { name: string }): Promise<{ data: { updateTime?: string | null; fields?: Record<string, { stringValue?: string | null; timestampValue?: string | null }> | null } }>
  delete(params: { name: string; 'currentDocument.updateTime'?: string }): Promise<unknown>
}

const errorCode = (err: unknown) => (err as { code?: number }).code

async function acquireFirestoreLock(documents: FirestoreDocuments, parent: string, owner: string): Promise<() => Promise<void>> {
  const name = `${parent}/odpLocks/write`

  /** 期限切れのロックを消す。消せた（またはもう無い）なら true */
  const removeIfExpired = async (): Promise<boolean> => {
    try {
      const { data } = await documents.get({ name })
      const acquiredAt = Date.parse(data.fields?.acquiredAt?.timestampValue ?? '')
      if (!isExpired(acquiredAt)) return false
      await documents.delete({ name, ...(data.updateTime ? { 'currentDocument.updateTime': data.updateTime } : {}) })
      console.warn('[storeLock] 期限切れの書き込みロックを引き継ぎました', { previousOwner: data.fields?.owner?.stringValue ?? '' })
      return true
    } catch (err) {
      const code = errorCode(err)
      if (code === 404) return true
      // 400/409/412: 確認後に別のプロセスが取り直した。消さずに待つ
      if (code === 400 || code === 409 || code === 412) return false
      throw err
    }
  }

  const deadline = Date.now() + acquireTimeoutMs()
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
      if (errorCode(err) !== 409) throw err
      if (await removeIfExpired()) continue
      if (Date.now() >= deadline)
        throw new StoreBusyError('保存処理中です。時間をおいて再度お試しください。')
      await wait(100)
    }
  }

  return async () => {
    // 自分のロックだけを消す（期限切れで別のプロセスに引き継がれていたら消さない）
    try {
      const { data } = await documents.get({ name })
      if (data.fields?.owner?.stringValue !== owner) {
        console.warn('[storeLock] 書き込みロックが期限切れで引き継がれていたため、解除しません')
        return
      }
      await documents.delete({ name, ...(data.updateTime ? { 'currentDocument.updateTime': data.updateTime } : {}) })
    } catch (err) {
      const code = errorCode(err)
      if (code === 404) return
      // 確認の直後に別のプロセスが引き継いだ（前提条件の不一致）。書き込みは終わっているので、失敗にしない
      if (code === 400 || code === 409 || code === 412) {
        console.warn('[storeLock] 解除の直前に書き込みロックが引き継がれたため、解除しません')
        return
      }
      throw err
    }
  }
}

async function readLocalLockAcquiredAt(lockPath: string): Promise<number> {
  try {
    const owner = JSON.parse(await fs.readFile(path.join(lockPath, 'owner.json'), 'utf8')) as { acquiredAt?: unknown }
    const acquiredAt = typeof owner.acquiredAt === 'string' ? Date.parse(owner.acquiredAt) : Number.NaN
    if (Number.isFinite(acquiredAt)) return acquiredAt
  } catch {
    // owner.json を書く前に止まった場合は、フォルダの作成時刻で判断する
  }
  try {
    return (await fs.stat(lockPath)).mtimeMs
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return Number.NaN
    throw err
  }
}

/** 引き継ぎ用の補助ロックが、取得したプロセスの異常終了で残ったとみなす時間 */
const TAKEOVER_STALE_MS = 30_000

/**
 * 期限切れのローカルロックを引き継ぐ（消す）。
 * 「期限切れか確かめる」と「消す」の間に、別のプロセスが古いロックを消して新しいロックを取ることがあるため、
 * 引き継ぎ用の補助ロック（.write-lock.takeover）を取ってから、期限切れをもう一度確かめて消す。
 */
async function takeOverExpiredLocalLock(lockPath: string): Promise<void> {
  const takeoverPath = `${lockPath}.takeover`
  try {
    await fs.mkdir(takeoverPath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    // 補助ロックが異常終了で残っていたら消す（30秒以上前のもの）。消したら次の周回で取り直す
    const stat = await fs.stat(takeoverPath).catch(() => null)
    if (stat && Date.now() - stat.mtimeMs >= TAKEOVER_STALE_MS) await fs.rm(takeoverPath, { recursive: true, force: true })
    else await wait(30)
    return
  }
  try {
    // 補助ロックを取った後に、もう一度確かめる（その間に取り直された新しいロックは消さない）
    if (!isExpired(await readLocalLockAcquiredAt(lockPath))) return
    const stale = `${lockPath}.stale-${randomUUID()}`
    try {
      await fs.rename(lockPath, stale)
    } catch (renameError) {
      if ((renameError as NodeJS.ErrnoException).code !== 'ENOENT') throw renameError
      return
    }
    // 確かめた後に元の持ち主が解除し、別のプロセスが新しいロックを取っていた場合は、元に戻す
    if (!isExpired(await readLocalLockAcquiredAt(stale))) {
      await fs.rename(stale, lockPath).catch(() => undefined)
      return
    }
    await fs.rm(stale, { recursive: true, force: true })
    console.warn('[storeLock] 期限切れのローカル書き込みロックを引き継ぎました')
  } finally {
    await fs.rm(takeoverPath, { recursive: true, force: true })
  }
}

async function acquireLocalLock(owner: string): Promise<() => Promise<void>> {
  const directory = process.env.LOCAL_DATA_DIR || path.join(process.cwd(), 'data')
  await fs.mkdir(directory, { recursive: true })
  const lockPath = path.join(directory, '.write-lock')
  const deadline = Date.now() + acquireTimeoutMs()
  for (;;) {
    try {
      await fs.mkdir(lockPath)
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      const acquiredAt = await readLocalLockAcquiredAt(lockPath)
      if (Number.isNaN(acquiredAt)) continue // 確認の間に解除された
      if (isExpired(acquiredAt)) {
        await takeOverExpiredLocalLock(lockPath)
        continue
      }
      if (Date.now() >= deadline)
        throw new StoreBusyError('保存処理中です。時間をおいて再度お試しください。')
      await wait(30)
    }
  }
  try {
    await fs.writeFile(
      path.join(lockPath, 'owner.json'),
      JSON.stringify({ owner, acquiredAt: new Date().toISOString() }),
      'utf8'
    )
  } catch (err) {
    await fs.rm(lockPath, { recursive: true, force: true })
    throw err
  }
  return async () => {
    try {
      const current = JSON.parse(await fs.readFile(path.join(lockPath, 'owner.json'), 'utf8')) as { owner?: unknown }
      if (current.owner !== owner) {
        console.warn('[storeLock] ローカル書き込みロックが期限切れで引き継がれていたため、解除しません')
        return
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return
      throw err
    }
    await fs.unlink(path.join(lockPath, 'owner.json'))
    await fs.rmdir(lockPath)
  }
}

/**
 * 全ストア共通の書込ロック。期限（lockLeaseMs）を過ぎたロックは、解除されずに残ったものとして引き継ぐ。
 * 解除は自分が取得したロックだけを消す。
 */
export async function withStoreWriteLock<T>(
  work: () => Promise<T>
): Promise<T> {
  if (context.getStore()) return work()
  // PostgreSQL mutations use row locks and transactions. A local or Firestore
  // lock is neither shared by every Function instance nor needed for DB writes.
  if (process.env.DATA_STORE === 'postgres') return work()
  const owner = randomUUID()
  const sheets = !!(
    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL &&
    process.env.GOOGLE_PRIVATE_KEY &&
    process.env.GOOGLE_SPREADSHEET_ID
  )
  let release: () => Promise<void>
  if (sheets) {
    const { google } = await import('googleapis')
    const project = process.env.GOOGLE_DATASTORE_LOCK_PROJECT_ID
    if (!project)
      throw new StoreBusyError(
        'Sheetsへの書込には GOOGLE_DATASTORE_LOCK_PROJECT_ID の設定が必要です'
      )
    const auth = new google.auth.GoogleAuth({
      credentials: {
        client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
        private_key: process.env.GOOGLE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
      },
      scopes: ['https://www.googleapis.com/auth/datastore'],
    })
    const firestore = google.firestore({ version: 'v1', auth })
    const parent = `projects/${project}/databases/(default)/documents`
    release = await acquireFirestoreLock(
      firestore.projects.databases.documents as unknown as FirestoreDocuments,
      parent,
      owner,
    )
  } else {
    release = await acquireLocalLock(owner)
  }
  try {
    return await context.run(true, work)
  } finally {
    await release()
  }
}
