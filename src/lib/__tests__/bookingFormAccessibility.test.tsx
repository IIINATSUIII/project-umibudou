/**
 * 公開予約フォーム（Issue #164）のアクセシビリティ・ラベル関連付けテスト。
 * 8項目すべてに一意なIDと htmlFor の関連付けがあり、既存属性・エラー関連付けが維持されることを確かめる。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import BookingPage from '@/app/booking/page'

const EXPECTED_FIELDS = [
  { id: 'booking-diveDate', label: '希望日', tag: 'input', required: true },
  { id: 'booking-timeSlot', label: '希望時間帯', tag: 'select', required: false },
  { id: 'booking-courseId', label: 'コース', tag: 'select', required: true },
  { id: 'booking-guestCount', label: '参加人数', tag: 'select', required: true },
  { id: 'booking-guestName', label: 'お名前', tag: 'input', required: true },
  { id: 'booking-guestPhone', label: '電話番号', tag: 'input', required: true },
  { id: 'booking-guestEmail', label: 'メールアドレス', tag: 'input', required: true },
  { id: 'booking-staffNote', label: 'ご要望', tag: 'textarea', required: false },
] as const

describe('公開予約フォームの8項目のラベル関連付け（Issue #164）', () => {
  it('8項目すべてに一意な id と対応する label[for] があり、表示ラベルと一致する', () => {
    const html = renderToStaticMarkup(<BookingPage />)

    const seenIds = new Set<string>()
    for (const field of EXPECTED_FIELDS) {
      const labelPattern = new RegExp(`<label[^>]*for="${field.id}"[^>]*>([\\s\\S]*?)</label>`, 'g')
      const labelMatches = Array.from(html.matchAll(labelPattern))
      expect(labelMatches, `${field.label} の label[for="${field.id}"] が1件存在すること`).toHaveLength(1)
      expect(labelMatches[0][1]).toContain(field.label)

      const controlPattern = new RegExp(`<${field.tag}[^>]*\\sid="${field.id}"[^>]*>`, 'g')
      const controlMatches = Array.from(html.matchAll(controlPattern))
      expect(controlMatches, `${field.label} の <${field.tag} id="${field.id}"> が1件存在すること`).toHaveLength(1)

      if (field.required) {
        expect(controlMatches[0][0], `${field.label} に required があること`).toMatch(/\srequired(?:[=>\s])/)
      }
      seenIds.add(field.id)
    }

    expect(seenIds.size).toBe(8)
  })

  it('電話番号の補足ヒントが aria-describedby で入力欄に関連付いている', () => {
    const html = renderToStaticMarkup(<BookingPage />)

    expect(html).toContain('id="booking-guestPhone-hint"')
    const phoneInput = html.match(/<input[^>]*\sid="booking-guestPhone"[^>]*>/)?.[0] ?? ''
    expect(phoneInput).toContain('aria-describedby="booking-guestPhone-hint"')
  })

  it('項目エラー・フォームエラーに role="alert" と aria-invalid / aria-describedby / フォーカス復帰が設定されている', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'src/app/booking/page.tsx'), 'utf8')
    expect(source).toContain('id={`${id}-error`} role="alert"')
    expect(source).toContain('id="booking-error" role="alert"')
    expect(source).toContain("'aria-invalid': fieldErrors[name] ? true : undefined")
    expect(source).toContain("fieldErrors[name] && `${id}-error`")
    expect(source).toContain('document.getElementById(focusTarget.current)?.focus()')
  })

  it('希望日の最小値（min）が UTC ではなく日本時間の今日（todayInJapan）で設定される（#190）', () => {
    const source = readFileSync(path.resolve(process.cwd(), 'src/app/booking/page.tsx'), 'utf8')
    expect(source).toContain('if (input) input.min = todayInJapan()')
    expect(source).not.toContain('new Date().toISOString().slice(0, 10)')
  })
})
