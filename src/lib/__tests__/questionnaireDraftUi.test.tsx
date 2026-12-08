/**
 * 公開問診票UIの一時保存・復元・共有端末保護契約テスト（Issue #163）。
 * 開始時の消失注意・再開コード欄・ブラウザー永続ストレージへの非書き込み・次参加者リセットを検証する。
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const PAGE_SOURCE = readFileSync(
  path.resolve(process.cwd(), 'src/app/questionnaire/[id]/page.tsx'),
  'utf8',
)

describe('公開問診票UIの一時保存・復元契約（Issue #163）', () => {
  it('開始画面に未保存時の消失注意文と再開コード入力欄のラベル関連付けがある', () => {
    expect(PAGE_SOURCE).toContain('一時保存せずにページを閉じたり再読み込みすると、入力中の内容は消えます')
    expect(PAGE_SOURCE).toContain('htmlFor="draft-resume-code"')
    expect(PAGE_SOURCE).toContain('id="draft-resume-code"')
    expect(PAGE_SOURCE).toContain('共有URLだけでは復元されません')
  })

  it('一時保存・破棄操作がサーバーAPIのみを使い、回答や再開コードをブラウザ永続ストレージに書かない', () => {
    expect(PAGE_SOURCE).toContain("fetch('/api/public/questionnaires/draft'")
    expect(PAGE_SOURCE).toContain('一時保存して中断')
    expect(PAGE_SOURCE).toContain('一時保存を破棄する')

    // localStorage / sessionStorage への書き込み箇所に form・resumeCode・activeDraftCode・savedDraft が含まれないこと
    const storageWrites = PAGE_SOURCE.match(/(?:localStorage|sessionStorage)\.setItem\([^)]*\)/g) ?? []
    expect(storageWrites.length).toBeGreaterThan(0)
    for (const writeCall of storageWrites) {
      expect(writeCall).not.toMatch(/form|resumeCode|activeDraftCode|savedDraft/i)
    }
  })

  it('次の参加者開始時にフォームと下書き状態をすべて初期化する', () => {
    const startNextBlock = PAGE_SOURCE.match(/function startNextParticipant\(\) \{[\s\S]*?\n  \}/)?.[0] ?? ''
    expect(startNextBlock).toContain('setForm(BLANK)')
    expect(startNextBlock).toContain("setActiveDraftCode('')")
    expect(startNextBlock).toContain('setSavedDraft(null)')
    expect(startNextBlock).toContain("setResumeCodeInput('')")
    expect(startNextBlock).toContain("setStep('intro')")
  })
})
