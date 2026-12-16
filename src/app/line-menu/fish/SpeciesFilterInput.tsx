'use client'

import { useId } from 'react'

/** 魚の一覧を名前で絞り込む入力欄（ひらがな・カタカナ・学名で探せる） */
export default function SpeciesFilterInput({
  value,
  onChange,
  matchCount,
  disabled,
}: {
  value: string
  onChange: (value: string) => void
  matchCount: number
  disabled?: boolean
}) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="block text-xs text-slate-600">名前で絞り込む（ひらがな・カタカナ・学名）</label>
      <input
        id={id}
        type="search"
        inputMode="search"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        placeholder="例：くまのみ"
        aria-describedby={`${id}-count`}
        data-testid="species-filter"
        className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2 py-2 text-base disabled:opacity-60"
      />
      <p id={`${id}-count`} role="status" className="mt-1 text-xs text-slate-500">
        {value.trim() ? `${matchCount}種が見つかりました` : ''}
      </p>
    </div>
  )
}
