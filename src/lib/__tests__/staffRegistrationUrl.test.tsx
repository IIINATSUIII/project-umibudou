import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import StaffRegistrationUrlCard from '@/components/StaffRegistrationUrlCard'
import {
  resolveLoginMode,
  STAFF_REGISTER_LOGIN_PATH,
} from '@/lib/staffLoginDestination'

describe('resolveLoginMode / StaffRegistrationUrlCard — スタッフ登録用 URL 共有（#183）', () => {
  it('mode=register クエリがあるときだけアカウント作成モードを返す', () => {
    expect(resolveLoginMode('?mode=register')).toBe('register')
    expect(resolveLoginMode('?next=%2Fdashboard&mode=register')).toBe('register')
    expect(resolveLoginMode('?mode=login')).toBe('login')
    expect(resolveLoginMode('?mode=other')).toBe('login')
    expect(resolveLoginMode('')).toBe('login')
    expect(resolveLoginMode(null)).toBe('login')
  })

  it('StaffRegistrationUrlCard がサーバーから受け取った登録用 URL の読み取り専用欄とコピーボタンを描画する', () => {
    const html = renderToStaticMarkup(
      <StaffRegistrationUrlCard url="https://project-umibudou-mu.vercel.app/login?mode=register" />,
    )

    expect(html).toContain('スタッフ登録用 URL')
    expect(html).toContain('value="https://project-umibudou-mu.vercel.app/login?mode=register"')
    expect(html).toMatch(/\breadonly=""/i)
    expect(html).toContain('URL をコピー')
    expect(html).not.toMatch(/<button[^>]*\sdisabled=""/)
  })

  it('読み込み中は URL 欄を空にしてコピーボタンを押せなくする（相対パスをコピーさせない）', () => {
    const html = renderToStaticMarkup(<StaffRegistrationUrlCard url={undefined} />)

    expect(html).toContain('value=""')
    expect(html).toContain('placeholder="読み込み中…"')
    expect(html).not.toContain(STAFF_REGISTER_LOGIN_PATH)
    expect(html).toMatch(/<button[^>]*\sdisabled=""/)
  })

  it('URL を取得できなかったときは案内を出し、コピーボタンを押せなくする', () => {
    const html = renderToStaticMarkup(<StaffRegistrationUrlCard url={null} />)

    expect(html).toContain('value=""')
    expect(html).toContain('スタッフ登録用 URL を取得できませんでした')
    expect(html).toMatch(/<button[^>]*\sdisabled=""/)
  })
})
