'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  CalendarDays,
  ClipboardList,
  Home,
  LogOut,
  QrCode,
  Settings,
  Users,
  Waves,
  type LucideIcon,
} from 'lucide-react'
import { logout } from '@/lib/auth'
import { useAuthRefresh, useAuthUser } from '@/lib/authContext'
import { cn } from '@/lib/utils'

interface NavItem {
  href: string
  label: string
  mobileLabel: string
  icon: LucideIcon
}

const baseLinks: NavItem[] = [
  { href: '/dashboard', label: 'ホーム', mobileLabel: 'ホーム', icon: Home },
  { href: '/reservations', label: '予約管理', mobileLabel: '予約', icon: CalendarDays },
  { href: '/customers', label: '顧客台帳', mobileLabel: '顧客', icon: Users },
  { href: '/roster', label: '名簿', mobileLabel: '名簿', icon: ClipboardList },
  { href: '/questionnaire/scan', label: 'QR受付', mobileLabel: 'QR', icon: QrCode },
]

export default function Navigation() {
  const pathname = usePathname()
  const router = useRouter()
  const refreshAuth = useAuthRefresh()
  const user = useAuthUser()

  const navItems: NavItem[] = [
    ...baseLinks,
    ...(user?.role === 'admin'
      ? [{ href: '/staff', label: 'スタッフ管理', mobileLabel: 'スタッフ', icon: Settings }]
      : []),
  ]

  async function handleLogout() {
    await logout()
    await refreshAuth()
    router.push('/login')
  }

  return (
    <>
      <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/95 text-slate-900 backdrop-blur-md">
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
              const active = pathname.startsWith(item.href)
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
                </Link>
              )
            })}
          </nav>

          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs sm:text-sm font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <LogOut className="h-4 w-4" />
            <span>ログアウト</span>
          </button>
        </div>
      </header>

      {/* モバイル用ボトムナビ */}
      <nav
        aria-label="モバイルナビゲーション"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur-md md:hidden"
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
    </>
  )
}
