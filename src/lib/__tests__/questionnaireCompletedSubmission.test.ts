/**
 * 問診票の完了画面で、受付QRを再表示するための送信IDを端末に残す処理（Issue #111）。
 * 共有端末で次の参加者に前の参加者の受付QRを出さないことを確認する。
 */
import { describe, expect, it } from 'vitest'
import {
  completedSubmissionKey,
  readCompletedSubmission,
  writeCompletedSubmission,
} from '../questionnaireCompletedSubmission'

const aliceId = '00000000-0000-4000-8000-00000000a11c'
const bobId = '00000000-0000-4000-8000-000000000b0b'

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
  it('keys the saved ID by the questionnaire access token', () => {
    expect(completedSubmissionKey('token-a')).toBe('questionnaire-completed-submission:token-a')
    expect(completedSubmissionKey('token-a')).not.toBe(completedSubmissionKey('token-b'))
  })

  it('reads back the ID saved after a successful submission', () => {
    const { storage } = memoryStorage()
    const key = completedSubmissionKey('token-a')

    writeCompletedSubmission(key, aliceId, storage)

    expect(readCompletedSubmission(key, storage)).toBe(aliceId)
  })

  it('removes the ID when an empty value is written', () => {
    const { storage, values } = memoryStorage()
    const key = completedSubmissionKey('token-a')
    writeCompletedSubmission(key, aliceId, storage)

    writeCompletedSubmission(key, '', storage)

    expect(values.has(key)).toBe(false)
    expect(readCompletedSubmission(key, storage)).toBe('')
  })

  it('does not show the previous participant QR on a shared device', () => {
    const { storage } = memoryStorage()
    const key = completedSubmissionKey('token-a')

    // 1人目の送信成功 → 次の参加者の入力開始 → 2人目の送信成功
    writeCompletedSubmission(key, aliceId, storage)
    writeCompletedSubmission(key, '', storage)
    expect(readCompletedSubmission(key, storage)).toBe('')
    writeCompletedSubmission(key, bobId, storage)

    expect(readCompletedSubmission(key, storage)).toBe(bobId)
  })

  it('keeps IDs for different questionnaire URLs apart', () => {
    const { storage } = memoryStorage()
    writeCompletedSubmission(completedSubmissionKey('token-a'), aliceId, storage)

    expect(readCompletedSubmission(completedSubmissionKey('token-b'), storage)).toBe('')
  })

  it.each(['', 'not-a-uuid', 'qr-reception-token', `${aliceId}x`])('ignores a saved value that is not a submission ID: %j', (saved) => {
    const { storage, values } = memoryStorage()
    const key = completedSubmissionKey('token-a')
    values.set(key, saved)

    expect(readCompletedSubmission(key, storage)).toBe('')
  })

  it('does not throw when browser storage is unavailable', () => {
    const key = completedSubmissionKey('token-a')

    expect(readCompletedSubmission(key, broken)).toBe('')
    expect(() => writeCompletedSubmission(key, aliceId, broken)).not.toThrow()
    expect(() => writeCompletedSubmission(key, '', broken)).not.toThrow()
  })
})
