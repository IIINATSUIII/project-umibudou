import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it } from 'vitest'
import { COLLECTION_MESSAGES } from '../fish/collection'
import { CollectionStore } from '../fish/collectionStore'
import { SPECIES } from '../fish/classify'

const photo = (bytes = 100) => new Blob([new Uint8Array(bytes).fill(1)], { type: 'image/jpeg' })

describe('魚の種類の修正と名前での絞り込み', () => {
  it('種類を直しても、写真・切り抜き・育てた成長は残り、自分で選んだ記録になる（元の判定の確率は 0）', async () => {
    const store = new CollectionStore(new IDBFactory())
    try {
      const sprite = new Blob([new Uint8Array([9, 9])], { type: 'image/png' })
      const added = await store.add({ speciesId: null, source: 'ai', topProbability: 0.4, photo: photo(30), sprite })
      await store.addFed(added.id, 7)
      await store.setSpecies(added.id, 3)
      const [entry] = await store.list()
      expect(entry).toMatchObject({ id: added.id, speciesId: 3, source: 'manual', fed: 7, topProbability: 0 })
      expect(entry.photo.size).toBe(30)
      expect(entry.sprite?.size).toBe(2)
      await store.setSpecies(added.id, null)
      expect((await store.list())[0].speciesId).toBeNull()
    } finally {
      await store.close()
    }
  })

  it('存在しない魚の番号には直せず、存在しない記録には何も作らない', async () => {
    const store = new CollectionStore(new IDBFactory())
    try {
      const added = await store.add({ speciesId: 1, source: 'ai', topProbability: 0.9, photo: photo(10) })
      await expect(store.setSpecies(added.id, SPECIES.length)).rejects.toThrow(COLLECTION_MESSAGES.INVALID_SPECIES)
      await store.setSpecies('missing', 2)
      expect(await store.count()).toBe(1)
      expect((await store.list())[0].speciesId).toBe(1)
    } finally {
      await store.close()
    }
  })
})
