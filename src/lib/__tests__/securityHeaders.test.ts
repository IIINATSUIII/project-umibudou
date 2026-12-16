import { describe, expect, it } from 'vitest'
const config = require('../../../next.config.js') as {
  headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]>
  poweredByHeader: boolean
}

describe('セキュリティヘッダー', () => {
  it('すべてのパスに埋め込み禁止・参照元非送信・カメラ以外の権限無効を付ける', async () => {
    const rules = await config.headers()
    const all = rules.find((rule) => rule.source === '/:path*')
    const headers = Object.fromEntries((all?.headers ?? []).map(({ key, value }) => [key, value]))
    expect(headers['Content-Security-Policy']).toContain("frame-ancestors 'none'")
    expect(headers['X-Frame-Options']).toBe('DENY')
    expect(headers['X-Content-Type-Options']).toBe('nosniff')
    expect(headers['Referrer-Policy']).toBe('strict-origin-when-cross-origin')
    expect(headers['Permissions-Policy']).toContain('camera=(self)')
    expect(headers['Permissions-Policy']).toContain('geolocation=()')
    expect(config.poweredByHeader).toBe(false)
  })

  it('おさかな図鑑のモデルの長期キャッシュ設定は残す', async () => {
    const rules = await config.headers()
    expect(rules.find((rule) => rule.source === '/models/fish/:path*')?.headers[0].value).toContain('immutable')
  })
})
