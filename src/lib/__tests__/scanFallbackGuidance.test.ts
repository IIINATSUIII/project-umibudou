import { describe, expect, it } from 'vitest'
import { buildScanFallbackGuidance, isValidYmdDate } from '../scanFallbackGuidance'

describe('当日の問診検索で見つからないとき・通信失敗時の復旧導線 (#162)', () => {
  it('検索結果なし（予約閲覧権限あり）では、再検索・再取得・当日予約管理リンク・保留案内を返す', () => {
    const guidance = buildScanFallbackGuidance({
      kind: 'not_found',
      canReadReservations: true,
      today: '2026-12-08',
    })
    expect(guidance).not.toBeNull()
    expect(guidance?.kind).toBe('not_found')
    expect(guidance?.showResearch).toBe(true)
    expect(guidance?.showRetry).toBe(true)
    expect(guidance?.reservationLink).toBe('/reservations?date=2026-12-08')
    expect(guidance?.noPermissionNote).toBeNull()
    expect(guidance?.description).toContain('未提出と判定しません')
    expect(guidance?.holdNote).toContain('保留')
  })

  it('検索結果なし（予約閲覧権限なし）では、予約管理リンクを返さず担当への確認案内を返す', () => {
    const guidance = buildScanFallbackGuidance({
      kind: 'not_found',
      canReadReservations: false,
      today: '2026-12-08',
    })
    expect(guidance?.reservationLink).toBeNull()
    expect(guidance?.noPermissionNote).toContain('閲覧権限がない')
    expect(guidance?.showResearch).toBe(true)
    expect(guidance?.showRetry).toBe(true)
  })

  it('通信失敗・取得失敗では未提出と表示せず、再試行と受付保留の案内のみを返す', () => {
    const guidance = buildScanFallbackGuidance({
      kind: 'load_failed',
      canReadReservations: true,
      today: '2026-12-08',
    })
    expect(guidance?.kind).toBe('load_failed')
    expect(guidance?.showRetry).toBe(true)
    expect(guidance?.showResearch).toBe(false)
    expect(guidance?.reservationLink).toBeNull()
    const combinedText = [
      guidance?.title,
      guidance?.description,
      ...(guidance?.steps ?? []),
      guidance?.holdNote,
    ].join(' ')
    expect(combinedText).not.toContain('未提出')
    expect(combinedText).toContain('再試行')
    expect(combinedText).toContain('保留')
  })

  it('kind が none の場合は null を返す', () => {
    expect(
      buildScanFallbackGuidance({ kind: 'none', canReadReservations: true, today: '2026-12-08' }),
    ).toBeNull()
  })

  it('非実在日付（2026-02-31 / 2026-02-29 等）は予約管理リンクの date クエリに付けない', () => {
    expect(isValidYmdDate('2026-02-31')).toBe(false)
    expect(isValidYmdDate('2026-02-29')).toBe(false)
    expect(isValidYmdDate('2028-02-29')).toBe(true)
    const guidance = buildScanFallbackGuidance({
      kind: 'not_found',
      canReadReservations: true,
      today: '2026-02-31',
    })
    expect(guidance?.reservationLink).toBe('/reservations')
  })
})
