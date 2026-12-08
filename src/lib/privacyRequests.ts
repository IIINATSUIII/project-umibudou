/**
 * 個人情報・健康情報の訂正・削除・開示対応記録と対象データ追跡（Issue #124）。
 * 顧客本人からの訂正・削除依頼について、本人確認方法・対応状況・影響する正本/複製/バックアップ範囲を記録・追跡する。
 */
import type { QuestionnaireData, Reservation, RosterEntry } from '@/types'

export type PrivacyRequestType = 'correction' | 'deletion' | 'disclosure'
export type PrivacyRequestStatus = 'received' | 'in_progress' | 'completed' | 'rejected'
export type PrivacyTargetScope =
  | 'customer_ledger'
  | 'questionnaires'
  | 'reservations'
  | 'roster'
  | 'sheets_sync'
  | 'backups'

export interface PrivacyRequestEntry {
  id: string
  recordedAt: string
  recordedBy: string
  requestType: PrivacyRequestType
  verificationMethod: string
  status: PrivacyRequestStatus
  targetScopes: PrivacyTargetScope[]
  summary: string
}

export interface PrivacyRequestInput {
  requestType: PrivacyRequestType
  verificationMethod: string
  status: PrivacyRequestStatus
  targetScopes: PrivacyTargetScope[]
  summary: string
}

export const PRIVACY_REQUEST_TYPES: readonly PrivacyRequestType[] = ['correction', 'deletion', 'disclosure']
export const PRIVACY_REQUEST_STATUSES: readonly PrivacyRequestStatus[] = ['received', 'in_progress', 'completed', 'rejected']
export const PRIVACY_TARGET_SCOPES: readonly PrivacyTargetScope[] = [
  'customer_ledger',
  'questionnaires',
  'reservations',
  'roster',
  'sheets_sync',
  'backups',
]

export const PRIVACY_REQUEST_TYPE_LABELS: Record<PrivacyRequestType, string> = {
  correction: '訂正',
  deletion: '削除',
  disclosure: '開示',
}

export const PRIVACY_REQUEST_STATUS_LABELS: Record<PrivacyRequestStatus, string> = {
  received: '受付済',
  in_progress: '対応中',
  completed: '完了',
  rejected: '対応不可・却下',
}

export const PRIVACY_TARGET_SCOPE_LABELS: Record<PrivacyTargetScope, string> = {
  customer_ledger: '顧客台帳（正本）',
  questionnaires: '問診・同意記録',
  reservations: '予約記録',
  roster: '名簿',
  sheets_sync: 'Google Sheets 同期先',
  backups: 'バックアップ・暗号化CSV',
}

const MAX_ENTRIES = 50

function isValidEntry(value: unknown): value is PrivacyRequestEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.id === 'string' &&
    typeof v.recordedAt === 'string' &&
    typeof v.recordedBy === 'string' &&
    PRIVACY_REQUEST_TYPES.includes(v.requestType as PrivacyRequestType) &&
    typeof v.verificationMethod === 'string' &&
    PRIVACY_REQUEST_STATUSES.includes(v.status as PrivacyRequestStatus) &&
    Array.isArray(v.targetScopes) &&
    v.targetScopes.every((s) => PRIVACY_TARGET_SCOPES.includes(s as PrivacyTargetScope)) &&
    typeof v.summary === 'string'
  )
}

export function parsePrivacyRequestLogs(raw?: string): PrivacyRequestEntry[] {
  if (!raw || !raw.trim()) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isValidEntry)
  } catch {
    return []
  }
}

export function validatePrivacyRequestInput(
  raw: unknown,
): { ok: true; data: PrivacyRequestInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '対応記録の形式が不正です' }
  }
  const v = raw as Record<string, unknown>
  if (!PRIVACY_REQUEST_TYPES.includes(v.requestType as PrivacyRequestType)) {
    return { ok: false, error: '依頼種別（訂正・削除・開示）が不正です' }
  }
  if (!PRIVACY_REQUEST_STATUSES.includes(v.status as PrivacyRequestStatus)) {
    return { ok: false, error: '対応状況が不正です' }
  }
  const verificationMethod = typeof v.verificationMethod === 'string' ? v.verificationMethod.trim() : ''
  if (!verificationMethod || verificationMethod.length > 120) {
    return { ok: false, error: '本人確認方法を1〜120文字で入力してください' }
  }
  if (!Array.isArray(v.targetScopes) || v.targetScopes.length === 0) {
    return { ok: false, error: '対象範囲を1つ以上選択してください' }
  }
  const uniqueScopes = Array.from(new Set(v.targetScopes)).filter((s): s is PrivacyTargetScope =>
    PRIVACY_TARGET_SCOPES.includes(s as PrivacyTargetScope),
  )
  if (uniqueScopes.length !== v.targetScopes.length) {
    return { ok: false, error: '対象範囲の指定が不正です' }
  }
  const summary = typeof v.summary === 'string' ? v.summary.trim() : ''
  if (!summary || summary.length > 300) {
    return { ok: false, error: '対応内容・回答メモを1〜300文字で入力してください' }
  }
  return {
    ok: true,
    data: {
      requestType: v.requestType as PrivacyRequestType,
      verificationMethod,
      status: v.status as PrivacyRequestStatus,
      targetScopes: uniqueScopes,
      summary,
    },
  }
}

export function appendPrivacyRequestLog(
  raw: string | undefined,
  input: PrivacyRequestInput,
  recordedBy: string,
  now = new Date().toISOString(),
): { serialized: string; entry: PrivacyRequestEntry; logs: PrivacyRequestEntry[] } {
  const existing = parsePrivacyRequestLogs(raw)
  const entry: PrivacyRequestEntry = {
    id: `PR-${existing.length + 1}-${now}`,
    recordedAt: now,
    recordedBy: recordedBy.trim() || 'スタッフ',
    requestType: input.requestType,
    verificationMethod: input.verificationMethod,
    status: input.status,
    targetScopes: input.targetScopes,
    summary: input.summary,
  }
  const logs = [...existing, entry].slice(-MAX_ENTRIES)
  return { serialized: JSON.stringify(logs), entry, logs }
}

export interface CustomerDataInventory {
  customerId: string
  reservationIds: string[]
  questionnaireIds: string[]
  rosterIds: string[]
  /** 削除・訂正時に確認が必要な複製・バックアップ対象 */
  replicaScopes: PrivacyTargetScope[]
}

/**
 * 特定顧客の訂正・削除を受理した際に影響範囲（正本・関連記録・複製/バックアップ）を一覧化する。
 * 他顧客のデータは含めない。
 */
export function buildCustomerDataInventory(
  customerId: string,
  records: {
    reservations: Pick<Reservation, 'id' | 'customerId'>[]
    questionnaires: Pick<QuestionnaireData, 'id' | 'customerId'>[]
    roster: Pick<RosterEntry, 'id' | 'customerId'>[]
  },
): CustomerDataInventory {
  return {
    customerId,
    reservationIds: records.reservations
      .filter((r) => r.customerId === customerId)
      .map((r) => r.id),
    questionnaireIds: records.questionnaires
      .filter((q) => q.customerId === customerId)
      .map((q) => q.id),
    rosterIds: records.roster
      .filter((entry) => entry.customerId === customerId)
      .map((entry) => entry.id),
    replicaScopes: ['sheets_sync', 'backups'],
  }
}
