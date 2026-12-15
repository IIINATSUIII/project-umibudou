import { afterEach, describe, expect, it } from 'vitest'
import {
  clearLoginFailures,
  isLoginRateLimited,
  recordLoginFailure,
  resetLoginFailures,
} from '@/lib/loginRateLimit'

const T0 = 1_800_000_000_000
const MINUTE = 60_000

afterEach(() => resetLoginFailures())

describe('ログイン失敗の回数制限', () => {
  it('同じメールアドレスで5回失敗すると、15分が終わるまで拒否する', () => {
    for (let i = 0; i < 4; i++) recordLoginFailure('Staff@Example.com', null, T0 + i)
    expect(isLoginRateLimited('staff@example.com', null, T0 + 10)).toBe(false)
    recordLoginFailure('staff@example.com', null, T0 + 11)
    expect(isLoginRateLimited('staff@example.com', null, T0 + 12)).toBe(true)
    expect(isLoginRateLimited('staff@example.com', null, T0 + 15 * MINUTE + 1)).toBe(false)
  })

  it('存在しないメールアドレスで大量に失敗させても、ほかのスタッフは締め出されない', () => {
    for (let i = 0; i < 10_050; i++) recordLoginFailure(`attacker-${i}@example.com`, null, T0 + 1)
    expect(isLoginRateLimited('owner@example.com', null, T0 + 2)).toBe(false)
  })

  it('記録が満杯でも、新しい失敗は記録され、制限が効く', () => {
    for (let i = 0; i < 10_050; i++) recordLoginFailure(`attacker-${i}@example.com`, null, T0 + 1)
    for (let i = 0; i < 5; i++) recordLoginFailure('target@example.com', null, T0 + 2)
    expect(isLoginRateLimited('target@example.com', null, T0 + 3)).toBe(true)
  })

  it('同じ送信元から多数のアカウントへ失敗が続くと、その送信元を拒否する', () => {
    for (let i = 0; i < 30; i++) recordLoginFailure(`user-${i}@example.com`, '203.0.113.5', T0 + i)
    expect(isLoginRateLimited('new-user@example.com', '203.0.113.5', T0 + 100)).toBe(true)
    expect(isLoginRateLimited('new-user@example.com', '198.51.100.7', T0 + 100)).toBe(false)
  })

  it('ログインに成功するとメールアドレスの記録だけ消し、送信元の記録は残す', () => {
    for (let i = 0; i < 30; i++) recordLoginFailure(`user-${i}@example.com`, '203.0.113.5', T0 + i)
    clearLoginFailures('user-1@example.com')
    expect(isLoginRateLimited('user-1@example.com', '203.0.113.5', T0 + 100)).toBe(true)
    expect(isLoginRateLimited('user-1@example.com', null, T0 + 100)).toBe(false)
  })
})

describe('記録が満杯のときのブロックの扱い', () => {
  it('別のメールアドレスで大量に失敗させても、ブロック中のアドレスの制限は外れない', () => {
    for (let i = 0; i < 5; i++) recordLoginFailure('victim@example.com', null, T0 + i)
    expect(isLoginRateLimited('victim@example.com', null, T0 + 10)).toBe(true)
    for (let i = 0; i < 10_050; i++) recordLoginFailure(`filler-${i}@example.com`, null, T0 + 20)
    expect(isLoginRateLimited('victim@example.com', null, T0 + 30)).toBe(true)
  })
})

describe('送信元IPのまとめ方', () => {
  it('IPv6 は /64 単位にまとめ、IPv4 はそのまま使う', async () => {
    const { normalizeClientAddress } = await import('@/lib/registerRateLimit')
    expect(normalizeClientAddress('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe('2001:db8:1:2::/64')
    expect(normalizeClientAddress('2001:0db8:0001:0002::1')).toBe('2001:db8:1:2::/64')
    expect(normalizeClientAddress('[2001:db8:1:2::ffff]')).toBe('2001:db8:1:2::/64')
    expect(normalizeClientAddress('2001:db8::1')).toBe('2001:db8:0:0::/64')
    expect(normalizeClientAddress('203.0.113.5')).toBe('203.0.113.5')
    expect(normalizeClientAddress('::ffff:203.0.113.5')).toBe('203.0.113.5')
    expect(normalizeClientAddress('')).toBeNull()
  })
})
