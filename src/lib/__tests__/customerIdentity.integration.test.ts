/**
 * 名寄せ・本人確認を、実際の PostgreSQL で確かめる統合テスト（Issue #113）。
 * 照合候補を絞り込む SQL、行ロック、同時送信は、模型のDB（customerIdentityPostgres.test.ts）では確かめられない。
 *
 * 実行: npm run test:postgres（使い捨てのDBを自動で用意する）
 * TEST_DATABASE_URL がないとき（通常の npm test）は、すべてスキップする。
 *
 * 注意: このテストは接続先のテーブルを毎回空にする。手元の *_test データベース以外には接続しない。
 */
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Customer, RosterEntry } from '@/types'
import { DataStoreError } from '@/lib/dataStoreErrors'
import type { CheckinQrDecision } from '@/lib/dataStore'
import { isActiveParticipantQuestionnaire } from '@/lib/questionnaireCompletion'
import { query, withTransaction } from '@/lib/db'
import {
  addCustomer,
  addRoster,
  checkInRoster,
  consumeCheckinQr,
  getCustomers,
  getQuestionnaires,
  getRoster,
  recordCheckinVisit,
  registerQuestionnaireAsNewCustomer,
  resolveQuestionnaireForCustomer,
  submitPublicQuestionnaire,
  updateQuestionnaireParticipantStatus,
} from '@/lib/postgresStore'
import { assertDisposableDatabase } from '../../../scripts/lib/disposable-database.mjs'
import { taroCustomer, taroForm } from './identityFixtures'

const url = process.env.TEST_DATABASE_URL
const TOKEN = 'integration-token-with-at-least-128-bits'

/** 台帳の1行。手がかりを1つずつ試せるように、連絡先と生年月日は太郎さんと別の値にしておく */
const ledger = (overrides: Partial<Customer> = {}): Customer => taroCustomer({
  email: 'someone@example.com',
  phone: '08000000000',
  birthDate: '',
  countedReservationIds: '[]',
  ...overrides,
})

async function addReservationRow(id: string, guestCount = 3) {
  await query(
    `INSERT INTO reservations (id, created_at, updated_at, guest_name, guest_phone, guest_email, dive_date,
       time_slot, course_name, guest_count, status, channel, questionnaire_token, questionnaire_token_expires_at)
     VALUES ($1, now(), now(), '山田 太郎', '090-1234-5678', 'taro@example.com', to_char(now() AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD'),
       'am', 'ファンダイブ', $2, 'STS-03', 'web', $3, now() + interval '1 day')`,
    [id, guestCount, `${TOKEN}-${id}`],
  )
}

const submit = (overrides: Record<string, unknown> = {}, reservationId = 'R-IT-1', submissionId: string = randomUUID()) =>
  submitPublicQuestionnaire({
    reservationId,
    reservationToken: `${TOKEN}-${reservationId}`,
    submissionId,
    formData: { ...taroForm, ...overrides } as never,
  })

const customerIds = async () => (await getCustomers()).map((customer) => customer.id).sort()

