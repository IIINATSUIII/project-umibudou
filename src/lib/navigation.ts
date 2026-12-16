/**
 * スタッフ画面のメニュー項目と、役職の権限による出し分け（Issue #103 の RBAC に合わせる）。
 * 上部メニュー（Navigation）と左メニュー（AppShell）の両方がここを使う。項目や必要な権限はここだけで変える。
 */
import {
  CalendarDays,
  ClipboardList,
  Home,
  QrCode,
  Settings,
  Stethoscope,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { hasAnyPermission, type PermissionKey } from '@/lib/permissions'

export type NavItem = {
  href: string
  label: string
  /** モバイルの下部メニュー用の短い名前 */
  mobileLabel: string
  icon: LucideIcon
  /** いずれか1つの権限があれば表示する。未指定ならログイン中の全員に表示する */
  requiredAny?: readonly PermissionKey[]
}

export const NAV_ITEMS: readonly NavItem[] = [
  { href: '/dashboard', label: 'ホーム', mobileLabel: 'ホーム', icon: Home },
  { href: '/reservations', label: '予約管理', mobileLabel: '予約', icon: CalendarDays, requiredAny: ['reservations.read'] },
  { href: '/customers', label: '顧客台帳', mobileLabel: '顧客', icon: Users, requiredAny: ['customers.read'] },
  { href: '/roster', label: '名簿', mobileLabel: '名簿', icon: ClipboardList, requiredAny: ['roster.read'] },
  { href: '/questionnaires', label: '問診票', mobileLabel: '問診', icon: Stethoscope, requiredAny: ['questionnaires.read'] },
  {
    href: '/questionnaire/scan',
    label: 'QR受付',
    mobileLabel: 'QR受付',
    icon: QrCode,
    requiredAny: ['questionnaires.read', 'questionnaires.write', 'roster.write'],
  },
  {
    href: '/staff',
    label: 'スタッフ・役職',
    mobileLabel: 'スタッフ',
    icon: Settings,
    requiredAny: ['staff.manage', 'roles.manage'],
  },
]

type NavUser = Parameters<typeof hasAnyPermission>[0]

/**
 * 表示するメニュー項目。ログイン情報の読み込み中（undefined）は、管理用のスタッフ画面だけを隠す。
 * 画面やAPIの側でも権限を確認するので、ここは「押しても使えない項目を出さない」ための表示の制御。
 */
export function visibleNavItems(user: NavUser | undefined, items: readonly NavItem[] = NAV_ITEMS): NavItem[] {
  return items.filter((item) => {
    if (!item.requiredAny) return true
    if (user === undefined) return item.href !== '/staff'
    return hasAnyPermission(user, item.requiredAny)
  })
}

export function isNavItemActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`)
}

/** 「新規予約を追加」の近道を出すか（予約の作成には reservations.write が必要） */
export function canCreateReservation(user: NavUser | undefined): boolean {
  return user !== undefined && hasAnyPermission(user, ['reservations.write'])
}
