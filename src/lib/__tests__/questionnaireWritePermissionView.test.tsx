/**
 * 問診票詳細の書き込み操作は、権限がある役職にだけ出す（#136 のレビュー指摘）。
 * 権限がない役職では、押してから 403 になるボタンを出さず、今の内容と「閲覧のみ」を表示する。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { PermissionKey } from '@/lib/permissions'
import type { QuestionnaireData } from '@/types'

const auth = vi.hoisted(() => ({ permissions: new Set<string>() }))

vi.mock('@/lib/authContext', () => ({
  usePermission: (permission: PermissionKey) => auth.permissions.has(permission),
}))

import StaffQuestionnaireCheck from '@/components/StaffQuestionnaireCheck'
import QuestionnaireIdentityReview from '@/components/QuestionnaireIdentityReview'

const questionnaire = {
  id: 'Q-1', reservationId: 'R-1', lastName: '山田', firstName: '太郎',
  staffReviewStatus: '要対応', staffReviewNotes: '連絡先だけが一致する顧客がいます。',
  doctorClearance: '持参あり', staffCheckStatus: '要対応', staffCheckNote: '耳抜きに不安あり',
} as QuestionnaireData

const READ_ONLY = ['questionnaires.read', 'customers.read']
const FULL = [...READ_ONLY, 'questionnaires.write', 'customers.write']

beforeEach(() => {
  auth.permissions = new Set()
})

describe('スタッフ確認（StaffQuestionnaireCheck）', () => {
  it('問診の更新権限がなければ、保存ボタンを出さず、今の確認内容を表示する', () => {
    auth.permissions = new Set(READ_ONLY)

    const html = renderToStaticMarkup(<StaffQuestionnaireCheck questionnaire={questionnaire} onSaved={() => undefined} />)

    expect(html).not.toContain('確認内容を保存')
    expect(html).not.toContain('<select')
    expect(html).toContain('閲覧のみ')
    expect(html).toContain('持参あり')
    expect(html).toContain('耳抜きに不安あり')
  })

  it('問診の更新権限があれば、編集して保存できる', () => {
    auth.permissions = new Set(FULL)

    const html = renderToStaticMarkup(<StaffQuestionnaireCheck questionnaire={questionnaire} onSaved={() => undefined} />)

    expect(html).toContain('確認内容を保存')
    expect(html).not.toContain('閲覧のみ')
  })
})

describe('本人確認（QuestionnaireIdentityReview）', () => {
  it.each([
    ['問診の更新権限だけ', [...READ_ONLY, 'questionnaires.write']],
    ['顧客の編集権限だけ', [...READ_ONLY, 'customers.write']],
    ['閲覧だけ', READ_ONLY],
  ])('%sでは、反映・新規登録のボタンを出さず、本人確認が必要なことだけを表示する', (_label, permissions) => {
    auth.permissions = new Set(permissions)

    const html = renderToStaticMarkup(<QuestionnaireIdentityReview questionnaire={questionnaire} onUpdated={() => undefined} />)

    expect(html).toContain('連絡先だけが一致する顧客がいます。')
    expect(html).toContain('閲覧のみ')
    expect(html).not.toContain('顧客台帳へ反映')
    expect(html).not.toContain('新規顧客として登録')
  })

  it('問診の更新と顧客の編集の両方の権限があれば、反映・新規登録のボタンを出す', () => {
    auth.permissions = new Set(FULL)

    const html = renderToStaticMarkup(<QuestionnaireIdentityReview questionnaire={questionnaire} onUpdated={() => undefined} />)

    expect(html).toContain('本人確認して顧客台帳へ反映')
    expect(html).toContain('別人のため新規顧客として登録')
    expect(html).not.toContain('閲覧のみ')
  })
})
