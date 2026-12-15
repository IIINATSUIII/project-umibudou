import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  MANUAL_CHANNEL_VALUES,
  validateNewReservationInput,
} from '@/lib/reservationValidation'

const mockStaffUser = {
  email: 'staff@example.com',
  displayName: 'スタッフ',
  role: 'staff' as const,
  permissions: ['reservations.read', 'reservations.write'],
}

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  usePathname: () => '/reservations/new',
}))

vi.mock('@/lib/authContext', () => ({
  useAuth: () => mockStaffUser,
  useAuthUser: () => mockStaffUser,
}))

vi.mock('@/components/AppShell', () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

import NewReservationPage from '@/app/reservations/new/page'

const baseInput = {
  guestName: '取込 四郎',
  guestPhone: '090-0000-0305',
  guestEmail: 'shiro2@example.com',
  diveDate: '2026-09-10',
  timeSlot: 'morning' as const,
  courseId: 'CRS-001',
  guestCount: 1,
}

describe('新規予約登録フォーム — 予約取込元の選択肢（#185）', () => {
  it('予約取込元の選択肢が MANUAL_CHANNEL_VALUES と完全一致し、OTA・SNS を含まない', () => {
    const html = renderToStaticMarkup(<NewReservationPage />)
    const selectMatch = html.match(/<select[^>]*id="channel"[^>]*>([\s\S]*?)<\/select>/)
    expect(selectMatch).not.toBeNull()

    const optionValues = Array.from(
      selectMatch![1].matchAll(/<option[^>]*value="([^"]+)"[^>]*>/g),
      (match) => match[1]
    )

    expect(optionValues).toEqual([...MANUAL_CHANNEL_VALUES])
    expect(optionValues).not.toContain('ota')
    expect(optionValues).not.toContain('sns')
  })

  it.each(MANUAL_CHANNEL_VALUES)('手動登録では %s を受け付ける', (channel) => {
    const result = validateNewReservationInput(
      { ...baseInput, channel },
      { allowOta: false }
    )
    expect(result).toMatchObject({ ok: true, data: { channel } })
  })

  it.each(['ota', 'sns'])('手動登録では %s を拒否する', (channel) => {
    const result = validateNewReservationInput(
      { ...baseInput, channel },
      { allowOta: false }
    )
    expect(result).toEqual({
      ok: false,
      message: '入力内容を確認してください',
      fields: {
        channel: '手動登録の取込元はHP・メール・電話から選択してください',
      },
    })
  })
})
