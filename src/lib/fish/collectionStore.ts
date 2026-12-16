/**
 * コレクションの保存先: その端末のブラウザの中（IndexedDB）。サーバーには送らない。
 * テストでは、IDBFactory を差し替えて使う（fake-indexeddb）。
 */
import {
  COLLECTION_MESSAGES,
  CollectionError,
  isSpeciesId,
  validateNewEntry,
  type CollectionEntry,
} from './collection'

const DB_NAME = 'okidive-fish-collection'
const DB_VERSION = 1
const STORE = 'entries'

export type NewEntryInput = Pick<CollectionEntry, 'speciesId' | 'source' | 'topProbability' | 'photo' | 'modelVersion'> & { sprite?: Blob | null }

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('保存先の操作に失敗しました'))
  })
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('保存に失敗しました'))
    tx.onabort = () => reject(tx.error ?? new Error('保存が中断されました'))
  })
}

/** 記録の id。crypto.randomUUID が無い環境（古い Node など）では、時刻と乱数で作る */
export function newId(): string {
  const random = globalThis.crypto?.randomUUID?.()
  return random ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export class CollectionStore {
  private db: Promise<IDBDatabase> | null = null

  constructor(private readonly factory: IDBFactory = indexedDB) {}

  private open(): Promise<IDBDatabase> {
    if (this.db) return this.db
    const req = this.factory.open(DB_NAME, DB_VERSION)
    const opening: Promise<IDBDatabase> = new Promise<IDBDatabase>((resolve, reject) => {
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' })
      }
      req.onsuccess = () => {
        const db = req.result
        // ブロックや画面の終了で不要になった接続を閉じ、待機中の操作も終える。
        if (this.db !== opening) {
          db.close()
          reject(new DOMException('コレクションの読み込みを中断しました。', 'AbortError'))
          return
        }
        // 別のタブが新しい版で開こうとしたら、こちらの接続を閉じて更新を止めない。次の操作で開き直す。
        db.onversionchange = () => {
          db.close()
          if (this.db === opening) this.db = null
        }
        // ブラウザが接続を閉じた（容量不足・データ消去など）ときも、次の操作で開き直す
        db.onclose = () => {
          if (this.db === opening) this.db = null
        }
        resolve(db)
      }
      req.onerror = () => {
        if (this.db === opening) this.db = null
        // ほかのタブで新しい版に更新された後は、古い画面のままでは開けない。英語のエラー文をそのまま見せない
        reject(req.error?.name === 'VersionError'
          ? new Error('コレクションが新しい形式に更新されました。ページを読み込み直してください。')
          : req.error ?? new Error('この端末では、コレクションを保存できません'))
      }
      // ほかのタブが古い版の接続を持っているとき。以前はここで失敗したままになり、ページを読み直すまで保存できなかった
      req.onblocked = () => {
        if (this.db === opening) this.db = null
        reject(new Error('コレクションを開けませんでした。ほかのタブを閉じてください。'))
      }
    })
    this.db = opening
    return opening
  }

  /**
   * トランザクションを始める。開いた直後にほかのタブの版更新などで接続が閉じられていたら（InvalidStateError）、
   * 1回だけ開き直して始め直す。
   */
  private async transaction(mode: IDBTransactionMode = 'readonly'): Promise<IDBTransaction> {
    const opening = this.open()
    const db = await opening
    try {
      return db.transaction(STORE, mode)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'InvalidStateError')) throw error
      if (this.db === opening) this.db = null
      return (await this.open()).transaction(STORE, mode)
    }
  }

  async list(): Promise<CollectionEntry[]> {
    return request<CollectionEntry[]>((await this.transaction()).objectStore(STORE).getAll())
  }

  async count(): Promise<number> {
    return request((await this.transaction()).objectStore(STORE).count())
  }

  /**
   * 1件追加する。上限・種類・写真の大きさを確かめてから保存し、できた記録を返す。
   * 件数の確認と追加は同じトランザクションで行う（二重押しや複数タブで、上限を超えて保存しないため）。
   */
  async add(input: NewEntryInput): Promise<CollectionEntry> {
    // 種類・写真の確認は、件数を数える前に済ませる
    validateNewEntry(input, 0)
    const entry: CollectionEntry = {
      id: newId(),
      createdAt: Date.now(),
      speciesId: input.speciesId,
      source: input.source,
      topProbability: input.topProbability,
      photo: input.photo,
      ...(input.sprite !== undefined ? { sprite: input.sprite } : {}),
      ...(input.modelVersion ? { modelVersion: input.modelVersion } : {}),
    }
    const tx = await this.transaction('readwrite')
    const completion = done(tx)
    try {
      const store = tx.objectStore(STORE)
      validateNewEntry(input, await request(store.count()))
      store.add(entry)
    } catch (error) {
      try { tx.abort() } catch { /* すでに終わっている */ }
      await completion.catch(() => undefined)
      throw error
    }
    try {
      await completion
    } catch (error) {
      // 端末の空き容量が足りないとき
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        throw new CollectionError('PHOTO_TOO_LARGE', '端末の空き容量が足りず、保存できませんでした。')
      }
      throw error
    }
    return entry
  }

  /** 切り抜き(sprite)だけを、あとから付ける（古い記録に、水槽用の画像を作り足すとき）。記録がなければ何もしない。 */
  async setSprite(id: string, sprite: Blob | null): Promise<void> {
    const tx = await this.transaction('readwrite')
    const store = tx.objectStore(STORE)
    const current = await request<CollectionEntry | undefined>(store.get(id))
    if (current) store.put({ ...current, sprite })
    await done(tx)
  }

  /**
   * 魚の種類を直す（誤った判定や「わからない」で保存した記録を、あとから正しい魚にする）。
   * 自分で選び直した記録になる（source: 'manual'）。写真・切り抜き・育てた成長（fed）はそのまま残す。
   * 元の判定の確率（topProbability）は別の魚のものなので 0 にする（水槽での姿を選び直すとき、
   * 切り抜きが「疑わしい」と出やすくならないように）。
   * 記録がなければ何もしない。
   */
  async setSpecies(id: string, speciesId: number | null): Promise<void> {
    if (speciesId !== null && !isSpeciesId(speciesId)) {
      throw new CollectionError('INVALID_SPECIES', COLLECTION_MESSAGES.INVALID_SPECIES)
    }
    const db = await this.open()
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const current = await request<CollectionEntry | undefined>(store.get(id))
    if (current) store.put({ ...current, speciesId, source: 'manual', topProbability: 0 })
    await done(tx)
  }

  /** 水槽で食べたエサの数を、増やす。記録が無ければ（削除された後など）何もしない。 */
  async addFed(id: string, amount = 1): Promise<void> {
    const tx = await this.transaction('readwrite')
    const store = tx.objectStore(STORE)
    const current = await request<CollectionEntry | undefined>(store.get(id))
    if (current) store.put({ ...current, fed: (current.fed ?? 0) + amount })
    await done(tx)
  }

  /**
   * 複数の魚の、食べたエサの数をまとめて増やす（1回の書き込みで済ませる）。
   * エサを1つ食べるたびに写真ごと記録を書き直すと、スマホでは書き込みが多くなるため、水槽はこれで数秒ごとにまとめて保存する。
   * 記録が無い魚（削除された後など）は飛ばす。
   */
  async addFedMany(amounts: ReadonlyMap<string, number>): Promise<void> {
    if (amounts.size === 0) return
    const db = await this.open()
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    for (const [id, amount] of amounts) {
      if (!(amount > 0)) continue
      const current = await request<CollectionEntry | undefined>(store.get(id))
      if (current) store.put({ ...current, fed: (current.fed ?? 0) + amount })
    }
    await done(tx)
  }

  async remove(id: string): Promise<void> {
    const tx = await this.transaction('readwrite')
    tx.objectStore(STORE).delete(id)
    await done(tx)
  }

  async clear(): Promise<void> {
    const tx = await this.transaction('readwrite')
    tx.objectStore(STORE).clear()
    await done(tx)
  }

  /** 開いている接続を閉じる（テストの後始末用）。 */
  async close(): Promise<void> {
    const opening = this.db
    if (!opening) return
    // 先に外してから閉じる（閉じている途中の接続を、ほかの操作が使わないように）
    this.db = null
    const db = await opening.catch(() => null)
    db?.close()
  }
}

/** ブラウザで、IndexedDB が使えるか（プライベートモードなどで、使えないことがある）。 */
export function isCollectionSupported(): boolean {
  return typeof indexedDB !== 'undefined'
}

/**
 * ブラウザに「このデータは消さないで」とお願いする（容量が足りなくなったときに、勝手に消されにくくなる）。
 * 認められなくても、保存は続ける。
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false
  } catch {
    return false
  }
}
