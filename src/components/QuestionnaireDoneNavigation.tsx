'use client'

import Link from 'next/link'
import type { AuthUser } from '@/lib/authContext'
import { hasPermission } from '@/lib/permissions'

type Props = {
  /** 現在の認証ユーザー（undefined = 確認中, null = ゲスト未ログイン, AuthUser = スタッフログイン済み） */
  user: AuthUser | null | undefined
}

export default function QuestionnaireDoneNavigation({ user }: Props) {
  if (user === undefined) return null

  if (user) {
    const canReadReservations = hasPermission(user, 'reservations.read')
    return (
      <nav
        aria-label="画面移動"
        className="border-t border-gray-100 pt-4 flex flex-col gap-2 sm:flex-row"
      >
        <Link
          href="/dashboard"
          className="flex-1 rounded-xl border border-gray-300 bg-white px-4 py-3 text-center text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50"
        >
          ホームに戻る
        </Link>
        {canReadReservations && (
          <Link
            href="/reservations"
            className="flex-1 rounded-xl bg-ocean-600 px-4 py-3 text-center text-sm font-medium text-white transition-colors hover:bg-ocean-700"
          >
            予約管理に戻る
          </Link>
        )}
      </nav>
    )
  }

  return (
    <nav
      aria-label="画面移動"
      className="border-t border-gray-100 pt-4 flex flex-col gap-2 sm:flex-row"
    >
      <Link
        href="/line-menu"
        className="flex-1 rounded-xl border border-gray-300 bg-white px-4 py-3 text-center text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50"
      >
        メニューに戻る
      </Link>
      <Link
        href="/booking"
        className="flex-1 rounded-xl border border-ocean-300 bg-white px-4 py-3 text-center text-sm font-medium text-ocean-700 transition-colors hover:bg-ocean-50"
      >
        予約フォームへ
      </Link>
    </nav>
  )
}
