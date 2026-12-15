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
/** ロックが空くのを待つ時間（テストでは STORE_LOCK_WAIT_MS で短くする） */
function acquireTimeoutMs(): number {
  const configured = Number(process.env.STORE_LOCK_WAIT_MS)
  return Number.isFinite(configured) && configured > 0 ? configured : 10_000
}

export function lockLeaseMs(): number {
  const configured = Number(process.env.STORE_LOCK_LEASE_MS)
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_LOCK_LEASE_MS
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
      if (errorCode(err) === 404) return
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
        // 名前を変えてから消す。同時に引き継ごうとしたプロセスのうち1つだけが成功する
        const stale = `${lockPath}.stale-${randomUUID()}`
        try {
          await fs.rename(lockPath, stale)
          await fs.rm(stale, { recursive: true, force: true })
          console.warn('[storeLock] 期限切れのローカル書き込みロックを引き継ぎました')
        } catch (renameError) {
          if ((renameError as NodeJS.ErrnoException).code !== 'ENOENT') throw renameError
        }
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
