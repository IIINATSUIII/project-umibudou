/** 名寄せ・台帳更新ルールのテストで共有する入力（Issue #94 / #95） */
import type { Customer, QuestionnaireData, Reservation } from '@/types'

/** 公開問診フォームの送信内容（山田太郎さん） */
export const taroForm = {
  lastName: '山田',
  firstName: '太郎',
  lastNameKana: 'ヤマダ',
  firstNameKana: 'タロウ',
  birthDate: '1990-01-01',
  gender: 'male',
  postalCode: '900-0001',
  address: '沖縄県那覇市1-2-3',
  phone: '090-1234-5678',
  email: 'taro@example.com',
  emergencyName: '山田 花子',
  emergencyRelation: '家族',
  emergencyPhone: '090-9876-5432',
  heartDisease: true,
  hypertension: false,
  respiratoryDisease: false,
  earDisease: false,
  epilepsy: false,
  diabetes: false,
  pregnant: false,
  panicDisorder: false,
  medication: false,
  medicationName: '',
  medicalCertificate: false,
  latexAllergy: false,
  sleepCategory: '6時間以上',
  alcoholLastNight: false,
  alcoholToday: false,
  condition: 'good',
  conditionDetails: '',
  flightWithin48h: false,
  hasCCard: true,
  cCardType: 'OW',
  cCardOrg: 'PADI',
  lastDivePeriod: '半年以内',
  totalDives: 12,
  agreeRisk: true,
  agreeMedical: true,
  agreePhoto: false,
}

/** 台帳に登録済みの山田太郎さん（スタッフが整えた表記・ガイドメモあり） */
export function taroCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 'C-0001',
    lastName: '山田',
    firstName: '太郎',
    lastNameKana: 'ヤマダ',
    firstNameKana: 'タロウ',
    phone: '09012345678',
    email: 'Taro@Example.com',
    lastVisit: '2026-05-01',
    visitCount: 3,
    hasCCard: false,
    cCardType: '',
    totalDives: 4,
    healthNotes: '特記なし',
    guideNotes: '耳抜きが苦手。ゆっくり潜降。',
    birthDate: '1990-01-01',
    gender: 'male',
    postalCode: '9000001',
    address: '沖縄県那覇市1-2-3',
    emergencyName: '山田花子',
    emergencyRelation: '家族',
    emergencyPhone: '09098765432',
    cCardOrg: '',
    lastDivePeriod: '1年以内',
    dmConsent: 'true',
    countedReservationIds: '["R-OLD"]',
    updatedAt: '2026-05-01T00:00:00.000Z',
    ...overrides,
  }
}

export function otherCustomer(overrides: Partial<Customer> = {}): Customer {
  return taroCustomer({
    id: 'C-0002',
    lastName: '比嘉',
    firstName: '次郎',
    lastNameKana: 'ヒガ',
    firstNameKana: 'ジロウ',
    phone: '08011112222',
    email: 'jiro@example.com',
    birthDate: '1985-05-05',
    guideNotes: '',
    countedReservationIds: '[]',
    visitCount: 1,
    ...overrides,
  })
}

export function questionnaireFrom(
  form: Record<string, unknown>,
  overrides: Partial<QuestionnaireData> = {},
): QuestionnaireData {
  return {
    ...(form as unknown as QuestionnaireData),
    id: 'M-1',
    reservationId: 'R-1',
    submittedAt: '2026-10-06T00:00:00.000Z',
    ...overrides,
  }
}

export function reservationFor(overrides: Partial<Reservation> = {}): Reservation {
  return {
    id: 'R-1',
    guestName: '山田 太郎',
    guestPhone: '090-1234-5678',
    guestEmail: 'taro@example.com',
    diveDate: '2026-10-06',
    timeSlot: 'am',
    courseName: 'ファンダイブ',
    guestCount: 3,
    status: 'STS-03',
    channel: 'web',
    questionnaireToken: 'input-token-with-at-least-128-bits',
    questionnaireTokenExpiresAt: '2026-10-06T15:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    ...overrides,
  } as Reservation
}
