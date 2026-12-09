/**
 * 問診票を送信した本人の端末に、完了済みの送信IDだけを残す（Issue #111）。
 *
 * 問診URLはグループで共有されるため、受付QRと氏名は送信IDを添えた本人にだけ返る。
 * 端末には送信IDだけを保存し、回答内容は保存しない。
 *
 * - 問診URLを再発行してもQRを再表示できるよう、URLごとではなく端末全体で新しい順に保存する。
 *   別の予約の送信IDを送っても、サーバーは同じ予約の完了済み問診にしか一致させない。
 * - 送信IDはURLに載せず、ヘッダーで送る（アクセスログに残さないため）。
 * - 共有端末で次の参加者に前の参加者の受付QRを再表示しないよう、次の入力を始める時は表示中の送信IDを消す。
 */

/** 状態確認GETで送信IDを送るヘッダー（カンマ区切り・新しい順）。 */
export const SUBMISSION_IDS_HEADER = 'x-submission-ids'
/** 同じURLで未完了の送信を再送するための確認用。QRや氏名の表示資格には使わない。 */
export const PENDING_SUBMISSION_IDS_HEADER = 'x-pending-submission-ids'
/** 端末に残す・サーバーが受け付ける送信IDの上限。 */
export const MAX_COMPLETED_SUBMISSIONS = 5

const STORAGE_KEY = 'questionnaire-completed-submissions'
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
type StorageGetter = () => StorageLike

const browserStorage: StorageGetter = () => window.localStorage

/** 問診URLごとに1件だけ保存していた旧形式（PR #150）のキー。 */
export function legacyCompletedSubmissionKey(accessToken: string): string {
  return `questionnaire-completed-submission:${accessToken}`
}

function parse(saved: string | null): string[] {
  try {
    const value: unknown = JSON.parse(saved ?? '[]')
    if (!Array.isArray(value)) return []
    return value.filter((id): id is string => typeof id === 'string' && UUID_PATTERN.test(id))
  } catch {
    return []
  }
}

function save(storage: StorageLike, ids: string[]) {
  const unique = Array.from(new Set(ids)).slice(0, MAX_COMPLETED_SUBMISSIONS)
  if (unique.length) storage.setItem(STORAGE_KEY, JSON.stringify(unique))
  else storage.removeItem(STORAGE_KEY)
}

/**
 * 保存済みの送信IDを新しい順に返す。保存領域が使えない場合は空配列。
 * accessToken を渡すと、その問診URLの旧形式の保存を一覧へ移す。
 */
export function readCompletedSubmissions(
  accessToken?: string,
  storage: StorageGetter = browserStorage,
): string[] {
  try {
    const store = storage()
    const ids = parse(store.getItem(STORAGE_KEY))
    if (!accessToken) return ids.slice(0, MAX_COMPLETED_SUBMISSIONS)
    const legacyKey = legacyCompletedSubmissionKey(accessToken)
    const legacyId = store.getItem(legacyKey) ?? ''
    if (!legacyId) return ids.slice(0, MAX_COMPLETED_SUBMISSIONS)
    store.removeItem(legacyKey)
    if (!UUID_PATTERN.test(legacyId)) return ids.slice(0, MAX_COMPLETED_SUBMISSIONS)
    const migrated = [...ids.filter((id) => id !== legacyId), legacyId]
    save(store, migrated)
    return migrated.slice(0, MAX_COMPLETED_SUBMISSIONS)
  } catch {
    return []
  }
}

/** 送信に成功した送信IDを先頭に保存する。保存できなければ false を返す。 */
export function rememberCompletedSubmission(
  submissionId: string,
  storage: StorageGetter = browserStorage,
): boolean {
  if (!UUID_PATTERN.test(submissionId)) return false
  try {
    const store = storage()
    save(store, [submissionId, ...parse(store.getItem(STORAGE_KEY))])
    return true
  } catch {
    return false
  }
}

/** 送信IDを一覧から消す。保存領域が使えなくても例外にしない。 */
export function forgetCompletedSubmission(
  submissionId: string,
  storage: StorageGetter = browserStorage,
): void {
  if (!submissionId) return
  try {
    const store = storage()
    save(store, parse(store.getItem(STORAGE_KEY)).filter((id) => id !== submissionId))
  } catch {
    // Nothing else to clean up when storage is unavailable.
  }
}
