'use client'

import { useCallback, useState } from 'react'
import { fetchQuestionnaires, fetchReservations, fetchRoster } from './api'
import { pollingErrorMessage, usePolling } from './usePolling'
import type { QuestionnaireData, Reservation, RosterEntry } from '@/types'

/**
 * ダッシュボード・予約管理で共通の予約／問診一覧（Issue #68）。
 * 客側フォームからの申し込みを自動反映する（30秒ごと＋タブ表示・ウィンドウ復帰時。失敗時は間隔を伸ばす）。
 * withRoster のときは名簿も読み、予約ごとの受付人数に使う（Issue #96）。名簿を読まない・まだ読めていないときは null。
 */
export function useReservationLists(enabled: boolean, { withRoster = false }: { withRoster?: boolean } = {}) {
  const [reservations, setReservations] = useState<Reservation[]>([])
  const [questionnaires, setQuestionnaires] = useState<QuestionnaireData[]>([])
  const [roster, setRoster] = useState<RosterEntry[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  const load = useCallback(async () => {
    try {
      const [res, qs, rs] = await Promise.all([
        fetchReservations(),
        fetchQuestionnaires(),
        withRoster ? fetchRoster().catch(() => undefined) : Promise.resolve(null),
      ])
      setReservations(res)
      setQuestionnaires(qs)
      // 名簿だけ一時的に読めなかったときは前回の名簿を残す（受付人数の数え方が行き来しないように）
      if (rs !== undefined) setRoster(rs)
      setLoadError('')
    } catch (err) {
      setLoadError(pollingErrorMessage(err))
      throw err
    } finally {
      setLoading(false)
    }
  }, [withRoster])
  usePolling(load, enabled)

  /** 競合（409）後の再読込。サーバーの短期キャッシュを使わず最新を読む。失敗時は表示中の行を残す */
  const reloadReservationsFresh = useCallback(async () => {
    try {
      setReservations(await fetchReservations({ fresh: true }))
    } catch {
      /* keep the visible stale row */
    }
  }, [])

  return { reservations, setReservations, questionnaires, roster, loading, loadError, reloadReservationsFresh }
}
