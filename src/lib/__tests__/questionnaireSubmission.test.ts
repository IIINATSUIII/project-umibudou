import { it, expect, beforeEach, afterEach, vi } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import os from 'os'
import type { QuestionnaireData, Reservation, Customer } from '@/types'

const memory = vi.hoisted(() => ({
  qs: [] as QuestionnaireData[], customers: [] as Customer[], reservations: [] as Reservation[],
  fail: '', afterWrite: false,
}))
vi.mock('@/lib/dataStore', () => {
  const write = async (name: string, action: () => void) => {
    const fail = memory.fail === name
    if (fail) memory.fail = ''
    if (fail && !memory.afterWrite) throw new Error('injected failure')
    action()
    if (fail) throw new Error('response lost after persistence')
  }
  return { store: {
    getQuestionnaires: async () => structuredClone(memory.qs),
    getCustomers: async () => structuredClone(memory.customers),
    getReservations: async () => structuredClone(memory.reservations),
    addQuestionnaire: async (q: QuestionnaireData) => write('addQuestionnaire', () => memory.qs.push(structuredClone(q))),
    addCustomer: async (c: Customer) => write('addCustomer', () => memory.customers.push(structuredClone(c))),
    updateCustomer: async (id: string, delta: Partial<Customer>) => write('updateCustomer', () => Object.assign(memory.customers.find(c => c.id === id)!, delta)),
    updateQuestionnaire: async (id: string, delta: Partial<QuestionnaireData>) => write(delta.submissionState ? 'complete' : 'linkQuestionnaire', () => Object.assign(memory.qs.find(q => q.id === id)!, delta)),
    updateReservation: async (id: string, delta: Partial<Reservation>) => write('linkReservation', () => Object.assign(memory.reservations.find(r => r.id === id)!, delta)),
  } }
})
import { saveSubmission, validateSubmission } from '../questionnaireSubmission'

export const validAnswers = {
  lastName:'山田',firstName:'太郎',lastNameKana:'ヤマダ',firstNameKana:'タロウ',
  birthDate:'1990-01-01',gender:'unanswered',postalCode:'9000001',address:'沖縄県那覇市',
  phone:'09012345678',email:'taro@example.com',emergencyName:'山田花子',emergencyRelation:'家族',emergencyPhone:'09087654321',
  heartDisease:false,hypertension:false,respiratoryDisease:false,earDisease:false,epilepsy:false,diabetes:false,
  pregnant:false,panicDisorder:false,latexAllergy:false,medication:false,medicationName:'',medicalCertificate:false,
  sleepCategory:'6時間以上',alcoholLastNight:false,alcoholToday:false,condition:'good',conditionDetails:'',flightWithin48h:false,
  hasCCard:false,cCardType:'未取得',cCardOrg:'',lastDivePeriod:'初めて',totalDives:null,
  agreeRisk:true,agreeMedical:true,agreePhoto:false,
}
let directory: string
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'odp-submission-test-'))
  vi.stubEnv('LOCAL_DATA_DIR', directory)
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL', '')
  memory.qs=[];memory.customers=[];memory.reservations=[{id:'R-1',diveDate:'2026-10-06',guestName:'山田 太郎',guestEmail:'taro@example.com'} as Reservation]
  memory.fail='';memory.afterWrite=false
})
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(directory,{recursive:true,force:true}) })

