import { describe, expect, it } from 'vitest'
import { FALLBACK_APP_ORIGIN, resolveAppOrigin, resolveAppUrl } from '@/lib/appBaseUrl'

describe('resolveAppOrigin / resolveAppUrl — 案内用 URL のオリジン決定', () => {
  it('APP_BASE_URL が正しければ、リクエスト元（プレビュー環境など）より優先する', () => {
    expect(resolveAppOrigin('https://preview-abc.vercel.app/api/auth/staff', 'https://umibudou.example.com')).toBe(
      'https://umibudou.example.com',
    )
  })

  it('APP_BASE_URL の末尾スラッシュ・パス・前後の空白は無視してオリジンだけ使う', () => {
    expect(resolveAppOrigin('http://localhost/x', '  https://umibudou.example.com/some/path/  ')).toBe(
      'https://umibudou.example.com',
    )
  })

  it('APP_BASE_URL が未設定・空・不正・http(s) 以外なら、リクエスト元のオリジンを使う', () => {
    const req = 'https://project-umibudou-mu.vercel.app/api/auth/staff'
    for (const configured of [undefined, null, '', '   ', 'not a url', 'javascript:alert(1)', 'ftp://example.com']) {
      expect(resolveAppOrigin(req, configured)).toBe('https://project-umibudou-mu.vercel.app')
    }
  })

  it('どちらも使えなければ開発用の既定オリジンを返す', () => {
    expect(resolveAppOrigin('', '')).toBe(FALLBACK_APP_ORIGIN)
    expect(resolveAppOrigin(null, 'bad')).toBe(FALLBACK_APP_ORIGIN)
  })

  it('パスとクエリを付けた完全な URL を返す', () => {
    expect(resolveAppUrl('/login?mode=register', 'http://localhost:3030/api/auth/staff', 'https://umibudou.example.com/')).toBe(
      'https://umibudou.example.com/login?mode=register',
    )
    expect(resolveAppUrl('/login', 'http://127.0.0.1:3030/api/auth/staff', '')).toBe('http://127.0.0.1:3030/login')
  })
})