describe.skipIf(!url)('PostgreSQL 統合テスト：名寄せと本人確認', () => {
  beforeEach(async () => {
    assertDisposableDatabase(url!)
    process.env.DATABASE_URL = url
    await query('TRUNCATE customers, reservations, legacy_questionnaire_exclusions CASCADE')
    await addReservationRow('R-IT-1')
  })

  afterAll(async () => {
    const holder = globalThis as { umibudouPostgresPool?: { end(): Promise<void> } }
    await holder.umibudouPostgresPool?.end()
    delete holder.umibudouPostgresPool
  })

  describe('照合候補の SQL', () => {
    it.each([
      ['全角の電話番号', { phone: '０９０－１２３４－５６７８' }],
      ['+81 表記の電話番号', { phone: '+81 90-1234-5678' }],
      ['0081 表記の電話番号', { phone: '0081-90-1234-5678' }],
      ['大文字のメール', { email: 'TARO@EXAMPLE.COM' }],
      ['全角のメール', { email: 'ｔａｒｏ＠ｅｘａｍｐｌｅ．ｃｏｍ' }],
      ['前後に空白のあるメール', { email: '　taro@example.com\t' }],
      ['生年月日 1990/1/1', { birthDate: '1990/1/1' }],
      ['生年月日 1990年1月1日', { birthDate: '1990年1月1日' }],
      ['生年月日 1990.01.01', { birthDate: '1990.01.01' }],
      ['全角の生年月日', { birthDate: '１９９０－０１－０１' }],
    ])('%s でも候補に入り、二重登録せずに本人確認へ回す', async (_, clue) => {
      await addCustomer(ledger(clue))

      const { questionnaire, requiresStaffReview } = await submit()

      expect(await customerIds()).toEqual(['C-0001'])
      expect(requiresStaffReview).toBe(true)
      expect(questionnaire.staffReviewNotes).toContain('C-0001')
    })

    it('氏名が同じでも、メール・電話番号・生年月日のどれも一致しない顧客は候補に入れない', async () => {
      // 候補に入ると氏名の一致で「要対応」になるため、新規登録になれば SQL が除いたと分かる
      await addCustomer(ledger({ phone: '09012345679', email: 'taro@example.co', birthDate: '1990-01-02' }))

      const { questionnaire, requiresStaffReview } = await submit()

      expect(requiresStaffReview).toBe(false)
      expect(questionnaire.customerId).not.toBe('C-0001')
      expect(await customerIds()).toHaveLength(2)
    })

    // SQL と JavaScript（findCustomerCandidates）の両方で除いている。ここでは、実際の列を通した結果を確かめる
    it('統合して無効にした顧客は、手がかりが一致しても候補に入れない', async () => {
      await addCustomer(ledger({ id: 'C-0002' }))
      await addCustomer(ledger({ email: 'taro@example.com', birthDate: '1990-01-01' }))
      await query("UPDATE customers SET merged_into_customer_id = 'C-0002', merged_at = now() WHERE id = 'C-0001'")

      const { questionnaire, requiresStaffReview } = await submit()

      expect(requiresStaffReview).toBe(false)
      expect(['C-0001', 'C-0002']).not.toContain(questionnaire.customerId)
    })

    it('メール・生年月日・氏名がそろえば、自動で紐付ける', async () => {
      await addCustomer(ledger({ email: 'Taro@Example.com', birthDate: '1990/01/01' }))

      const { questionnaire } = await submit()

      expect(questionnaire.customerId).toBe('C-0001')
      expect(await customerIds()).toEqual(['C-0001'])
    })
  })

  describe('スタッフの本人確認', () => {
    const duplicated = () => ledger({ email: 'taro@example.com', birthDate: '1990-01-01' })

    it('選んだ顧客へだけ反映し、別の顧客への反映は紐付け先を返して断る', async () => {
      await addCustomer(duplicated())
      await addCustomer({ ...duplicated(), id: 'C-0009' })
      const { questionnaire } = await submit()
      expect(questionnaire.customerId).toBeUndefined()

      const resolved = await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0009')

      expect(resolved.status).toBe('resolved')
      expect((await getQuestionnaires())[0]).toMatchObject({ customerId: 'C-0009', staffReviewStatus: '確認済' })
      expect(await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0001'))
        .toEqual({ status: 'customer_conflict', customerId: 'C-0009' })
    })

    it('別人と判断したら新規顧客を1回だけ登録する', async () => {
      await addCustomer(ledger({ email: 'taro@example.com' }))
      const { questionnaire } = await submit({ firstName: '花子', firstNameKana: 'ハナコ', birthDate: '2015-04-04' })

      const registered = await registerQuestionnaireAsNewCustomer(questionnaire.id)

      expect(registered.status).toBe('resolved')
      expect(await customerIds()).toHaveLength(2)
      expect((await registerQuestionnaireAsNewCustomer(questionnaire.id)).status).toBe('not_pending')
      expect(await customerIds()).toHaveLength(2)
    })

    it('「新規顧客として登録」を同時に2回押しても、顧客は1人だけ増える', async () => {
      await addCustomer(ledger({ email: 'taro@example.com' }))
      const { questionnaire } = await submit({ firstName: '花子', firstNameKana: 'ハナコ', birthDate: '2015-04-04' })

      const results = await Promise.all([
        registerQuestionnaireAsNewCustomer(questionnaire.id),
        registerQuestionnaireAsNewCustomer(questionnaire.id),
      ])

      expect(results.map((result) => result.status).sort()).toEqual(['not_pending', 'resolved'])
      expect(await customerIds()).toHaveLength(2)
    })
  })

  describe('受付・本人確認の順序（Issue #116・#119・#120）', () => {
    const duplicated = () => ledger({ email: 'taro@example.com', birthDate: '1990-01-01' })
    const receive = async (questionnaireId: string, customerId = '') => {
      await addRoster({
        id: `L-${randomUUID()}`, diveDate: new Date().toISOString().slice(0, 10), reservationId: 'R-IT-1',
        questionnaireId, customerId, name: '山田 太郎', nameKana: 'ヤマダ タロウ', birthDate: '1990-01-01', age: 36,
        gender: 'male', address: '', phone: '', emergencyContact: '', emergencyPhone: '', course: '', staffName: '',
        checkedInAt: new Date().toISOString(), checkInMethod: '手動照合',
      })
      await recordCheckinVisit(questionnaireId)
    }
    const customer = async (id: string) => (await getCustomers()).find((item) => item.id === id)!

    it('本人確認の前に受付した名簿にも、決まった顧客IDが入る（#116）', async () => {
      await addCustomer(duplicated())
      await addCustomer({ ...duplicated(), id: 'C-0009' })
      const { questionnaire } = await submit()
      await receive(questionnaire.id)
      expect((await getRoster())[0].customerId).toBeFalsy()

      await resolveQuestionnaireForCustomer(questionnaire.id, 'C-0009')

      expect((await getRoster())[0].customerId).toBe('C-0009')
    })

    it('同じ日の古い問診を後から本人確認しても、新しい申告を巻き戻さない（#119）', async () => {
      await addCustomer(duplicated())
      await addCustomer({ ...duplicated(), id: 'C-0009' })
      const older = await submit({ totalDives: 3 })
      const newer = await submit({ totalDives: 50 })

      await resolveQuestionnaireForCustomer(newer.questionnaire.id, 'C-0001')
      await resolveQuestionnaireForCustomer(older.questionnaire.id, 'C-0001')

      expect((await customer('C-0001')).totalDives).toBe(50)
    })

    it('受付済みの予約へ新しい問診が届いたら、申告は反映し、来店は1回のまま（#120）', async () => {
      await addCustomer(duplicated())
      const first = await submit({ totalDives: 10 })
      await receive(first.questionnaire.id, 'C-0001')
      const visits = (await customer('C-0001')).visitCount

      const second = await submit({ totalDives: 11 })
      expect(await customer('C-0001')).toMatchObject({ totalDives: 11, visitCount: visits })

      await receive(second.questionnaire.id, 'C-0001')
      expect((await customer('C-0001')).visitCount).toBe(visits)
    })
  })

  describe('参加者交代と受付の同時操作', () => {
    const replacementToken = 'test-replacement-' + randomUUID()
    const updateParticipant = (questionnaireId: string, participantStatus: 'active' | 'cancelled' | 'replaced') =>
      updateQuestionnaireParticipantStatus({
        questionnaireId,
        participantStatus,
        ...(participantStatus === 'replaced'
          ? { replacementToken, replacementTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString() }
          : {}),
      })
    const checkIn = (
      questionnaireId: string,
      checkInMethod: RosterEntry['checkInMethod'] = '手動照合',
      requireConfirmedReservation = false,
    ) =>
      checkInRoster(questionnaireId, (questionnaire, reservation, existing) => {
        if (!questionnaire || !reservation || !isActiveParticipantQuestionnaire(questionnaire)) {
          return { error: '枠外の参加者は受付できません' }
        }
        return {
          entry: existing ?? {
            id: `L-${randomUUID()}`, questionnaireId, reservationId: reservation.id, diveDate: reservation.diveDate,
            customerId: questionnaire.customerId ?? '', name: '山田 太郎', nameKana: 'ヤマダ タロウ',
            birthDate: '1990-01-01', age: 36, gender: 'male', address: '', phone: '', emergencyContact: '',
            emergencyPhone: '', course: '', staffName: '', checkedInAt: new Date().toISOString(), checkInMethod,
          },
        }
      }, { requireConfirmedReservation })

    it('受付待ちからの原子的な名簿追加は予約の確定状態を再確認する', async () => {
      const { questionnaire } = await submit()
      await query("UPDATE reservations SET status = 'STS-02' WHERE id = $1", [questionnaire.reservationId])

      await expect(checkIn(questionnaire.id, '手動照合', true))
        .rejects.toEqual(new DataStoreError('reservation_not_confirmed'))
      expect(await getRoster()).toEqual([])
      expect((await getQuestionnaires())[0].qrUsed).toBe(false)

      await query("UPDATE reservations SET status = 'STS-03' WHERE id = $1", [questionnaire.reservationId])
      await expect(checkIn(questionnaire.id, '手動照合', true)).resolves.toMatchObject({ ok: true })
      expect(await getRoster()).toHaveLength(1)
    })

    const decideQr: CheckinQrDecision = (questionnaire, reservation) => {
      if (!questionnaire || !reservation) return { error: '受付QRが見つかりません', status: 404 }
      if (!isActiveParticipantQuestionnaire(questionnaire)) return { error: '枠外の参加者です', status: 409 }
      return { questionnaireId: questionnaire.id, alreadyCheckedIn: Boolean(questionnaire.qrUsed) }
    }

    it('他の処理が予約をロックして交代を確定した後は、QRを使用済みにしない', async () => {
      const { questionnaire } = await submit()
      const outcome = await withTransaction(async (client) => {
        await client.query('SELECT id FROM reservations WHERE id = $1 FOR NO KEY UPDATE', [questionnaire.reservationId])
        const pending = consumeCheckinQr(questionnaire.qrToken!, decideQr)
        const finishedBeforeChange = await Promise.race([pending, delay(150)])
        await client.query("UPDATE questionnaires SET participant_status = 'replaced' WHERE id = $1", [questionnaire.id])
        return { pending, finishedBeforeChange }
      })

      expect(outcome.finishedBeforeChange).toBeUndefined()
      expect(await outcome.pending).toMatchObject({ status: 409 })
      expect((await getQuestionnaires())[0]).toMatchObject({ participantStatus: 'replaced', qrUsed: false })
    })

    it('同じQRの同時消費は一度だけ書き込み、その後の交代を拒否する', async () => {
      const { questionnaire } = await submit()
      const results = await Promise.all([
        consumeCheckinQr(questionnaire.qrToken!, decideQr),
        consumeCheckinQr(questionnaire.qrToken!, decideQr),
      ])

      expect(results).toEqual(expect.arrayContaining([
        { questionnaireId: questionnaire.id, alreadyCheckedIn: false },
        { questionnaireId: questionnaire.id, alreadyCheckedIn: true },
      ]))
      expect((await updateParticipant(questionnaire.id, 'replaced')).status).toBe('conflict')
    })

    it('予約と顧客の外部キー検証を待たずに手動復旧を保存する', async () => {
      const { questionnaire } = await submit()
      expect(questionnaire.customerId).toBeDefined()
      const deadline = new AbortController()
      try {
        const attempt = await withTransaction(async (client) => {
          await client.query('SELECT id FROM reservations WHERE id = $1 FOR KEY SHARE', [questionnaire.reservationId])
          await client.query('SELECT id FROM customers WHERE id = $1 FOR KEY SHARE', [questionnaire.customerId])
          const pending = checkIn(questionnaire.id, '手動復旧')
          const whileReferenced = await Promise.race([pending, delay(2000, undefined, { signal: deadline.signal })])
          return { pending, whileReferenced }
        })

        const result = await attempt.pending
        expect(attempt.whileReferenced).toEqual(result)
        expect(result).toMatchObject({ ok: true, visit: 'counted', entry: { checkInMethod: '手動復旧' } })
        expect((await getRoster())[0].checkInMethod).toBe('手動復旧')
      } finally {
        deadline.abort()
      }
    })

    it.each([
      ['一部キャンセル済み', "participant_status = 'cancelled'"],
      ['交代済み', "participant_status = 'replaced'"],
      ['受付済み', 'qr_used = true'],
      ['QR期限切れ', "qr_expires_at = now() - interval '1 minute'"],
    ])('共有URLの再送では%sの受付QRを返さない', async (_, update) => {
      const submissionId = randomUUID()
      const { questionnaire } = await submit({}, 'R-IT-1', submissionId)
      await query(`UPDATE questionnaires SET ${update} WHERE id = $1`, [questionnaire.id])

      await expect(submit({}, 'R-IT-1', submissionId))
        .rejects.toEqual(new DataStoreError('questionnaire_replay_unavailable'))
    })

    it('旧ストアから取り込まれた未完了票の再送は完了扱いにしない', async () => {
      const submissionId = randomUUID()
      const { questionnaire } = await submit({}, 'R-IT-1', submissionId)
      await query("UPDATE questionnaires SET submission_state = 'pending' WHERE id = $1", [questionnaire.id])

      await expect(submit({}, 'R-IT-1', submissionId))
        .rejects.toEqual(new DataStoreError('questionnaire_replay_incomplete'))
      expect((await getQuestionnaires())[0].submissionState).toBe('pending')
    })

    it('1名予約の移行済み未完了票を残して専用リンクから再提出できる', async () => {
      await query("UPDATE reservations SET guest_count = 1, dive_date = (CURRENT_DATE + 1)::text WHERE id = 'R-IT-1'")
      const { questionnaire } = await submit()
      const recovery = {
        questionnaireId: questionnaire.id,
        participantStatus: 'replaced',
        replacementToken,
        requirePendingSubmission: true,
      } as const
      await expect(updateQuestionnaireParticipantStatus(recovery)).resolves.toMatchObject({ status: 'conflict' })
      await query("UPDATE questionnaires SET submission_state = 'pending', qr_used = true WHERE id = $1", [questionnaire.id])
      await expect(updateQuestionnaireParticipantStatus(recovery)).resolves.toMatchObject({
        status: 'updated',
        questionnaire: { id: questionnaire.id, submissionState: 'pending', participantStatus: 'replaced' },
      })
      await expect(submit()).rejects.toEqual(new DataStoreError('reservation_guest_limit'))

      const replacement = await submitPublicQuestionnaire({
        reservationId: questionnaire.reservationId,
        reservationToken: `${TOKEN}-${questionnaire.reservationId}`,
        replacementToken,
        submissionId: randomUUID(),
        formData: { ...taroForm, gender: 'male', sleepHours: null, condition: 'good', lastDiveDate: '' },
      })
      expect(replacement.questionnaire).toMatchObject({ submissionState: 'complete', qrUsed: false })
      expect(await getQuestionnaires()).toContainEqual(expect.objectContaining({
        id: questionnaire.id,
        submissionState: 'pending',
        replacementUsedByQuestionnaireId: replacement.questionnaire.id,
      }))
    })

    it('期限切れで未使用の再提出リンクを最新の予約日で再発行する', async () => {
      await query("UPDATE reservations SET guest_count = 1, dive_date = (CURRENT_DATE + 1)::text WHERE id = 'R-IT-1'")
      const { questionnaire } = await submit()
      await query("UPDATE questionnaires SET submission_state = 'pending' WHERE id = $1", [questionnaire.id])
      const recovery = {
        questionnaireId: questionnaire.id, participantStatus: 'replaced', replacementToken, requirePendingSubmission: true,
      } as const
      await expect(updateQuestionnaireParticipantStatus(recovery)).resolves.toMatchObject({ status: 'updated' })

      const reissue = { ...recovery, replacementToken: `${replacementToken}-new` }
      await expect(updateQuestionnaireParticipantStatus(reissue)).resolves.toMatchObject({ status: 'conflict' })
      await query("UPDATE questionnaires SET replacement_token_expires_at = now() - interval '1 minute' WHERE id = $1", [questionnaire.id])
      await query("UPDATE reservations SET dive_date = (CURRENT_DATE + 2)::text WHERE id = 'R-IT-1'")
      await expect(updateQuestionnaireParticipantStatus(reissue)).resolves.toMatchObject({
        status: 'updated', questionnaire: { replacementToken: reissue.replacementToken },
      })
      await expect(submit()).rejects.toEqual(new DataStoreError('reservation_guest_limit'))
    })

    it('同時に交代を登録しても元の参加者が名簿に追加される場合は交代を拒む', async () => {
      const { questionnaire } = await submit()

      const [checkInResult, replacement] = await Promise.all([
        checkIn(questionnaire.id),
        updateParticipant(questionnaire.id, 'replaced'),
      ])

      if ('error' in checkInResult) {
        expect(replacement.status).toBe('updated')
        expect(await getRoster()).toEqual([])
      } else {
        expect(replacement.status).toBe('conflict')
        expect((await getRoster()).map((entry) => entry.questionnaireId)).toEqual([questionnaire.id])
        expect((await getQuestionnaires())[0].qrUsed).toBe(true)
        expect(await checkIn(questionnaire.id)).toMatchObject({ ok: true, alreadyExists: true })
      }
    })

    it('交代先の問診をキャンセルすると同じ送信IDでもQRは再発行できない', async () => {
      await query("UPDATE reservations SET dive_date = (CURRENT_DATE + 1)::text WHERE id = 'R-IT-1'")
      const { questionnaire } = await submit()
      expect((await updateParticipant(questionnaire.id, 'replaced')).status).toBe('updated')
      const input = {
        reservationId: questionnaire.reservationId,
        reservationToken: `${TOKEN}-${questionnaire.reservationId}`,
        replacementToken,
        submissionId: randomUUID(),
        formData: { ...taroForm, gender: 'male', sleepHours: null, condition: 'good', lastDiveDate: '' } as const,
      }
      const replacement = await submitPublicQuestionnaire(input)
      expect((await updateParticipant(replacement.questionnaire.id, 'cancelled')).status).toBe('updated')
      await expect(submitPublicQuestionnaire(input)).rejects.toEqual(new DataStoreError('replacement_token_used'))
    })

    it('交代枠の送信と有効復帰を同時に行っても、成功するのは片方だけ', async () => {
      await query("UPDATE reservations SET dive_date = to_char(now() + interval '1 day', 'YYYY-MM-DD') WHERE id = 'R-IT-1'")
      const { questionnaire } = await submit()
      expect((await updateParticipant(questionnaire.id, 'replaced')).status).toBe('updated')

      const [restored, submitted] = await Promise.allSettled([
        updateParticipant(questionnaire.id, 'active'),
        submitPublicQuestionnaire({
          reservationId: questionnaire.reservationId,
          reservationToken: `${TOKEN}-${questionnaire.reservationId}`,
          replacementToken,
          submissionId: randomUUID(),
          formData: { ...taroForm, gender: 'male', sleepHours: null, condition: 'good', lastDiveDate: '' },
        }),
      ])

      expect(restored.status).toBe('fulfilled')
      if (restored.status === 'fulfilled' && restored.value.status === 'updated') {
        expect(submitted.status).toBe('rejected')
        if (submitted.status === 'rejected') {
          expect(submitted.reason).toEqual(new DataStoreError('reservation_not_found'))
        }
        expect(await getQuestionnaires()).toHaveLength(1)
      } else {
        expect(restored).toMatchObject({ status: 'fulfilled', value: { status: 'conflict' } })
        expect(submitted).toMatchObject({ status: 'fulfilled', value: { status: 'saved' } })
        expect(await getQuestionnaires()).toHaveLength(2)
      }
    })
  })

  describe('同時の送信', () => {
    it('移行時に隔離した問診票IDを次の回答者に再発行しない', async () => {
      await query("INSERT INTO legacy_questionnaire_exclusions (id, reservation_id) VALUES ('M-0042', 'R-IT-1')")

      const { questionnaire } = await submit()

      expect(questionnaire.id).toBe('M-0043')
    })

    it('同じ初めてのお客様が2つの予約へ同時に提出しても、顧客は1人', async () => {
      await addReservationRow('R-IT-2')

      const [first, second] = await Promise.all([submit({}, 'R-IT-1'), submit({}, 'R-IT-2')])

      expect(await customerIds()).toHaveLength(1)
      expect(first.questionnaire.customerId).toBe(second.questionnaire.customerId)
    })

    it('同じ送信IDが同時に届いても、問診票も顧客も1件', async () => {
      const submissionId = randomUUID()

      const results = await Promise.all([submit({}, 'R-IT-1', submissionId), submit({}, 'R-IT-1', submissionId)])

      expect(results.map((result) => result.status).sort()).toEqual(['replayed', 'saved'])
      expect(await getQuestionnaires()).toHaveLength(1)
      expect(await customerIds()).toHaveLength(1)
    })
  })
})
