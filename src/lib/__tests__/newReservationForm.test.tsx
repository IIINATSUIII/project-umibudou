import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { validateNewReservationInput } from '@/lib/reservationValidation'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  usePathname: () => '/reservations/new',
}))

const mockStaffUser = {
  email: 'staff@example.com',
  displayName: 'スタッフ',
  role: 'staff' as const,
  permissions: ['reservations.read', 'reservations.write'],
}

vi.mock('@/lib/authContext', () => ({
  useAuth: () => mockStaffUser,
  useAuthUser: () => mockStaffUser,
}))

vi.mock('@/components/AppShell', () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

import NewReservationPage from '@/app/reservations/new/page'

describe('新規予約登録フォーム — メールアドレス必須表示（#184）', () => {
  it('メールアドレス欄が必須（*）として表示され、入力欄に required 属性が付いている', () => {
    const html = renderToStaticMarkup(<NewReservationPage />)

    expect(html).not.toContain('メールアドレス（任意）')
    expect(html).toMatch(/<label[^>]*for="guestEmail"[^>]*>メールアドレス <span[^>]*>\*<\/span><\/label>/)
    const inputMatch = html.match(/<input[^>]*id="guestEmail"[^>]*>/)
    expect(inputMatch).not.toBeNull()
    expect(inputMatch![0]).toContain('type="email"')
    expect(inputMatch![0]).toMatch(/\brequired(?:=""|\b)/)
  })

  it.each(['', '   '])('手動登録の入力検証では空・空白のみのメールアドレス（%j）をエラーにする', (guestEmail) => {
    const result = validateNewReservationInput(
      {
        guestName: '空欄 三郎',
        guestPhone: '090-0000-0304',
        guestEmail,
        diveDate: '2026-09-10',
        timeSlot: 'morning',
        courseId: 'CRS-001',
        guestCount: 1,
        channel: 'phone',
      },
      { allowOta: false }
    )

    expect(result).toEqual({
      ok: false,
      message: '入力内容を確認してください',
      fields: {
        guestEmail: 'メールアドレスを入力してください',
      },
    })
  })

  it('予約ステータスの選択肢は新規登録で許可された3種類（STS-01〜03）のみ表示される', () => {
    const html = renderToStaticMarkup(<NewReservationPage />)
    const selectMatch = html.match(/<select[^>]*id="status"[^>]*>([\s\S]*?)<\/select>/)
    expect(selectMatch).not.toBeNull()
    const optionValues = Array.from(selectMatch![1].matchAll(/<option[^>]*value="([^"]*)"/g)).map((m) => m[1])
    expect(optionValues).toEqual(['STS-01', 'STS-02', 'STS-03'])
  })
})
