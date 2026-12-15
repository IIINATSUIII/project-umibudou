import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ScanRosterAction from '@/components/ScanRosterAction'

describe('ScanRosterAction — 未確定・非確定予約の警告表示と名簿追加ボタン無効化（#189）', () => {
  it.each(['STS-01', 'STS-02', 'pending'])(
    '未確定予約（%s）では確定を促す警告と予約管理リンクを表示し、名簿へ追加ボタンを無効化する',
    (status) => {
      const html = renderToStaticMarkup(
        <ScanRosterAction
          reservation={{ status }}
          canReadReservations={true}
          canWriteRoster={true}
          adding={false}
          added={false}
          onAdd={vi.fn()}
          visitCountGuideText="ガイド文言"
        />,
      )

      expect(html).toContain('role="alert"')
      expect(html).toContain('予約が確定していないため受付できません。予約管理で確定してください。')
      expect(html).toContain('href="/reservations"')
      const buttonMatch = html.match(/<button[^>]*>名簿へ追加<\/button>/)
      expect(buttonMatch).not.toBeNull()
      expect(buttonMatch![0]).toMatch(/\sdisabled(?:=""|\s|>)/)
    },
  )

  it.each(['STS-04', 'STS-05', 'STS-06'])(
    'キャンセル済・実施済・返金済（%s）では予約状況確認の警告を表示し、確定を促す文言は出さずボタンを無効化する',
    (status) => {
      const html = renderToStaticMarkup(
        <ScanRosterAction
          reservation={{ status }}
          canReadReservations={true}
          canWriteRoster={true}
          adding={false}
          added={false}
          onAdd={vi.fn()}
          visitCountGuideText="ガイド文言"
        />,
      )

      expect(html).toContain('role="alert"')
      expect(html).toContain('この予約は確定済みではないため受付できません。予約状況を確認してください。')
      expect(html).not.toContain('予約管理で確定してください')
      const buttonMatch = html.match(/<button[^>]*>名簿へ追加<\/button>/)
      expect(buttonMatch).not.toBeNull()
      expect(buttonMatch![0]).toMatch(/\sdisabled(?:=""|\s|>)/)
    },
  )

  it.each(['STS-03', 'confirmed'])(
    '確定済み予約（%s）では警告を出さず、名簿へ追加ボタンが押せる状態になる',
    (status) => {
      const html = renderToStaticMarkup(
        <ScanRosterAction
          reservation={{ status }}
          canReadReservations={true}
          canWriteRoster={true}
          adding={false}
          added={false}
          onAdd={vi.fn()}
          visitCountGuideText="ガイド文言"
        />,
      )

      expect(html).not.toContain('role="alert"')
      const buttonMatch = html.match(/<button[^>]*>名簿へ追加<\/button>/)
      expect(buttonMatch).not.toBeNull()
      expect(buttonMatch![0]).not.toMatch(/\sdisabled(?:=""|\s|>)/)
    },
  )
})
