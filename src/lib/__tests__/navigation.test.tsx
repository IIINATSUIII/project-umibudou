/**
 * メニューの出し分け（#127 のレビュー指摘：UI刷新で役職ごとの出し分けを消さない）。
 * 上部メニュー（Navigation）と左メニュー（AppShell）が、同じ判定で項目を出すことを確かめる。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { BUILTIN_ROLE_PRESETS, type PermissionKey } from '@/lib/permissions'
import { canCreateReservation, visibleNavItems } from '@/lib/navigation'
import type { AuthUser } from '@/lib/authContext'

const auth = vi.hoisted(() => ({ user: undefined as unknown, pathname: '/dashboard' }))

vi.mock('@/lib/authContext', () => ({
  useAuthUser: () => auth.user,
  useAuthRefresh: () => async () => undefined,
}))
vi.mock('next/navigation', () => ({
  usePathname: () => auth.pathname,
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
  auth.pathname = '/dashboard'
})

/** 描画したHTMLから、今いる画面として強調されたリンク（aria-current="page"）の href を取り出す */
const currentHrefs = (html: string) =>
  (html.match(/<a [^>]*>/g) ?? [])
    .filter((tag) => tag.includes('aria-current="page"'))
    .map((tag) => tag.match(/href="([^"]+)"/)?.[1])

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
  it('AppShell：受付待ちの人数は問診を閲覧できる役職の両メニューに表示する', () => {
    auth.user = userWith(['questionnaires.read'])
    const readable = renderToStaticMarkup(<AppShell checkinCount={3}>本文</AppShell>)
    expect(readable.match(/受付待ち 3人/g)).toHaveLength(2)

    auth.user = userWith(['roster.write'])
    const unreadable = renderToStaticMarkup(<AppShell checkinCount={3}>本文</AppShell>)
    expect(unreadable).toContain('href="/questionnaire/scan"')
    expect(unreadable).not.toContain('受付待ち 3人')
  })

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

  it('Navigation：オーナーには、スタッフ・役職のリンクを出す', () => {
    auth.user = userWith([...preset('role_owner').permissions], { role: 'admin' })

    expect(renderToStaticMarkup(<Navigation />)).toContain('href="/staff"')
  })

  it.each([
    ['/questionnaires/abc', '/questionnaires'],
    ['/questionnaires', '/questionnaires'],
    ['/questionnaire/scan', '/questionnaire/scan'],
    ['/reservations/new', '/reservations'],
  ])('今いる画面が %s のとき、%s だけを強調する（問診票とQR受付を取り違えない）', (pathname, expected) => {
    auth.user = userWith([...preset('role_owner').permissions], { role: 'admin' })
    auth.pathname = pathname

    const html = renderToStaticMarkup(<Navigation />)

    for (const page of [html, renderToStaticMarkup(<AppShell>本文</AppShell>)]) {
      const header = page.match(/<header[^>]*sticky top-0[^>]*>.*?<\/header>/)?.[0] ?? ''
      expect(currentHrefs(header)).toEqual([expected])
      expect(page).not.toContain('fixed bottom-0')
    }
  })

  it('別のパスが同じ文字列で始まっても予約管理を強調しない', () => {
    auth.user = userWith([...preset('role_owner').permissions], { role: 'admin' })
    auth.pathname = '/reservations-archive'

    expect(currentHrefs(renderToStaticMarkup(<Navigation />))).toEqual([])
    expect(currentHrefs(renderToStaticMarkup(<AppShell>本文</AppShell>))).toEqual([])
  })

  it('AppShell：左メニューは閉じたダイアログとして描画し、開閉ボタンと関連づける', () => {
    auth.user = userWith([...preset('role_staff').permissions])

    const html = renderToStaticMarkup(<AppShell>本文</AppShell>)
    const drawer = html.match(/<dialog[^>]*id="app-navigation-drawer"[^>]*>/)?.[0] ?? ''

    expect(drawer).toContain('id="app-navigation-drawer"')
    expect(drawer).not.toMatch(/\sopen(?:[=>\s])/)
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).toContain('aria-controls="app-navigation-drawer"')
  })
})
