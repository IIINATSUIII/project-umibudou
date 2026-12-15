'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import Navigation from '@/components/Navigation'
import { useAuthUser } from '@/lib/authContext'
import { hasAnyPermission, hasPermission, type PermissionKey } from '@/lib/permissions'
import { staffLoginUrl } from '@/lib/staffLoginDestination'

type PermissionGuardProps = {
  permission?: PermissionKey
  anyOf?: readonly PermissionKey[]
  title?: string
  children: React.ReactNode
}

/**
 * ページ単位の閲覧権限ガード。
 * 権限がない場合はAPIを叩く前に分かりやすい案内を表示する（API側でも別途403で保護される）。
 */
export default function PermissionGuard({
  permission,
  anyOf,
  title = 'アクセス権限がありません',
  children,
}: PermissionGuardProps) {
  const user = useAuthUser()
  const router = useRouter()
  const pathname = usePathname()

  useEffect(() => {
    if (user === null) {
      router.replace(staffLoginUrl(pathname ?? ''))
    }
  }, [user, router, pathname])

  if (user === undefined || user === null) {
    return (
      <div className="min-h-screen bg-slate-50/60">
        <Navigation />
        <div className="flex items-center justify-center py-24 text-sm text-slate-400">
          読み込み中…
        </div>
      </div>
    )
  }

  const allowed = permission
    ? hasPermission(user, permission)
    : anyOf
      ? hasAnyPermission(user, anyOf)
      : true

  if (!allowed) {
    return (
      <div className="min-h-screen bg-slate-50/60">
        <Navigation />
        <main className="mx-auto max-w-lg px-4 py-16">
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-amber-50 text-2xl">
              🔒
            </div>
            <h1 className="text-lg font-bold text-slate-800">{title}</h1>
            <p className="mt-2 text-sm text-slate-500">
              現在の役職{user?.roleName ? `（${user.roleName}）` : ''}にはこの画面を閲覧する権限が付与されていません。必要な場合はオーナーへ権限設定を依頼してください。
            </p>
            <div className="mt-6">
              <Link
                href="/dashboard"
                className="inline-flex items-center justify-center rounded-lg bg-ocean-600 px-4 py-2 text-sm font-medium text-white hover:bg-ocean-700"
              >
                ホームへ戻る
              </Link>
            </div>
          </div>
        </main>
      </div>
    )
  }

  return <>{children}</>
}
