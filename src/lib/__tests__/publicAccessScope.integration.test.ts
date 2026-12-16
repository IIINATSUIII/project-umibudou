/**
 * 公開API用の絞り込み読み込み（publicAccessScope / postgresStore）を、実際の PostgreSQL で確かめる。
 * 実行: npm run test:postgres。TEST_DATABASE_URL がないとき（通常の npm test）はスキップする。
 * 注意: 接続先のテーブルを空にする。手元の *_test データベース以外には接続しない。
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { query } from '@/lib/db'
import {
  getQuestionnaireAccessScope,
  getQuestionnaireBySubmissionId,
  getQuestionnairesByReservationId,
  getReservationById,
  submitPublicQuestionnaire,
} from '@/lib/postgresStore'
import { assertDisposableDatabase } from '../../../scripts/lib/disposable-database.mjs'
import { taroForm } from './identityFixtures'

const url = process.env.TEST_DATABASE_URL
const TOKEN = 'scope-token-with-at-least-128-bits'

async function addReservationRow(id: string) {
  await query(
    `INSERT INTO reservations (id, created_at, updated_at, guest_name, guest_phone, guest_email, dive_date,
       time_slot, course_name, guest_count, status, channel, questionnaire_token, questionnaire_token_expires_at)
     VALUES ($1, now(), now(), '山田 太郎', '090-1234-5678', 'taro@example.com', to_char(now() AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD'),
       'am', 'ファンダイブ', 3, 'STS-03', 'web', $2, now() + interval '1 day')`,
    [id, `${TOKEN}-${id}`],
  )
}

describe.skipIf(!url)('PostgreSQL 統合テスト：公開APIの絞り込み読み込み', () => {
  beforeEach(async () => {
    assertDisposableDatabase(url!)
    process.env.DATABASE_URL = url
    await query('TRUNCATE customers, reservations, legacy_questionnaire_exclusions CASCADE')
    await addReservationRow('R-SC-1')
    await addReservationRow('R-SC-2')
    for (const reservationId of ['R-SC-1', 'R-SC-2']) {
      await submitPublicQuestionnaire({
        reservationId,
        reservationToken: `${TOKEN}-${reservationId}`,
        submissionId: randomUUID(),
        formData: { ...taroForm } as never,
      })
    }
  })

  afterAll(async () => {
    const holder = globalThis as { umibudouPostgresPool?: { end(): Promise<void> } }
    await holder.umibudouPostgresPool?.end()
    delete holder.umibudouPostgresPool
  })

  it('共有トークンでは、その予約と予約の問診だけを返す', async () => {
    const scope = await getQuestionnaireAccessScope(`${TOKEN}-R-SC-1`)
    expect(scope.reservations.map((reservation) => reservation.id)).toEqual(['R-SC-1'])
    expect(scope.questionnaires).toHaveLength(1)
    expect(scope.questionnaires.every((questionnaire) => questionnaire.reservationId === 'R-SC-1')).toBe(true)
  })

  it('交代用トークンでは、交代元の予約の範囲を返す', async () => {
    const [source] = await getQuestionnairesByReservationId('R-SC-2')
    await query(
      `UPDATE questionnaires SET participant_status = 'replaced', replacement_token = $2,
         replacement_token_expires_at = now() + interval '1 day' WHERE id = $1`,
      [source.id, 'replacement-scope-token'],
    )
    const scope = await getQuestionnaireAccessScope('replacement-scope-token')
    expect(scope.reservations.map((reservation) => reservation.id)).toEqual(['R-SC-2'])
    expect(scope.questionnaires.map((questionnaire) => questionnaire.id)).toEqual([source.id])
  })

  it('送信IDで問診1件を読める', async () => {
    const [questionnaire] = await getQuestionnairesByReservationId('R-SC-1')
    expect((await getQuestionnaireBySubmissionId(questionnaire.submissionId!))?.id).toBe(questionnaire.id)
    expect(await getQuestionnaireBySubmissionId('00000000-0000-4000-8000-000000000000')).toBeUndefined()
  })

  it('一致しないトークンでは何も返さない', async () => {
    expect(await getQuestionnaireAccessScope('unknown-token')).toEqual({ reservations: [], questionnaires: [] })
    expect(await getReservationById('R-unknown')).toBeUndefined()
  })
})
