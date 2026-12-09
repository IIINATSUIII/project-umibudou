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
    expect(startNextBlock).toContain('replaceForm(BLANK)')
    expect(startNextBlock).toContain("setActiveDraftCode('')")
    expect(startNextBlock).toContain('setSavedDraft(null)')
    expect(startNextBlock).toContain("setResumeCodeInput('')")
    expect(startNextBlock).toContain("setStep('intro')")
  })

  it('フォームの初期化と復元で住所検索を破棄する', () => {
    expect(PAGE_SOURCE).toMatch(/function replaceForm\([^\n]+\) \{\s+cancelPostalLookup\(\)\s+setForm\(nextForm\)/)
    expect(PAGE_SOURCE).toContain('replaceForm({ ...BLANK, ...(data.form as Partial<FormData>) })')
  })

  it('交代用問診では全入力画面で一時保存を表示しない', () => {
    const saveActions = PAGE_SOURCE.match(/onSaveDraft=\{[^}]*handleSaveDraft[^}]*\}/g) ?? []
    expect(saveActions).toEqual(Array(5).fill('onSaveDraft={isReplacementUrl ? undefined : handleSaveDraft}'))
    expect(PAGE_SOURCE).toContain('if (!onSaveDraft) return null')
  })

  it('受付QRが失効済みの問診も、保存成功時はコードを表示せず完了画面へ進む', () => {
    const submitBlock = PAGE_SOURCE.match(/async function handleSubmit\(\) \{[\s\S]*?\n  \}/)?.[0] ?? ''
    expect(submitBlock).toContain("setQrToken(Date.parse(data.qrExpiresAt) > Date.now() ? data.qrToken : '')")
    expect(submitBlock).not.toContain('Date.parse(data.qrExpiresAt) <= Date.now()')
    expect(submitBlock).toContain("setStep('done')")
    expect(PAGE_SOURCE).toContain('受付QRの有効期限が切れています。受付スタッフにお申し出ください。')
  })

  it('別タブで保留IDが消えたら、同じ交代票の完了資格だけを確認する', () => {
    expect(PAGE_SOURCE).toContain('!pendingSubmissions.some(({ id }) => id === resumeOnlySubmissionId)')
    expect(PAGE_SOURCE).toContain('setAccessRecheck(replacementResume)')
    expect(PAGE_SOURCE).toContain('storedCompletedIds.filter((submissionId) => submissionId === recheckSubmissionId)')
    expect(PAGE_SOURCE).toContain('const pendingIds = recheckSubmissionId ? []')
    const submitBlock = PAGE_SOURCE.match(/async function handleSubmit\(\) \{[\s\S]*?\n  \}/)?.[0] ?? ''
    expect(submitBlock).toMatch(/rememberCompletedSubmission\(activeSubmissionId\)[\s\S]*if \(!isReplacementUrl \|\| replacementCompletionStored\) \{[\s\S]*writePendingSubmissions\(pendingStorageKey, remainingPending\)/)
  })

  it('交代票の完了画面には他の保留票への再送を表示しない', () => {
    const doneBlock = PAGE_SOURCE.slice(PAGE_SOURCE.indexOf("step === 'done' && ("))
    expect(doneBlock).toContain('!isReplacementUrl && pendingSubmissions.length > 0')
  })

  it('完了画面の名義は再入力した氏名ではなくサーバーの保存済み氏名を使う', () => {
    const submitBlock = PAGE_SOURCE.match(/async function handleSubmit\(\) \{[\s\S]*?\n  \}/)?.[0] ?? ''
    expect(submitBlock).toContain('setForm((prev) => ({ ...prev, ...submittedName(data) }))')
    expect(submitBlock).toContain("setStep('done')")
  })
})
