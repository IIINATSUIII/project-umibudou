import { describe, expect, it } from 'vitest'
import { filterSpecies, normalizeForSearch } from '../fish/speciesSearch'
import { SPECIES } from '../fish/classify'

describe('魚の名前での絞り込み', () => {
  it('ひらがな・全角半角・空白・大文字小文字の違いを吸収する', () => {
    expect(normalizeForSearch('くまのみ')).toBe('クマノミ')
    expect(normalizeForSearch(' Amphiprion ＦＲＥＮＡＴＵＳ ')).toBe('amphiprionfrenatus')
  })

  it('和名（ひらがなで入力しても）と学名で探せる', () => {
    const byKana = filterSpecies(SPECIES, 'くまのみ')
    expect(byKana.length).toBeGreaterThan(0)
    expect(byKana.every((species) => species.ja.includes('クマノミ'))).toBe(true)
    const first = SPECIES[0]
    expect(filterSpecies(SPECIES, first.scientific.toUpperCase()).map((s) => s.id)).toContain(first.id)
  })

  it('検索語が空ならすべて、合わなければ0件。並び順は変えない', () => {
    expect(filterSpecies(SPECIES, '  ')).toHaveLength(SPECIES.length)
    expect(filterSpecies(SPECIES, 'zzzz存在しない')).toHaveLength(0)
    const ids = filterSpecies(SPECIES, 'ダイ').map((s) => s.id)
    expect(ids).toEqual([...ids].sort((a, b) => a - b))
  })
})
