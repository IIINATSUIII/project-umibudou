'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { ChevronDown, LogOut, Menu, Plus, Waves, X } from 'lucide-react'
import { logout } from '@/lib/auth'
import { useAuthRefresh, useAuthUser } from '@/lib/authContext'
import { Button } from '@/components/ui/button'
import CheckinNavCount from '@/components/CheckinNavCount'
import { canCreateReservation, isNavItemActive, visibleNavItems } from '@/lib/navigation'
import { useNavigationCheckinCount } from '@/lib/useCheckinInbox'
import { cn } from '@/lib/utils'

/**
 * スタッフ画面の共通の枠（上部バー・左メニュー・モバイルの下部メニュー）。
 * メニューは Navigation と同じく、役職の権限で使える画面だけを出す。
 */
export default function AppShell({
  title,
  subtitle,
  actions,
  checkinCount,
  children,
}: {
  title?: string
  subtitle?: string
  actions?: React.ReactNode
  checkinCount?: number | null
  children: React.ReactNode
}) {
  const pathname = usePathname()
  const router = useRouter()
  const refreshAuth = useAuthRefresh()
  const user = useAuthUser()
  const pendingCheckinCount = useNavigationCheckinCount(user, checkinCount)

  const [menuOpen, setMenuOpen] = useState(false)
  const drawerRef = useRef<HTMLDialogElement>(null)
  const toggleButtonRef = useRef<HTMLButtonElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  const navItems = visibleNavItems(user)
  const showNewReservation = canCreateReservation(user)

  function openMenu() {
    const drawer = drawerRef.current
    if (!drawer || drawer.open) return
    drawer.showModal()
    setMenuOpen(true)
    closeButtonRef.current?.focus()
  }

  function closeMenu() {
    drawerRef.current?.close()
  }

  function handleMenuClosed() {
    setMenuOpen(false)
    toggleButtonRef.current?.focus()
  }

  async function handleLogout() {
    closeMenu()
    await logout()
    await refreshAuth()
    router.push('/login')
  }

  return (
    <div className="min-h-screen bg-slate-50/70 text-slate-900">
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 backdrop-blur-md print:hidden">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 md:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              ref={toggleButtonRef}
              type="button"
              onClick={openMenu}
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              aria-controls="app-navigation-drawer"
              aria-label="沖ダイブ・パートナー メニューを開閉"
              className={cn(
                'group flex min-h-11 items-center gap-2 rounded-xl px-2 py-1.5 text-left transition-colors',
                menuOpen ? 'bg-ocean-50 text-ocean-800' : 'hover:bg-slate-100'
              )}
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-ocean-600 text-white shadow-sm transition-transform group-hover:scale-105">
                <Menu className="size-4 sm:hidden" aria-hidden="true" />
                <Waves className="hidden size-4 sm:block" aria-hidden="true" />
              </span>
              <span className="text-sm font-semibold sm:hidden">メニュー</span>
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

      <dialog
        ref={drawerRef}
        id="app-navigation-drawer"
        aria-label="メインメニュー"
        onClose={handleMenuClosed}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return
          const bounds = event.currentTarget.getBoundingClientRect()
          if (event.clientX < bounds.left || event.clientX >= bounds.right ||
              event.clientY < bounds.top || event.clientY >= bounds.bottom) closeMenu()
        }}
        className="fixed inset-y-0 left-0 right-auto m-0 h-full max-h-none w-64 max-w-full flex-col border-r border-slate-200 bg-white p-0 shadow-xl backdrop:bg-slate-900/20 backdrop:backdrop-blur-[1px] open:flex print:!hidden print:backdrop:hidden"
      >
        <div className="flex h-14 items-center justify-between border-b border-slate-100 px-4">
          <Link
            href="/dashboard"
            onClick={closeMenu}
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
              <Link href="/reservations/new" onClick={closeMenu}>
                <Plus className="h-4 w-4" />
                <span>新規予約を追加</span>
              </Link>
            </Button>
          </div>
        )}

        <nav aria-label="メインナビゲーション" className="flex-1 space-y-0.5 overflow-y-auto px-3 py-1">
          {navItems.map((item) => {
            const Icon = item.icon
            const active = isNavItemActive(pathname, item.href)
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={closeMenu}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors',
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
                <CheckinNavCount href={item.href} count={pendingCheckinCount} className="ml-auto" />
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
      </dialog>

      {/* メイン領域 */}
      <main className="mx-auto w-full max-w-7xl flex-1 space-y-5 px-4 py-5 pb-[calc(6rem+env(safe-area-inset-bottom))] md:px-6 md:py-6 md:pb-10 print:max-w-none print:p-0">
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
        className="fixed bottom-0 left-0 right-0 z-30 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden print:hidden"
      >
        <div className="flex items-stretch">
          {navItems.map((item) => {
            const Icon = item.icon
            const active = isNavItemActive(pathname, item.href)
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 py-2 text-[11px] leading-tight transition-colors',
                  active ? 'font-semibold text-ocean-700' : 'font-medium text-slate-600 hover:text-slate-900'
                )}
              >
                <span
                  className={cn(
                    'relative flex h-7 w-10 max-w-full items-center justify-center rounded-full transition-colors',
                    active && 'bg-ocean-50 text-ocean-700'
                  )}
                >
                  <Icon className="h-4 w-4" />
                  <CheckinNavCount href={item.href} count={pendingCheckinCount} className="absolute -right-1 -top-1" />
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
