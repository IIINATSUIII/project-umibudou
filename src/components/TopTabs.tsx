import Link from 'next/link'
import CheckinNavCount from '@/components/CheckinNavCount'
import { isNavItemActive, type NavItem } from '@/lib/navigation'
import { cn } from '@/lib/utils'

export default function TopTabs({
  navItems,
  pathname,
  pendingCheckinCount,
}: {
  navItems: readonly NavItem[]
  pathname: string
  pendingCheckinCount: number | null
}) {
  return (
    <nav aria-label="メインナビゲーション" className="mx-auto flex max-w-7xl justify-center overflow-x-auto px-1 pb-2 md:gap-1">
      {navItems.map((item) => {
        const Icon = item.icon
        const active = isNavItemActive(pathname, item.href)
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative inline-flex flex-1 flex-col items-center whitespace-nowrap gap-1 rounded-lg py-1.5 text-[10px] md:flex-none md:flex-row md:px-3 md:text-sm font-medium transition-colors',
              active
                ? 'bg-ocean-50 text-ocean-700'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            )}
          >
            <Icon className="h-4 w-4" />
            <span className="md:hidden">{item.mobileLabel}</span>
            <span className="hidden md:inline">{item.label}</span>
            <CheckinNavCount href={item.href} count={pendingCheckinCount} className="absolute right-0 top-0 md:static" />
          </Link>
        )
      })}
    </nav>
  )
}
