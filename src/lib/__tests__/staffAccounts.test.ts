import { describe, expect, it } from 'vitest'
import { hashStaffPassword, validateStaffPassword, verifyStaffPassword } from '../staffAccounts'

describe('スタッフのパスワード保護', () => {
  it('新しいパスワードは12文字未満を拒否し、scryptハッシュを保存する', async () => {
    expect(validateStaffPassword('12345678901')).toBe(false)
    expect(validateStaffPassword('123456789012')).toBe(true)
    const password = 'correct horse battery staple'
    const encoded = await hashStaffPassword(password)
    expect(encoded).toMatch(/^scrypt\$/)
    expect(encoded).not.toContain(password)
    expect(await verifyStaffPassword(password, encoded)).toBe(true)
    expect(await verifyStaffPassword('wrong password 123', encoded)).toBe(false)
  })

  it('壊れたハッシュ形式を認証成功として扱わない', async () => {
    await expect(hashStaffPassword('1234')).rejects.toThrow()
    expect(await verifyStaffPassword('correct horse battery staple', 'plain-text-password')).toBe(false)
    expect(await verifyStaffPassword('correct horse battery staple', 'scrypt$1$1$1$bad$bad')).toBe(false)
  })

  it('以前の基準（5文字以上）で作られた既存アカウントは、ログインで照合できる', async () => {
    const legacy = await hashStaffPassword('short', 5)
    expect(await verifyStaffPassword('short', legacy)).toBe(true)
    await expect(hashStaffPassword('short')).rejects.toThrow()
    await expect(hashStaffPassword('1234', 5)).rejects.toThrow()
  })
})
