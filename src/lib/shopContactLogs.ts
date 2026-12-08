/**
 * 店舗都合の中止・変更に伴う顧客連絡の記録・追跡ロジック（Issue #123）。
 * 予約の中止・変更判断と連絡結果を分離して記録し、未連絡・不通・送信失敗・二重連絡を防ぐ。
 */
import type { Reservation } from '@/types'

export type ShopContactDecision = 'cancel' | 'reschedule' | 'notice'
export type ShopContactChannel = 'phone' | 'email' | 'ota' | 'sms_line' | 'in_person'
export type ShopContactResult = 'contacted' | 'no_answer' | 'send_failed' | 'pending'

export interface ShopContactLogEntry {
  id: string
  recordedAt: string
  staffName: string
  decision: ShopContactDecision
  channel: ShopContactChannel
  result: ShopContactResult
  nextAction?: string
}

export interface ShopContactLogInput {
  decision: ShopContactDecision
  channel: ShopContactChannel
  result: ShopContactResult
  nextAction?: string
}

export const SHOP_CONTACT_DECISIONS: readonly ShopContactDecision[] = ['cancel', 'reschedule', 'notice']
export const SHOP_CONTACT_CHANNELS: readonly ShopContactChannel[] = ['phone', 'email', 'ota', 'sms_line', 'in_person']
export const SHOP_CONTACT_RESULTS: readonly ShopContactResult[] = ['contacted', 'no_answer', 'send_failed', 'pending']

export const DECISION_LABELS: Record<ShopContactDecision, string> = {
  cancel: '店舗都合中止',
  reschedule: '日時・コース変更',
  notice: '事前案内・確認',
}

export const CONTACT_CHANNEL_LABELS: Record<ShopContactChannel, string> = {
  phone: '電話',
  email: 'メール',
  ota: '予約サイト',
  sms_line: 'SMS / LINE',
  in_person: '対面',
}

export const CONTACT_RESULT_LABELS: Record<ShopContactResult, string> = {
  contacted: '連絡済み',
  no_answer: '不通（要再連絡）',
  send_failed: '送信失敗（要再連絡）',
  pending: '未連絡（要対応）',
}

const MAX_LOG_ENTRIES = 50

export class ShopContactLogLimitError extends Error {
  constructor() {
    super(`連絡記録が上限（${MAX_LOG_ENTRIES}件）に達しているため追記できません。`)
    this.name = 'ShopContactLogLimitError'
  }
}

function isValidEntry(value: unknown): value is ShopContactLogEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.id === 'string' &&
    typeof v.recordedAt === 'string' &&
    typeof v.staffName === 'string' &&
    SHOP_CONTACT_DECISIONS.includes(v.decision as ShopContactDecision) &&
    SHOP_CONTACT_CHANNELS.includes(v.channel as ShopContactChannel) &&
    SHOP_CONTACT_RESULTS.includes(v.result as ShopContactResult) &&
    (v.nextAction === undefined || typeof v.nextAction === 'string')
  )
}

export function parseShopContactLogs(raw?: string): ShopContactLogEntry[] {
  if (!raw || !raw.trim()) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isValidEntry)
  } catch {
    return []
  }
}

export function validateShopContactLogInput(
  raw: unknown,
): { ok: true; data: ShopContactLogInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '連絡記録の形式が不正です' }
  }
  const v = raw as Record<string, unknown>
  if (!SHOP_CONTACT_DECISIONS.includes(v.decision as ShopContactDecision)) {
    return { ok: false, error: '対応区分（中止・変更・案内）が不正です' }
  }
  if (!SHOP_CONTACT_CHANNELS.includes(v.channel as ShopContactChannel)) {
    return { ok: false, error: '連絡手段が不正です' }
  }
  if (!SHOP_CONTACT_RESULTS.includes(v.result as ShopContactResult)) {
    return { ok: false, error: '連絡結果が不正です' }
  }
  if (v.nextAction !== undefined && (typeof v.nextAction !== 'string' || v.nextAction.length > 200)) {
    return { ok: false, error: '次回対応メモは200文字以内で入力してください' }
  }
  const nextAction = typeof v.nextAction === 'string' ? v.nextAction.trim() : ''
  return {
    ok: true,
    data: {
      decision: v.decision as ShopContactDecision,
      channel: v.channel as ShopContactChannel,
      result: v.result as ShopContactResult,
      ...(nextAction ? { nextAction } : {}),
    },
  }
}

export function appendShopContactLog(
  raw: string | undefined,
  input: ShopContactLogInput,
  staffName: string,
  now = new Date().toISOString(),
): { serialized: string; entry: ShopContactLogEntry; logs: ShopContactLogEntry[] } {
  const existing = parseShopContactLogs(raw)
  if (existing.length >= MAX_LOG_ENTRIES) {
    throw new ShopContactLogLimitError()
  }
  const entry: ShopContactLogEntry = {
    id: `CL-${existing.length + 1}-${now}`,
    recordedAt: now,
    staffName: staffName.trim() || 'スタッフ',
    decision: input.decision,
    channel: input.channel,
    result: input.result,
    ...(input.nextAction ? { nextAction: input.nextAction.trim() } : {}),
  }
  const logs = [...existing, entry]
  return { serialized: JSON.stringify(logs), entry, logs }
}

export function latestShopContactLog(
  reservation: Pick<Reservation, 'shopContactLogs'>,
): ShopContactLogEntry | undefined {
  const logs = parseShopContactLogs(reservation.shopContactLogs)
  return logs.length > 0 ? logs[logs.length - 1] : undefined
}

export function needsShopContactFollowUp(
  reservation: Pick<Reservation, 'shopContactLogs'>,
): boolean {
  const latest = latestShopContactLog(reservation)
  if (!latest) return false
  return latest.result === 'no_answer' || latest.result === 'send_failed' || latest.result === 'pending'
}

/** 同じ判断区分ですでに連絡済み（contacted）があるかを返し、二重連絡を防ぐ。 */
export function hasAlreadyContactedForDecision(
  logs: ShopContactLogEntry[],
  decision: ShopContactDecision,
): boolean {
  return logs.some((log) => log.decision === decision && log.result === 'contacted')
}

export interface ShopContactQueueSummary {
  /** 連絡記録がまだ1件もない予約ID */
  uncontactedIds: string[]
  /** 最新結果が不通・送信失敗・未連絡（要再対応）の予約ID */
  followUpIds: string[]
  /** 最新結果が連絡済みの予約ID */
  contactedIds: string[]
}

/** 対象予約群の連絡状況を集計し、未連絡と要再連絡を見落とさないようにする。 */
export function summarizeShopContactQueue(
  reservations: Pick<Reservation, 'id' | 'shopContactLogs'>[],
): ShopContactQueueSummary {
  const uncontactedIds: string[] = []
  const followUpIds: string[] = []
  const contactedIds: string[] = []
  for (const reservation of reservations) {
    const latest = latestShopContactLog(reservation)
    if (!latest) {
      uncontactedIds.push(reservation.id)
    } else if (latest.result === 'contacted') {
      contactedIds.push(reservation.id)
    } else {
      followUpIds.push(reservation.id)
    }
  }
  return { uncontactedIds, followUpIds, contactedIds }
}
