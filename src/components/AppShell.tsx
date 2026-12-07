'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { ChevronDown, LogOut, Plus, Waves, X } from 'lucide-react'
import { logout } from '@/lib/auth'
import { useAuthRefresh, useAuthUser } from '@/lib/authContext'
import { Button } from '@/components/ui/button'
import { canCreateReservation, visibleNavItems } from '@/lib/navigation'
import { cn } from '@/lib/utils'

/**
 * スタッフ画面の共通の枠（上部バー・左メニュー・モバイルの下部メニュー）。
 * メニューは Navigation と同じく、役職の権限で使える画面だけを出す。
 */
export default function AppShell({
  title,
  subtitle,
  actions,
  children,
}: {
  title?: string
  subtitle?: string
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  const pathname = usePathname()
  const router = useRouter()
  const refreshAuth = useAuthRefresh()
  const user = useAuthUser()

  const [menuOpen, setMenuOpen] = useState(false)
  const toggleButtonRef = useRef<HTMLButtonElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  const navItems = visibleNavItems(user)
  const showNewReservation = canCreateReservation(user)

  /**
   * 左メニューを閉じて、開閉ボタンにフォーカスを戻す。
   * 閉じたメニューは invisible になるので、戻さないとフォーカスがページの先頭に飛んでしまう。
   */
  function closeMenu() {
    setMenuOpen(false)
    toggleButtonRef.current?.focus()
  }

  // 開いたら、メニューの中（閉じるボタン）にフォーカスを移す
  useEffect(() => {
    if (menuOpen) closeButtonRef.current?.focus()
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) return
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') closeMenu()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [menuOpen])

  async function handleLogout() {
    setMenuOpen(false)
    await logout()
    await refreshAuth()
    router.push('/login')
  }

  return (
    <div className="min-h-screen bg-slate-50/70 text-slate-900">
      {/* 上部バー（左上の「沖ダイブ・パートナー」を押すと左メニューを表示） */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 backdrop-blur-md print:hidden">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 md:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              ref={toggleButtonRef}
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-expanded={menuOpen}
              aria-controls="app-navigation-drawer"
              aria-label="沖ダイブ・パートナー メニューを開閉"
              className={cn(
                'group flex items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors',
                menuOpen ? 'bg-ocean-50 text-ocean-800' : 'hover:bg-slate-100'
              )}
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-ocean-600 text-white shadow-sm transition-transform group-hover:scale-105">
                <Waves className="h-4 w-4" />
              </span>
              <div className="hidden sm:block min-w-0">
                <div className="flex items-center gap-1">
                  <span className="truncate text-sm font-bold tracking-tight text-slate-900">
                    沖ダイブ・パートナー
                  </span>
                  <ChevronDown
                    className={cn(
                      'h-3.5 w-3.5 text-slate-400 transition-transform',
                      menuOpen && 'rotate-180 text-ocean-600'
                    )}
                  />
                </div>
              </div>
            </button>

            {title && (
              <>
                <span className="hidden h-5 w-px bg-slate-200 md:block" aria-hidden="true" />
                <div className="hidden items-baseline gap-2.5 md:flex min-w-0">
                  <h1 className="truncate text-base font-semibold tracking-tight text-slate-900">
                    {title}
                  </h1>
                  {subtitle && <span className="truncate text-xs text-slate-400">{subtitle}</span>}
                </div>
              </>
            )}
          </div>

          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
      </header>

      {/* 背景オーバーレイ（クリックで閉じる） */}
      {menuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/20 backdrop-blur-[1px] transition-opacity"
          onClick={closeMenu}
          aria-hidden="true"
        />
      )}

      {/* 左メニュー（クリックで開閉） */}
      <aside
        id="app-navigation-drawer"
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-slate-200 bg-white shadow-xl duration-200 ease-out print:hidden',
          // 閉じている間は invisible で、Tab キーの移動先と読み上げの対象から外す。
          // 開くときは visibility をすぐ切り替えて（中にフォーカスを移せるように）、閉じるときは動きが終わってから隠す
          menuOpen
            ? 'visible translate-x-0 transition-transform'
            : 'invisible -translate-x-full transition-[transform,visibility]'
        )}
      >
        <div className="flex h-14 items-center justify-between border-b border-slate-100 px-4">
          <Link
            href="/dashboard"
            onClick={() => setMenuOpen(false)}
            className="flex items-center gap-2.5 min-w-0"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-ocean-600 text-white shadow-sm">
              <Waves className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-bold tracking-tight text-slate-900">
                沖ダイブ・パートナー
              </p>
              <p className="truncate text-[10px] font-medium text-slate-400">
                Dive Shop Operations
              </p>
            </div>
          </Link>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={closeMenu}
            aria-label="メニューを閉じる"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {showNewReservation && (
          <div className="p-3">
            <Button asChild className="w-full justify-start gap-2 shadow-sm" size="sm">
              <Link href="/reservations/new" onClick={() => setMenuOpen(false)}>
                <Plus className="h-4 w-4" />
                <span>新規予約を追加</span>
              </Link>
            </Button>
          </div>
        )}

        <nav aria-label="メインナビゲーション" className="flex-1 space-y-0.5 overflow-y-auto px-3 py-1">
          <p className="px-2.5 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Menu
          </p>
          {navItems.map((item) => {
            const Icon = item.icon
            const active = pathname.startsWith(item.href)
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setMenuOpen(false)}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors',
                  active
                    ? 'bg-ocean-50 text-ocean-700'
                    : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                )}
              >
                <Icon
                  className={cn(
                    'h-4 w-4 shrink-0',
                    active ? 'text-ocean-600' : 'text-slate-400'
                  )}
                />
                <span className="truncate">{item.label}</span>
              </Link>
            )
          })}
        </nav>

        <div className="border-t border-slate-100 p-3">
          <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ocean-100 text-xs font-bold text-ocean-700">
                {(user?.displayName || 'ス').slice(0, 1)}
              </span>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-slate-800">
                  {user?.displayName || 'スタッフ'}
                </p>
                <p className="flex items-center gap-1 truncate text-[10px] text-slate-400">
                  {user?.roleName && (
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: user.roleColor || '#cbd5e1' }}
                    />
                  )}
                  <span className="truncate">
                    {user?.roleName || (user?.role === 'admin' ? '管理者' : 'スタッフ')}
                  </span>
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              title="ログアウト"
              aria-label="ログアウト"
              className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* メイン領域 */}
      <main className="mx-auto w-full max-w-7xl flex-1 space-y-5 px-4 py-5 pb-24 md:px-6 md:py-6 md:pb-10 print:max-w-none print:p-0">
        {title && (
          <div className="md:hidden print:hidden">
            <h1 className="text-lg font-bold tracking-tight text-slate-900">{title}</h1>
            {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
          </div>
        )}
        {children}
      </main>

      {/* モバイルボトムナビ */}
      <nav
        aria-label="モバイルナビゲーション"
        className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-md md:hidden print:hidden"
      >
        <div className="flex items-stretch">
          {navItems.map((item) => {
            const Icon = item.icon
            const active = pathname.startsWith(item.href)
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-medium transition-colors',
                  active ? 'text-ocean-700' : 'text-slate-500 hover:text-slate-900'
                )}
              >
                <span
                  className={cn(
                    'flex h-7 w-10 items-center justify-center rounded-full transition-colors',
                    active && 'bg-ocean-50 text-ocean-700'
                  )}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <span>{item.mobileLabel}</span>
              </Link>
            )
          })}
        </div>
      </nav>
    </div>
  )
}
