'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { logout } from '@/lib/auth'
import { useAuthRefresh, useAuthUser } from '@/lib/authContext'
import { hasAnyPermission, hasPermission, type PermissionKey } from '@/lib/permissions'

type NavItem = {
  href: string
  label: string
  mobileLabel?: string
  requiredAny?: readonly PermissionKey[]
}

const allLinks: NavItem[] = [
  { href: '/roster', label: '📋 名簿', requiredAny: ['roster.read'] },
  { href: '/dashboard', label: '🏠 ダッシュボード' },
  { href: '/reservations', label: '📅 予約管理', requiredAny: ['reservations.read'] },
  { href: '/customers', label: '👥 顧客台帳', requiredAny: ['customers.read'] },
  { href: '/questionnaires', label: '🩺 問診票', requiredAny: ['questionnaires.read'] },
  {
    href: '/questionnaire/scan',
    label: '📷 QR受付',
    requiredAny: ['questionnaires.read', 'questionnaires.write', 'roster.write'],
  },
  {
    href: '/staff',
    label: '⚙️ スタッフ・役職',
    mobileLabel: '⚙️ スタッフ',
    requiredAny: ['staff.manage', 'roles.manage'],
  },
]

export default function Navigation() {
  const pathname = usePathname()
  const router = useRouter()
  const refreshAuth = useAuthRefresh()
  const user = useAuthUser()

  const visibleLinks = allLinks.filter((item) => {
    if (!item.requiredAny) return true
    if (user === undefined) return item.href !== '/staff'
    if (item.requiredAny.length === 1) return hasPermission(user, item.requiredAny[0])
    return hasAnyPermission(user, item.requiredAny)
  })

  async function handleLogout() {
    await logout()
    await refreshAuth()
    router.push('/login')
  }

  return (
    <nav className="bg-ocean-700 text-white">
      <div className="max-w-5xl mx-auto px-4 flex items-center justify-between h-14">
        <span className="font-bold text-lg tracking-tight">🤿 沖ダイブ・パートナー</span>

        <div className="hidden md:flex gap-1">
          {visibleLinks.map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className={`px-3 py-1.5 rounded text-sm transition-colors ${
                pathname.startsWith(l.href)
                  ? 'bg-white/20 font-semibold'
                  : 'hover:bg-white/10'
              }`}
            >
              {l.label}
            </Link>
          ))}
        </div>

        <div className="flex items-center gap-3">
          {user?.roleName && (
            <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-0.5 text-xs">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: user.roleColor || '#cbd5e1' }}
              />
              <span>{user.roleName}</span>
            </span>
          )}
          <button
            onClick={handleLogout}
            className="text-sm text-white/70 hover:text-white transition-colors"
          >
            ログアウト
          </button>
        </div>
      </div>

      {/* モバイル用ボトムナビ */}
      <div className="md:hidden fixed bottom-0 left-0 right-0 bg-ocean-700 flex z-50">
        {visibleLinks.map((l) => {
          const mobile = l.mobileLabel ?? l.label
          return (
            <Link
              key={l.href}
              href={l.href}
              className={`flex-1 py-3 text-center text-xs transition-colors ${
                pathname.startsWith(l.href) ? 'bg-white/20' : 'hover:bg-white/10'
              }`}
            >
              {mobile.split(' ')[0]}
              <div className="text-[10px] mt-0.5">{mobile.split(' ')[1]}</div>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
