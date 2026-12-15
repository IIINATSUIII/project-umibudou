import { readFileSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MSG } from '@/lib/messages'
import type { QuestionnaireData, Reservation } from '@/types'

const mocks = vi.hoisted(() => {
  class NextNotFoundError extends Error {
    constructor() {
      super('NEXT_NOT_FOUND')
    }
  }
  return {
    NextNotFoundError,
    notFound: vi.fn(() => {
      throw new NextNotFoundError()
    }),
    getReservations: vi.fn<() => Promise<Reservation[]>>(),
    getQuestionnaires: vi.fn<() => Promise<QuestionnaireData[]>>(),
  }
})

vi.mock('next/navigation', () => ({
  notFound: mocks.notFound,
}))

vi.mock('@/lib/dataStore', () => ({
  store: {
    getReservations: mocks.getReservations,
    getQuestionnaires: mocks.getQuestionnaires,
  },
}))

import QuestionnaireLayout from '@/app/questionnaire/[id]/layout'
import QuestionnaireNotFound from '@/app/questionnaire/not-found'

beforeEach(() => {
  mocks.notFound.mockClear()
  mocks.getReservations.mockReset().mockResolvedValue([])
  mocks.getQuestionnaires.mockReset().mockResolvedValue([])
})

describe('問診URL 404 画面（SC-E1・#193）', () => {
  it('無効なトークンで問診URLを開くと QuestionnaireLayout が notFound() を呼ぶ', async () => {
    await expect(
      QuestionnaireLayout({
        children: <div>form</div>,
        params: Promise.resolve({ id: 'NoSuchToken' }),
      }),
    ).rejects.toThrow(mocks.NextNotFoundError)

    expect(mocks.notFound).toHaveBeenCalledTimes(1)
  })

  it('キャンセル済み予約や期限切れトークンでも QuestionnaireLayout が notFound() を呼ぶ', async () => {
    mocks.getReservations.mockResolvedValue([
      {
        id: 'R-CANCELLED',
        diveDate: '2026-12-20',
        timeSlot: 'morning',
        courseName: '体験ダイビング',
        guestName: '山田 太郎',
        guestPhone: '090-0000-0000',
        guestCount: 1,
        channel: 'hp',
        status: 'STS-04',
        questionnaireCompleted: false,
        questionnaireToken: 'cancelled-token',
        questionnaireTokenExpiresAt: '2099-12-21T00:00:00+09:00',
        createdAt: '2026-12-01T00:00:00Z',
        updatedAt: '2026-12-01T00:00:00Z',
      },
      {
        id: 'R-EXPIRED',
        diveDate: '2020-01-01',
        timeSlot: 'morning',
        courseName: '体験ダイビング',
        guestName: '佐藤 花子',
        guestPhone: '090-1111-1111',
        guestCount: 1,
        channel: 'hp',
        status: 'STS-03',
        questionnaireCompleted: false,
        questionnaireToken: 'expired-token',
        questionnaireTokenExpiresAt: '2020-01-02T00:00:00+09:00',
        createdAt: '2020-01-01T00:00:00Z',
        updatedAt: '2020-01-01T00:00:00Z',
      },
    ])

    for (const token of ['cancelled-token', 'expired-token']) {
      mocks.notFound.mockClear()
      await expect(
        QuestionnaireLayout({
          children: <div>form</div>,
          params: Promise.resolve({ id: token }),
        }),
      ).rejects.toThrow(mocks.NextNotFoundError)
      expect(mocks.notFound).toHaveBeenCalledTimes(1)
    }
  })

  it('not-found 画面に MSG-18、ショップへの問い合わせ案内、安全な遷移先が表示される', () => {
    const html = renderToStaticMarkup(<QuestionnaireNotFound />)

    expect(html).toContain(MSG.NOT_FOUND)
    expect(html).toContain('ページが見つかりません。URLをご確認ください。（404）')
    expect(html).toContain('お手数ですが、ショップへお問い合わせください。')
    expect(html).toContain('href="/line-menu"')
    expect(html).toContain('href="/booking"')
  })

  it('not-found 画面は予約・問診データへアクセスしない', () => {
    const source = readFileSync(
      path.resolve(process.cwd(), 'src/app/questionnaire/not-found.tsx'),
      'utf8',
    )
    expect(source).not.toContain('dataStore')
    expect(source).not.toContain('/api/')
  })
})
