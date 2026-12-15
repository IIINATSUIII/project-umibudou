import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AuthUser } from '@/lib/authContext'

const state = vi.hoisted(() => ({
  user: undefined as AuthUser | null | undefined,
  pathname: '/customers',
  replace: vi.fn(),
  effects: [] as Array<() => void>,
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useEffect: (effect: () => void) => {
      state.effects.push(effect)
    },
  }
})

vi.mock('@/lib/authContext', () => ({
  useAuthUser: () => state.user,
  useAuthRefresh: () => async () => undefined,
}))

vi.mock('next/navigation', () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({
    push: vi.fn(),
    replace: state.replace,
  }),
}))

vi.mock('@/components/Navigation', () => ({
  default: () => <nav data-testid="nav" />,
}))

import PermissionGuard from '@/components/PermissionGuard'

function renderAndFlush(element: React.ReactElement): string {
  state.effects = []
  const html = renderToStaticMarkup(element)
  for (const effect of state.effects) effect()
  return html
}

beforeEach(() => {
  state.user = undefined
  state.pathname = '/customers'
  state.replace.mockReset()
  state.effects = []
})

describe('PermissionGuard（未ログイン時のログイン画面遷移・#194）', () => {
  it('user が null（未ログイン）のときは権限不足の案内を出さず「読み込み中…」を表示し、ログイン画面へ移す', () => {
    state.user = null
    state.pathname = '/customers'

    const html = renderAndFlush(
      <PermissionGuard permission="customers.read" title="顧客台帳の閲覧権限がありません">
        <div>顧客一覧</div>
      </PermissionGuard>,
    )

    expect(html).toContain('読み込み中…')
    expect(html).not.toContain('顧客台帳の閲覧権限がありません')
    expect(html).not.toContain('オーナーへ権限設定を依頼してください')
    expect(html).not.toContain('顧客一覧')
    expect(state.replace).toHaveBeenCalledTimes(1)
    expect(state.replace).toHaveBeenCalledWith('/login')
  })

  it('user が null で許可された戻り先パスのときは next パラメータ付きでログイン画面へ移す', () => {
    state.user = null
    state.pathname = '/questionnaires'

    const html = renderAndFlush(
      <PermissionGuard permission="questionnaires.read" title="問診票の閲覧権限がありません">
        <div>問診一覧</div>
      </PermissionGuard>,
    )

    expect(html).toContain('読み込み中…')
    expect(html).not.toContain('問診票の閲覧権限がありません')
    expect(state.replace).toHaveBeenCalledTimes(1)
    expect(state.replace).toHaveBeenCalledWith('/login?next=%2Fquestionnaires')
  })

  it('user が undefined（初期化中）のときは「読み込み中…」を表示し、リダイレクトしない', () => {
    state.user = undefined

    const html = renderAndFlush(
      <PermissionGuard permission="customers.read" title="顧客台帳の閲覧権限がありません">
        <div>顧客一覧</div>
      </PermissionGuard>,
    )

    expect(html).toContain('読み込み中…')
    expect(html).not.toContain('顧客台帳の閲覧権限がありません')
    expect(state.replace).not.toHaveBeenCalled()
  })

  it('ログイン済みで権限が不足しているときだけ権限不足の案内を表示し、ログイン画面へは移さない', () => {
    state.user = {
      email: 'staff@example.com',
      role: 'staff',
      roleName: '受付スタッフ',
      permissions: ['questionnaires.read'],
    }

    const html = renderAndFlush(
      <PermissionGuard permission="customers.read" title="顧客台帳の閲覧権限がありません">
        <div>顧客一覧</div>
      </PermissionGuard>,
    )

    expect(html).toContain('顧客台帳の閲覧権限がありません')
    expect(html).toContain('現在の役職（受付スタッフ）にはこの画面を閲覧する権限が付与されていません。')
    expect(html).not.toContain('顧客一覧')
    expect(state.replace).not.toHaveBeenCalled()
  })

  it('ログイン済みで必要な権限があるときは子要素を表示する', () => {
    state.user = {
      email: 'staff@example.com',
      role: 'staff',
      permissions: ['customers.read'],
    }

    const html = renderAndFlush(
      <PermissionGuard permission="customers.read" title="顧客台帳の閲覧権限がありません">
        <div>顧客一覧</div>
      </PermissionGuard>,
    )

    expect(html).toContain('顧客一覧')
    expect(html).not.toContain('顧客台帳の閲覧権限がありません')
    expect(state.replace).not.toHaveBeenCalled()
  })
})
