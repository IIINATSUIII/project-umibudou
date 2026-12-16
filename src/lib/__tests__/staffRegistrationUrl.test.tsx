import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import StaffRegistrationUrlCard from '@/components/StaffRegistrationUrlCard'
import {
  resolveLoginMode,
  STAFF_REGISTER_LOGIN_PATH,
  staffRegistrationUrl,
} from '@/lib/staffLoginDestination'

describe('staffRegistrationUrl / resolveLoginMode — スタッフ登録用 URL 共有（#183）', () => {
  it('オリジン指定時は /login?mode=register を付けた完全な URL を返す', () => {
    expect(staffRegistrationUrl('https://project-umibudou-mu.vercel.app')).toBe(
      'https://project-umibudou-mu.vercel.app/login?mode=register',
    )
    expect(staffRegistrationUrl('https://project-umibudou-mu.vercel.app/')).toBe(
      'https://project-umibudou-mu.vercel.app/login?mode=register',
    )
  })

  it('オリジン未指定時は相対パス /login?mode=register を返す', () => {
    expect(staffRegistrationUrl()).toBe(STAFF_REGISTER_LOGIN_PATH)
    expect(staffRegistrationUrl('')).toBe(STAFF_REGISTER_LOGIN_PATH)
    expect(staffRegistrationUrl(null)).toBe(STAFF_REGISTER_LOGIN_PATH)
  })

  it('mode=register クエリがあるときだけアカウント作成モードを返す', () => {
    expect(resolveLoginMode('?mode=register')).toBe('register')
    expect(resolveLoginMode('?next=%2Fdashboard&mode=register')).toBe('register')
    expect(resolveLoginMode('?mode=login')).toBe('login')
    expect(resolveLoginMode('?mode=other')).toBe('login')
    expect(resolveLoginMode('')).toBe('login')
    expect(resolveLoginMode(null)).toBe('login')
  })

  it('StaffRegistrationUrlCard が登録用 URL の読み取り専用欄とコピーボタンを描画する', () => {
    const html = renderToStaticMarkup(
      <StaffRegistrationUrlCard origin="https://project-umibudou-mu.vercel.app" />,
    )

    expect(html).toContain('スタッフ登録用 URL')
    expect(html).toContain('value="https://project-umibudou-mu.vercel.app/login?mode=register"')
    expect(html).toMatch(/\breadonly=""/i)
    expect(html).toContain('URL をコピー')
  })
})
