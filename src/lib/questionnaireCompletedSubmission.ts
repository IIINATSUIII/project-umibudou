/**
 * 問診票を送信した本人の端末に、完了済みの送信IDだけを残す（Issue #111）。
 *
 * 問診URLはグループで共有されるため、受付QRと氏名は送信IDを添えた本人にだけ返る。
 * 端末には送信IDだけを保存し、回答内容は保存しない。共有端末で次の参加者に
 * 前の参加者の受付QRを再表示しないよう、次の入力を始める時は消す。
 */

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type StorageReader = () => Pick<Storage, 'getItem'>
type StorageWriter = () => Pick<Storage, 'setItem' | 'removeItem'>

export function completedSubmissionKey(accessToken: string): string {
  return `questionnaire-completed-submission:${accessToken}`
}

/** 保存済みの送信IDを返す。形式が不正・保存領域が使えない場合は空文字。 */
export function readCompletedSubmission(
  key: string,
  storage: StorageReader = () => window.localStorage,
): string {
  try {
    const saved = storage().getItem(key) ?? ''
    return UUID_PATTERN.test(saved) ? saved : ''
  } catch {
    return ''
  }
}

/** 送信IDを保存する。空文字を渡すと削除する。保存領域が使えなくても例外にしない。 */
export function writeCompletedSubmission(
  key: string,
  submissionId: string,
  storage: StorageWriter = () => window.localStorage,
): void {
  try {
    if (submissionId) storage().setItem(key, submissionId)
    else storage().removeItem(key)
  } catch {
    // Without storage the QR is still shown now; staff can check in manually later.
  }
}
