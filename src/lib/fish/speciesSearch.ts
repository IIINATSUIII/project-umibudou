/**
 * 魚の名前での絞り込み（手動で魚を選ぶときに、200種から探しやすくする）。
 * ひらがな・カタカナ・全角半角・大文字小文字・空白の違いを吸収し、和名と学名のどちらでも探せる。
 */
import type { FishSpecies } from './classify'

/** 比べやすい形にそろえる（NFKC・ひらがな→カタカナ・小文字・空白なし） */
export function normalizeForSearch(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[ぁ-ゖ]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0x60))
    .toLowerCase()
    .replace(/\s+/g, '')
}

/** 名前（和名・学名）に検索語を含む魚だけを返す。検索語が空ならすべて返す。並び順は保つ */
export function filterSpecies<T extends Pick<FishSpecies, 'ja' | 'scientific'>>(species: readonly T[], query: string): T[] {
  const needle = normalizeForSearch(query)
  if (!needle) return [...species]
  return species.filter((item) =>
    normalizeForSearch(item.ja).includes(needle) || normalizeForSearch(item.scientific).includes(needle))
}
