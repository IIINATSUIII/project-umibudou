'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { LogOut, Waves } from 'lucide-react'
import { logout } from '@/lib/auth'
import { useAuthRefresh, useAuthUser } from '@/lib/authContext'
import CheckinNavCount from '@/components/CheckinNavCount'
import { isNavItemActive, visibleNavItems } from '@/lib/navigation'
import { useNavigationCheckinCount } from '@/lib/useCheckinInbox'
import { cn } from '@/lib/utils'

export default function Navigation() {
  const pathname = usePathname()
  const router = useRouter()
  const refreshAuth = useAuthRefresh()
  const user = useAuthUser()
  const pendingCheckinCount = useNavigationCheckinCount(user)
  // 役職の権限で使えない画面は、メニューに出さない
  const navItems = visibleNavItems(user)

  async function handleLogout() {
    await logout()
    await refreshAuth()
    router.push('/login')
  }

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 text-slate-900 backdrop-blur-md print:hidden">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4">
          <Link
            href="/dashboard"
            className="flex items-center gap-2 font-bold tracking-tight text-slate-900"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-ocean-600 text-white shadow-sm">
              <Waves className="h-4 w-4" />
            </span>
            <span className="text-sm sm:text-base">沖ダイブ・パートナー</span>
          </Link>

          <nav aria-label="メインナビゲーション" className="hidden md:flex items-center gap-1">
            {navItems.map((item) => {
              const Icon = item.icon
              const active = isNavItemActive(pathname, item.href)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors',
                    active
                      ? 'bg-ocean-50 text-ocean-700'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                  )}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                  <CheckinNavCount href={item.href} count={pendingCheckinCount} />
                </Link>
              )
            })}
          </nav>

          <div className="flex items-center gap-2">
            {user?.roleName && (
              <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs text-slate-700">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: user.roleColor || '#cbd5e1' }}
                />
                <span>{user.roleName}</span>
              </span>
            )}
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs sm:text-sm font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
            >
              <LogOut className="h-4 w-4" />
              <span>ログアウト</span>
            </button>
          </div>
        </div>
      </header>

      {/* モバイル用ボトムナビ */}
      <nav
        aria-label="モバイルナビゲーション"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden print:hidden"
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
    </>
  )
}
