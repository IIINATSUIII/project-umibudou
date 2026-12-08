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
import type { Customer } from '@/types'
import { query } from '@/lib/db'
import {
  addCustomer,
  addRoster,
  getCustomers,
  getQuestionnaires,
  getRoster,
  recordCheckinVisit,
  registerQuestionnaireAsNewCustomer,
  resolveQuestionnaireForCustomer,
  submitPublicQuestionnaire,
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
     VALUES ($1, now(), now(), '山田 太郎', '090-1234-5678', 'taro@example.com', to_char(now(), 'YYYY-MM-DD'),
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
    await query('TRUNCATE customers, reservations CASCADE')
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

  describe('同時の送信', () => {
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
