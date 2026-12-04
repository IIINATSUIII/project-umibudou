/**
 * メニューの出し分け（#127 のレビュー指摘：UI刷新で役職ごとの出し分けを消さない）。
 * 上部メニュー（Navigation）と左メニュー（AppShell）が、同じ判定で項目を出すことを確かめる。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { BUILTIN_ROLE_PRESETS, type PermissionKey } from '@/lib/permissions'
import { canCreateReservation, visibleNavItems } from '@/lib/navigation'
import type { AuthUser } from '@/lib/authContext'

const auth = vi.hoisted(() => ({ user: undefined as unknown }))

vi.mock('@/lib/authContext', () => ({
  useAuthUser: () => auth.user,
  useAuthRefresh: () => async () => undefined,
}))
vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: () => undefined }),
}))

import Navigation from '@/components/Navigation'
import AppShell from '@/components/AppShell'

const preset = (id: string) => BUILTIN_ROLE_PRESETS.find((role) => role.id === id)!
const userWith = (permissions: PermissionKey[], extra: Partial<AuthUser> = {}): AuthUser => ({
  email: 'staff@example.com', role: 'staff', permissions, ...extra,
})
const hrefs = (user: Parameters<typeof visibleNavItems>[0]) => visibleNavItems(user).map((item) => item.href)

beforeEach(() => {
  auth.user = undefined
})

describe('visibleNavItems / canCreateReservation', () => {
  it('問診の閲覧だけの役職には、ホーム・問診票・QR受付だけを出し、新規予約の近道も出さない', () => {
    const user = userWith(['questionnaires.read'])
    expect(hrefs(user)).toEqual(['/dashboard', '/questionnaires', '/questionnaire/scan'])
    expect(canCreateReservation(user)).toBe(false)
  })

  it('インストラクター：予約・顧客は閲覧のみなので、予約の作成の近道は出さない。スタッフ管理も出さない', () => {
    const user = userWith([...preset('role_instructor').permissions])
    expect(hrefs(user)).toEqual(['/dashboard', '/reservations', '/customers', '/roster', '/questionnaires', '/questionnaire/scan'])
    expect(canCreateReservation(user)).toBe(false)
  })

  it('スタッフ：通常業務の画面と新規予約の近道を出し、スタッフ管理は出さない', () => {
    const user = userWith([...preset('role_staff').permissions])
    expect(hrefs(user)).not.toContain('/staff')
    expect(hrefs(user)).toContain('/reservations')
    expect(canCreateReservation(user)).toBe(true)
  })

  it('店長（staff.manage）とオーナーには、スタッフ・役職を出す', () => {
    expect(hrefs(userWith([...preset('role_manager').permissions]))).toContain('/staff')
    expect(hrefs(userWith([...preset('role_owner').permissions], { role: 'admin' }))).toContain('/staff')
  })

  it('ログイン情報の読み込み中は、スタッフ・役職だけを隠す。未ログインはホームだけ', () => {
    expect(hrefs(undefined)).toEqual(['/dashboard', '/reservations', '/customers', '/roster', '/questionnaires', '/questionnaire/scan'])
    expect(canCreateReservation(undefined)).toBe(false)
    expect(hrefs(null)).toEqual(['/dashboard'])
  })
})

describe('メニューの表示（Navigation・AppShell）', () => {
  it.each([
    ['Navigation', () => <Navigation />],
    ['AppShell', () => <AppShell title="テスト">本文</AppShell>],
  ])('%s：問診の閲覧だけの役職には、予約・顧客・名簿・スタッフのリンクと新規予約の近道を出さない', (_name, render) => {
    auth.user = userWith(['questionnaires.read'], { roleName: '受付', roleColor: '#123456' })

    const html = renderToStaticMarkup(render())

    expect(html).toContain('href="/questionnaires"')
    expect(html).toContain('href="/questionnaire/scan"')
    for (const href of ['/reservations', '/customers', '/roster', '/staff', '/reservations/new']) {
      expect(html).not.toContain(`href="${href}"`)
    }
    expect(html).toContain('受付')
  })

  it('AppShell：予約を作成できる役職には、新規予約の近道を出す', () => {
    auth.user = userWith([...preset('role_staff').permissions])

    const html = renderToStaticMarkup(<AppShell>本文</AppShell>)

    expect(html).toContain('href="/reservations/new"')
    expect(html).not.toContain('href="/staff"')
  })
})
