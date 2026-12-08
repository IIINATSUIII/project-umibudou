/**
 * 問診票の完了画面で、受付QRを再表示するための送信IDを端末に残す処理（Issue #111）。
 * 共有端末で次の参加者に前の参加者の受付QRを出さないこと、問診URLの再発行後も
 * 送信IDが残ること、旧形式（問診URLごとの1件）から移行できることを確認する。
 */
import { describe, expect, it } from 'vitest'
import {
  MAX_COMPLETED_SUBMISSIONS,
  forgetCompletedSubmission,
  legacyCompletedSubmissionKey,
  readCompletedSubmissions,
  rememberCompletedSubmission,
} from '../questionnaireCompletedSubmission'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const aliceId = id(1)
const bobId = id(2)

function memoryStorage() {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
  return { values, storage: () => storage }
}

const broken = () => {
  throw new DOMException('storage disabled', 'SecurityError')
}

describe('completed submission storage', () => {
  it('reads back the ID saved after a successful submission', () => {
    const { storage } = memoryStorage()

    rememberCompletedSubmission(aliceId, storage)

    expect(readCompletedSubmissions('token-a', storage)).toEqual([aliceId])
  })

  it('keeps the saved ID when the questionnaire URL is reissued', () => {
    const { storage } = memoryStorage()
    rememberCompletedSubmission(aliceId, storage)

    expect(readCompletedSubmissions('reissued-token', storage)).toEqual([aliceId])
  })

  it('does not show the previous participant QR on a shared device', () => {
    const { storage } = memoryStorage()

    // 1人目の送信成功 → 次の参加者の入力開始（表示中の送信IDを消す） → 2人目の送信成功
    rememberCompletedSubmission(aliceId, storage)
    forgetCompletedSubmission(aliceId, storage)
    expect(readCompletedSubmissions('token-a', storage)).toEqual([])
    rememberCompletedSubmission(bobId, storage)

    expect(readCompletedSubmissions('token-a', storage)).toEqual([bobId])
  })

  it('forgets only the given ID', () => {
    const { storage } = memoryStorage()
    rememberCompletedSubmission(aliceId, storage)
    rememberCompletedSubmission(bobId, storage)

    forgetCompletedSubmission(aliceId, storage)

    expect(readCompletedSubmissions(undefined, storage)).toEqual([bobId])
  })

  it('keeps the newest IDs first without duplicates, up to the limit', () => {
    const { storage } = memoryStorage()
    for (let n = 1; n <= MAX_COMPLETED_SUBMISSIONS + 2; n += 1) rememberCompletedSubmission(id(n), storage)
    rememberCompletedSubmission(id(MAX_COMPLETED_SUBMISSIONS), storage)

    const saved = readCompletedSubmissions(undefined, storage)

    expect(saved).toHaveLength(MAX_COMPLETED_SUBMISSIONS)
    expect(saved[0]).toBe(id(MAX_COMPLETED_SUBMISSIONS))
    expect(new Set(saved).size).toBe(saved.length)
    expect(saved).not.toContain(id(1))
  })

  it('moves the legacy per-URL ID into the device-wide list', () => {
    const { storage, values } = memoryStorage()
    rememberCompletedSubmission(bobId, storage)
    values.set(legacyCompletedSubmissionKey('token-a'), aliceId)

    expect(readCompletedSubmissions('token-a', storage)).toEqual([bobId, aliceId])
    expect(values.has(legacyCompletedSubmissionKey('token-a'))).toBe(false)
    expect(readCompletedSubmissions('reissued-token', storage)).toEqual([bobId, aliceId])
  })

  it('drops a malformed legacy value', () => {
    const { storage, values } = memoryStorage()
    values.set(legacyCompletedSubmissionKey('token-a'), 'qr-reception-token')

    expect(readCompletedSubmissions('token-a', storage)).toEqual([])
    expect(values.has(legacyCompletedSubmissionKey('token-a'))).toBe(false)
  })

  it.each(['not json', '{"id":1}', '["not-a-uuid", 3, null]'])('ignores a saved list that is not submission IDs: %j', (saved) => {
    const { storage, values } = memoryStorage()
    values.set('questionnaire-completed-submissions', saved)

    expect(readCompletedSubmissions('token-a', storage)).toEqual([])
  })

  it('does not save a value that is not a submission ID', () => {
    const { storage, values } = memoryStorage()

    rememberCompletedSubmission('qr-reception-token', storage)

    expect(values.size).toBe(0)
  })

  it('does not throw when browser storage is unavailable', () => {
    expect(readCompletedSubmissions('token-a', broken)).toEqual([])
    expect(() => rememberCompletedSubmission(aliceId, broken)).not.toThrow()
    expect(() => forgetCompletedSubmission(aliceId, broken)).not.toThrow()
  })
})
