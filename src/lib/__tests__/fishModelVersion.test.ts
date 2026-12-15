import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { beforeEach, describe, expect, it } from 'vitest'
import { CollectionStore } from '../fish/collectionStore'
import { MODEL_URL, MODEL_VERSION } from '../fish/classify'

const photo = () => new Blob([new Uint8Array(100).fill(1)], { type: 'image/jpeg' })

describe('判定モデルの版を記録に残す（#213）', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory()
  })

  it('モデルのファイル名と版がそろっている', () => {
    expect(MODEL_URL).toBe(`/models/fish/${MODEL_VERSION}.onnx`)
  })

  it('版を渡した記録は、版を保存して読み出せる', async () => {
    const store = new CollectionStore()
    const saved = await store.add({ speciesId: 0, source: 'ai', topProbability: 0.8, photo: photo(), modelVersion: MODEL_VERSION })
    expect(saved.modelVersion).toBe(MODEL_VERSION)
    const [read] = await store.list()
    expect(read.modelVersion).toBe(MODEL_VERSION)
  })

  it('版を渡さない記録（判定の結果が無い・古い記録）には、項目を作らない', async () => {
    const store = new CollectionStore()
    await store.add({ speciesId: null, source: 'manual', topProbability: 0, photo: photo() })
    const [read] = await store.list()
    expect('modelVersion' in read).toBe(false)
  })
})
