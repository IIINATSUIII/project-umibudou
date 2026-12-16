import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { CollectionStore } from '../fish/collectionStore'

const photo = (bytes = 100) => new Blob([new Uint8Array(bytes).fill(1)], { type: 'image/jpeg' })

describe('エサの数のまとめ保存', () => {
  it('複数の魚のエサの数を1回でまとめて増やし、存在しない記録は飛ばす', async () => {
    const store = new CollectionStore(new IDBFactory())
    try {
      const a = await store.add({ speciesId: 1, source: 'ai', topProbability: 0.9, photo: photo(10) })
      const b = await store.add({ speciesId: 2, source: 'ai', topProbability: 0.9, photo: photo(10) })
      await store.addFed(a.id, 2)
      await store.addFedMany(new Map([[a.id, 3], [b.id, 5], ['missing', 4], ['zero', 0]]))
      const fed = Object.fromEntries((await store.list()).map((entry) => [entry.id, entry.fed]))
      expect(fed).toEqual({ [a.id]: 5, [b.id]: 5 })
      expect(await store.count()).toBe(2)
      await store.addFedMany(new Map())
    } finally {
      await store.close()
    }
  })
})
