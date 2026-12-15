'use client'

import { createContext, createElement, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'
import { useAuthUser, type AuthUser } from '@/lib/authContext'
import { NAV_ITEMS } from '@/lib/navigation'
import { hasPermission } from '@/lib/permissions'
import { nextPollDelay } from '@/lib/usePolling'

type CheckinInboxItem = {
  id: string
  questionnaireId: string
  name: string
  createdAt: string
  held?: boolean
  manual?: boolean
}

const NavigationCheckinCount = createContext<number | null>(null)

function useCheckinPolling<T>(enabled: boolean, summary: boolean, refreshKey: number, paused = false) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  const [intervalSeconds, setIntervalSeconds] = useState(5)
  const pausedRef = useRef(paused)
  const changePause = useRef<((paused: boolean) => void) | null>(null)
  useEffect(() => {
    pausedRef.current = paused
    changePause.current?.(paused)
  }, [paused])

  useEffect(() => {
    if (!enabled) {
      setData(null)
      setError('')
      return
    }

    let timer: ReturnType<typeof setTimeout>
    let request: AbortController | undefined
    let stopped = false
    const minimumIntervalMs = summary ? 30_000 : 5000
    let interval = minimumIntervalMs
    let failures = 0
    const endpoint = summary ? '/api/checkin-handoff?summary=1' : '/api/checkin-handoff'
    async function poll() {
      const controller = new AbortController()
      request = controller
      try {
        if (document.hidden || pausedRef.current) return
        const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal })
        if (response.redirected || response.status === 401 || response.status === 403) {
          if (!controller.signal.aborted) setData(null)
          throw new Error(response.status === 403 ? '受付待ちの閲覧権限がありません。' : 'ログインし直してください。')
        }
        if (!response.ok) throw new Error('受付待ちを取得できません。通信状態を確認してください。')
        const payload = (await response.json()) as T & { pollIntervalMs?: number }
        if (controller.signal.aborted) return
        interval = Math.max(minimumIntervalMs, payload.pollIntervalMs ?? minimumIntervalMs)
        failures = 0
        setData(payload)
        setError('')
      } catch (cause) {
        if (!controller.signal.aborted) {
          failures += 1
          setError(cause instanceof Error ? cause.message : '受付待ちを取得できません。')
        }
      } finally {
        if (!stopped && request === controller) {
          request = undefined
          const delay = nextPollDelay(failures, interval)
          setIntervalSeconds(delay / 1000)
          timer = setTimeout(poll, delay)
        }
      }
    }
    changePause.current = (pausedNow) => {
      if (pausedNow) {
        request?.abort()
        setData(null)
      } else if (failures === 0) {
        // QR受付で変わった件数を取り直す。通信失敗時は既存の再試行間隔に従う。
        clearTimeout(timer)
        void poll()
      }
    }
    void poll()
    return () => {
      stopped = true
      request?.abort()
      changePause.current = null
      clearTimeout(timer)
    }
  }, [enabled, refreshKey, summary])

  return { data: enabled ? data : null, error: enabled ? error : '', intervalSeconds }
}

export function useCheckinInbox(enabled: boolean, { refreshKey = 0 } = {}) {
  const { data, error, intervalSeconds } = useCheckinPolling<{ items: CheckinInboxItem[] }>(enabled, false, refreshKey)
  return { items: data?.items ?? null, error, intervalSeconds }
}

export function NavigationCheckinCountProvider({ children }: { children: ReactNode }) {
  const user = useAuthUser()
  const pathname = usePathname()
  const staffPage = NAV_ITEMS.some(({ href }) => pathname === href || pathname?.startsWith(`${href}/`))
  const scanPage = pathname === '/questionnaire/scan' || pathname?.startsWith('/questionnaire/scan/')
  // 共通レイアウトで保持し、スタッフ画面の移動では取得間隔や失敗回数をリセットしない。
  const { data, error } = useCheckinPolling<{ count: number }>(
    staffPage && hasPermission(user, 'questionnaires.read'), true, 0, scanPage,
  )
  return createElement(NavigationCheckinCount.Provider, { value: scanPage || error ? null : data?.count ?? null }, children)
}

export function useNavigationCheckinCount(user: AuthUser | null | undefined, count?: number | null) {
  const summary = useContext(NavigationCheckinCount)
  if (!hasPermission(user, 'questionnaires.read')) return null
  // QR受付画面では一覧とナビゲーションで一つのポーリング結果を共有する。
  return count === undefined ? summary : count
}
