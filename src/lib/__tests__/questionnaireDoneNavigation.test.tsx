import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import QuestionnaireDoneNavigation from '@/components/QuestionnaireDoneNavigation'

describe('QuestionnaireDoneNavigation — 問診完了QR画面からの戻り動線', () => {
  it('予約閲覧権限ありのログイン済みスタッフにはホームと予約管理へのリンクを表示する', () => {
    const html = renderToStaticMarkup(
      <QuestionnaireDoneNavigation
        user={{
          email: 'owner@okidive.com',
          role: 'admin',
          permissions: ['reservations.read'],
        }}
      />,
    )

    expect(html).toContain('href="/dashboard"')
    expect(html).toContain('ホームに戻る')
    expect(html).toContain('href="/reservations"')
    expect(html).toContain('予約管理に戻る')
    expect(html).not.toContain('href="/line-menu"')
  })

  it('予約閲覧権限がないログイン済みスタッフにはホームへのリンクのみ表示する', () => {
    const html = renderToStaticMarkup(
      <QuestionnaireDoneNavigation
        user={{
          email: 'staff@okidive.com',
          role: 'staff',
          permissions: ['questionnaires.read'],
        }}
      />,
    )

    expect(html).toContain('href="/dashboard"')
    expect(html).toContain('ホームに戻る')
    expect(html).not.toContain('href="/reservations"')
  })

  it('未ログインのゲストにはスタッフ用リンクを出さず公開メニュー・予約フォームへのリンクを表示する', () => {
    const html = renderToStaticMarkup(<QuestionnaireDoneNavigation user={null} />)

    expect(html).toContain('href="/line-menu"')
    expect(html).toContain('メニューに戻る')
    expect(html).toContain('href="/booking"')
    expect(html).toContain('予約フォームへ')
    expect(html).not.toContain('href="/dashboard"')
    expect(html).not.toContain('href="/reservations"')
  })

  it('認証確認中（undefined）は何も描画しない', () => {
    const html = renderToStaticMarkup(<QuestionnaireDoneNavigation user={undefined} />)
    expect(html).toBe('')
  })
})