it('写真不可を受理し、未選択や文字列trueを拒否する', () => {
  expect(validateSubmission(validAnswers)).toEqual({})
  for(const agreePhoto of [undefined,null,'false']) expect(validateSubmission({...validAnswers,agreePhoto})).toHaveProperty('agreePhoto')
  expect(validateSubmission({...validAnswers,agreeRisk:false})).toHaveProperty('agreeRisk')
})
for(const afterWrite of [false,true]) {
  it.each(['addQuestionnaire','addCustomer','linkReservation','complete'])('保存失敗 %s 後の再送で不足処理を完了する '+afterWrite, async fail => {
    memory.fail=fail;memory.afterWrite=afterWrite
    await expect(saveSubmission(memory.reservations[0],validAnswers)).rejects.toThrow()
    const q = await saveSubmission(memory.reservations[0],validAnswers)
    await saveSubmission(memory.reservations[0],validAnswers)
    expect(memory.qs).toHaveLength(1)
    expect(memory.customers).toHaveLength(1)
    // 来店回数は当日受付（名簿追加）で加算する。問診の保存・再送では増やさない（Issue #96）。
    expect(memory.customers[0]).toMatchObject({visitCount:0,lastVisit:'',totalDives:null})
    expect(JSON.parse(memory.customers[0].countedReservationIds!)).toEqual([])
    expect(memory.reservations[0]).toMatchObject({questionnaireCompleted:true,questionnaireId:q.id,customerId:q.customerId})
    expect(memory.qs[0].submissionState).toBe('complete')
  })
}
it('同一連絡先の別予約を同時提出しても顧客を二重作成しない', async () => {
  const second={id:'R-2',diveDate:'2026-10-06'} as Reservation
  memory.reservations.push(second)
  const qs=await Promise.all([saveSubmission(memory.reservations[0],validAnswers),saveSubmission(second,validAnswers)])
  expect(memory.customers).toHaveLength(1)
  expect(memory.customers[0].visitCount).toBe(0)
  expect(qs[0].customerId).toBe(qs[1].customerId)
})
it('旧回答のID・健康情報・同意を保持して欠落する受付QRを補完する', async () => {
  const first=await saveSubmission(memory.reservations[0],validAnswers)
  memory.qs[0].qrToken=undefined;memory.qs[0].qrExpiresAt=undefined
  const restored=await saveSubmission(memory.reservations[0],validAnswers)
  expect(restored).toMatchObject({id:first.id,customerId:first.customerId,agreePhoto:false})
  expect(restored.qrToken).toBeTruthy()
  expect(Number.isFinite(Date.parse(restored.qrExpiresAt!))).toBe(true)
  expect(memory.customers[0].visitCount).toBe(0)
})
it.each([false,true])('既存顧客の更新失敗も再開し、問診では来店回数を加算しない %s', async afterWrite => {
  const first=await saveSubmission(memory.reservations[0],validAnswers)
  const second={id:'R-2',diveDate:'2026-10-06'} as Reservation
  memory.reservations.push(second);memory.fail='updateCustomer';memory.afterWrite=afterWrite
  await expect(saveSubmission(second,validAnswers)).rejects.toThrow()
  await saveSubmission(second,validAnswers)
  expect(memory.customers).toHaveLength(1)
  expect(memory.customers[0].visitCount).toBe(0)
  expect(memory.qs[1].customerId).toBe(first.customerId)
})
it('代表者本人の問診だけが予約の顧客IDになり、同伴者の問診では上書きしない', async () => {
  const representative=await saveSubmission(memory.reservations[0],validAnswers)
  expect(memory.reservations[0].customerId).toBe(representative.customerId)
  const second={id:'R-2',diveDate:'2026-10-06',guestName:'山田 太郎',guestEmail:'taro@example.com'} as Reservation
  memory.reservations.push(second)
  const companion=await saveSubmission(second,{...validAnswers,lastName:'比嘉',lastNameKana:'ヒガ',email:'higa@example.com',phone:'08011112222',birthDate:'1985-05-05'})
  expect(companion.customerId).not.toBe(representative.customerId)
  expect(memory.reservations[1].customerId).toBeUndefined()
})
it('既存顧客と曖昧に一致する代理入力は顧客ID空欄の要対応にして台帳を変えない', async () => {
  await saveSubmission(memory.reservations[0],validAnswers)
  const second={id:'R-2',diveDate:'2026-10-06'} as Reservation
  memory.reservations.push(second)
  const family=await saveSubmission(second,{...validAnswers,firstName:'花子',firstNameKana:'ハナコ',birthDate:'2015-04-04'})
  expect(family.customerId).toBeUndefined()
  expect(family.staffReviewStatus).toBe('要対応')
  expect(memory.customers).toHaveLength(1)
  // 台帳を変えない（来店回数も問診では加算しない。Issue #96）
  expect(memory.customers[0].visitCount).toBe(0)
  expect(memory.qs[1].submissionState).toBe('complete')
})
it('顧客IDのない旧問診を再保存すると、照合ルールで既存顧客に紐付け、問診に顧客IDを記録する', async () => {
  memory.customers=[{id:'C-0001',lastName:'山田',firstName:'太郎',lastNameKana:'ヤマダ',firstNameKana:'タロウ',birthDate:'1990-01-01',email:'taro@example.com',phone:'09012345678',postalCode:'9000001',address:'沖縄県那覇市',emergencyName:'山田花子',emergencyPhone:'09087654321',visitCount:2,lastVisit:'2026/05/01',countedReservationIds:'[]'} as Customer]
  memory.qs=[{...validAnswers,id:'Q-OLD',reservationId:'R-1',submittedAt:'2026-10-06T00:00:00.000Z',qrToken:'legacy-token',qrExpiresAt:'2026-10-06T15:00:00.000Z'} as unknown as QuestionnaireData]
  const q=await saveSubmission(memory.reservations[0],validAnswers)
  expect(q.customerId).toBe('C-0001')
  expect(memory.qs[0]).toMatchObject({customerId:'C-0001',submissionState:'complete'})
  expect(memory.customers).toHaveLength(1)
  // 来店回数・最終来店日は問診では変えない（受付時に加算する。Issue #96）
  expect(memory.customers[0]).toMatchObject({visitCount:2,lastVisit:'2026/05/01'})
})
it('顧客IDのない旧問診に該当顧客がいなければ、新規顧客を作って紐付ける（再試行でも1人だけ）', async () => {
  memory.qs=[{...validAnswers,id:'Q-OLD',reservationId:'R-1',submittedAt:'2026-10-06T00:00:00.000Z',qrToken:'legacy-token',qrExpiresAt:'2026-10-06T15:00:00.000Z'} as unknown as QuestionnaireData]
  memory.fail='addCustomer'
  await expect(saveSubmission(memory.reservations[0],validAnswers)).rejects.toThrow()
  const q=await saveSubmission(memory.reservations[0],validAnswers)
  expect(memory.customers).toHaveLength(1)
  expect(memory.qs[0].customerId).toBe(q.customerId)
  expect(memory.customers[0]).toMatchObject({id:q.customerId,visitCount:0})
})
it('顧客IDのない旧問診が既存顧客と曖昧に一致するときは、紐付けずに本人確認待ちにする', async () => {
  memory.customers=[{id:'C-0001',lastName:'山田',firstName:'太郎',email:'taro@example.com',phone:'09012345678',visitCount:2,countedReservationIds:'[]'} as Customer]
  memory.qs=[{...validAnswers,id:'Q-OLD',reservationId:'R-1',submittedAt:'2026-10-06T00:00:00.000Z',qrToken:'legacy-token',qrExpiresAt:'2026-10-06T15:00:00.000Z'} as unknown as QuestionnaireData]
  const q=await saveSubmission(memory.reservations[0],validAnswers)
  expect(q.customerId).toBeUndefined()
  expect(memory.qs[0].staffReviewStatus).toBe('要対応')
  expect(memory.customers[0].visitCount).toBe(2)
})
it('本人確認待ちで顧客IDのない問診は、再保存しても台帳を変更しない', async () => {
  memory.customers=[{id:'C-0001',lastName:'山田',firstName:'太郎',email:'taro@example.com',phone:'09012345678',visitCount:2,countedReservationIds:'[]'} as Customer]
  memory.qs=[{...validAnswers,id:'Q-1',reservationId:'R-1',submittedAt:'2026-10-06T00:00:00.000Z',qrToken:'t',qrExpiresAt:'2026-10-06T15:00:00.000Z',staffReviewStatus:'要対応'} as unknown as QuestionnaireData]
  const q=await saveSubmission(memory.reservations[0],validAnswers)
  expect(q.customerId).toBeUndefined()
  expect(memory.customers).toHaveLength(1)
  expect(memory.customers[0].visitCount).toBe(2)
})
it('完了済みの問診をスタッフが再保存しても、スタッフが直した台帳を古い問診で戻さない', async () => {
  await saveSubmission(memory.reservations[0],validAnswers)
  Object.assign(memory.customers[0],{healthNotes:'スタッフ確認済みのメモ',updatedAt:'2026-10-06T09:00:00.000Z'})
  await saveSubmission(memory.reservations[0],validAnswers)
  expect(memory.customers).toHaveLength(1)
  expect(memory.customers[0]).toMatchObject({healthNotes:'スタッフ確認済みのメモ',updatedAt:'2026-10-06T09:00:00.000Z'})
})

it('台帳への追加に失敗したあと、記録した顧客IDが別の人の行になっていたら、その台帳は変えず本人確認へ回す（Issue #115）', async () => {
  memory.fail='addCustomer'
  await expect(saveSubmission(memory.reservations[0],validAnswers)).rejects.toThrow()
  const reserved = memory.qs[0].customerId!
  memory.customers.push({id:reserved,lastName:'比嘉',firstName:'次郎',lastNameKana:'ヒガ',firstNameKana:'ジロウ',birthDate:'1985-05-05',healthNotes:'元の記録'} as Customer)

  const q = await saveSubmission(memory.reservations[0],validAnswers)

  expect(memory.customers).toHaveLength(1)
  expect(memory.customers[0]).toMatchObject({firstName:'次郎',healthNotes:'元の記録'})
  expect(q.customerId).toBeFalsy()
  expect(memory.qs[0].staffReviewStatus).toBe('要対応')
  expect(memory.reservations[0].customerId).toBeFalsy()
})
