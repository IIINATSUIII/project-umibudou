'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import {
  CalendarDays, ClipboardList, LayoutDashboard, LogOut, ScanLine, Settings, Users, Waves,
  type LucideIcon,
} from 'lucide-react'
import { logout } from '@/lib/auth'
import { useAuthRefresh, useAuthUser } from '@/lib/authContext'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

type NavLink = { href: string; label: string; short: string; icon: LucideIcon }

// 並び順は従来どおり（名簿が先頭）
const links: NavLink[] = [
  { href: '/roster', label: '名簿', short: '名簿', icon: ClipboardList },
  { href: '/dashboard', label: 'ダッシュボード', short: 'ホーム', icon: LayoutDashboard },
  { href: '/reservations', label: '予約管理', short: '予約', icon: CalendarDays },
  { href: '/customers', label: '顧客台帳', short: '顧客', icon: Users },
  { href: '/questionnaire/scan', label: 'QR読取', short: 'QR', icon: ScanLine },
]

const adminLink: NavLink = { href: '/staff', label: 'スタッフ管理', short: 'スタッフ', icon: Settings }

export default function Navigation() {
  const pathname = usePathname()
  const router = useRouter()
  const refreshAuth = useAuthRefresh()
  const user = useAuthUser()
  const items = user?.role === 'admin' ? [...links, adminLink] : links

  async function handleLogout() {
    await logout()
    await refreshAuth()
    router.push('/login')
  }

  return (
    <>
    {/* backdrop-filter は fixed 要素の基準を変えてしまうため、ボトムナビはヘッダーの外に置く */}
    <header className="sticky top-0 z-40 border-b bg-white/90 backdrop-blur supports-[backdrop-filter]:bg-white/75">
      <nav aria-label="メインメニュー" className="mx-auto flex h-14 max-w-5xl items-center gap-4 px-4">
        <Link href="/dashboard" className="flex items-center gap-2 font-bold tracking-tight text-ocean-800">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Waves className="size-4" aria-hidden />
          </span>
          <span className="hidden sm:inline">沖ダイブ・パートナー</span>
        </Link>

        <div className="hidden flex-1 items-center gap-1 md:flex">
          {items.map((l) => {
            const active = pathname.startsWith(l.href)
            return (
              <Link
                key={l.href}
                href={l.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm transition-colors',
                  active
                    ? 'bg-accent font-semibold text-accent-foreground'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <l.icon className="size-4" aria-hidden />
                {l.label}
              </Link>
            )
          })}
        </div>

        <div className="ml-auto flex items-center gap-2">
          {user?.displayName && (
            <span className="hidden max-w-[10rem] truncate text-sm text-muted-foreground lg:inline">{user.displayName}</span>
          )}
          <Button variant="ghost" size="sm" onClick={handleLogout} className="text-muted-foreground">
            <LogOut aria-hidden />
            ログアウト
          </Button>
        </div>
      </nav>
    </header>

    {/* モバイル用ボトムナビ */}
    <nav aria-label="メインメニュー（モバイル）" className="fixed inset-x-0 bottom-0 z-50 flex border-t bg-white pb-[env(safe-area-inset-bottom)] md:hidden">
        {items.map((l) => {
          const active = pathname.startsWith(l.href)
          return (
            <Link
              key={l.href}
              href={l.href}
              aria-current={active ? 'page' : undefined}
              className={cn(
                'flex flex-1 flex-col items-center gap-0.5 py-2 text-[11px] transition-colors',
                active ? 'font-semibold text-primary' : 'text-muted-foreground'
              )}
            >
              <l.icon className="size-5" aria-hidden />
              {l.short}
            </Link>
          )
        })}
    </nav>
    </>
  )
}
