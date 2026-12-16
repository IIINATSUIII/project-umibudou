import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  consumePublicQuota,
  containsUrlLikeText,
  rateLimitKey,
  resetPublicRateLimits,
} from '@/lib/publicRateLimit'

const HOUR = 60 * 60 * 1000
const T0 = Math.floor(1_800_000_000_000 / HOUR) * HOUR

beforeEach(() => vi.stubEnv('PUBLIC_RATE_LIMIT_IN_TESTS', 'true'))
afterEach(() => {
  resetPublicRateLimits()
  vi.unstubAllEnvs()
})

describe('公開APIの回数制限（メモリ）', () => {
  const rule = { limit: 3, windowMs: HOUR }

  it('上限までは通し、超えたら拒否し、次の時間枠で戻る', async () => {
    for (let i = 0; i < 3; i++) expect(await consumePublicQuota([{ key: 'k', rule }], T0 + i)).toBe(false)
    expect(await consumePublicQuota([{ key: 'k', rule }], T0 + 10)).toBe(true)
    expect(await consumePublicQuota([{ key: 'k', rule }], T0 + HOUR)).toBe(false)
  })

  it('規則のどれかが上限なら拒否する', async () => {
    const global = { key: 'global', rule: { limit: 1, windowMs: HOUR } }
    expect(await consumePublicQuota([{ key: 'a', rule }, global], T0)).toBe(false)
    expect(await consumePublicQuota([{ key: 'b', rule }, global], T0)).toBe(true)
  })

  it('メールアドレスなどはハッシュにして保存し、大文字小文字・前後の空白を区別しない', () => {
    const key = rateLimitKey('receipt-recipient', ' Taro@Example.com ')
    expect(key).not.toContain('taro')
    expect(key).toBe(rateLimitKey('receipt-recipient', 'taro@example.com'))
  })
})

describe('氏名のURL判定', () => {
  it.each(['https://evil.example', 'www.example.com', '当選しました example.com へ', 'ｈｔｔｐｓ：／／ｅｖｉｌ', 'bit.ly/abc', 'sale.shop', 'mail@evil'])('%s はURLとみなす', (value) => {
    expect(containsUrlLikeText(value)).toBe(true)
  })
  it.each(['山田 太郎', 'Taro Yamada', 'ヤマダ タロウ', "O'Brien", 'S. Tanaka', 'Taro Yamada Jr.'])('%s は通す', (value) => {
    expect(containsUrlLikeText(value)).toBe(false)
  })
})

describe('マイグレーション未適用のとき', () => {
  it('PostgreSQL にテーブルがなくても受付を止めず、メモリで数える', async () => {
    vi.resetModules()
    vi.doMock('@/lib/db', () => ({
      query: vi.fn().mockRejectedValue(Object.assign(new Error('relation "public_rate_limits" does not exist'), { code: '42P01' })),
    }))
    vi.stubEnv('DATA_STORE', 'postgres')
    vi.stubEnv('PUBLIC_RATE_LIMIT_IN_TESTS', 'true')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const fresh = await import('@/lib/publicRateLimit')
      const rule = { limit: 2, windowMs: HOUR }
      expect(await fresh.consumePublicQuota([{ key: 'm', rule }], T0)).toBe(false)
      expect(await fresh.consumePublicQuota([{ key: 'm', rule }], T0)).toBe(false)
      expect(await fresh.consumePublicQuota([{ key: 'm', rule }], T0)).toBe(true)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0][0])).toContain('db:migrate')
    } finally {
      warn.mockRestore()
      vi.doUnmock('@/lib/db')
    }
  })

  it('テーブルがない以外のDBエラーは、そのまま伝える', async () => {
    vi.resetModules()
    vi.doMock('@/lib/db', () => ({ query: vi.fn().mockRejectedValue(Object.assign(new Error('down'), { code: 'ECONNREFUSED' })) }))
    vi.stubEnv('DATA_STORE', 'postgres')
    vi.stubEnv('PUBLIC_RATE_LIMIT_IN_TESTS', 'true')
    try {
      const fresh = await import('@/lib/publicRateLimit')
      await expect(fresh.consumePublicQuota([{ key: 'x', rule: { limit: 1, windowMs: HOUR } }], T0)).rejects.toThrow('down')
    } finally {
      vi.doUnmock('@/lib/db')
    }
  })
})
