export type ReservationTimeSlot = 'morning' | 'afternoon' | 'full' | 'unspecified'
export type ReservationChannel = 'hp' | 'email' | 'phone' | 'ota' | 'sns' | 'google_form'
export type ReservationCancellationPhase = 'before' | 'after'
/** お客様からのキャンセル申請。申請中は予約ステータスを変えず、承認でキャンセルが成立する。 */
export type CancellationRequestStatus = 'pending' | 'approved' | 'rejected'

/** 正準予約データ。旧API/シート名は ReservationInput の境界変換で吸収する。 */
export interface Reservation {
  id: string
  createdAt?: string
  updatedAt?: string
  customerId?: string
  /** スタッフが予約編集で代表者の顧客を手動指定・解除したか（true のときは自動判定で上書きしない） */
  customerIdManual?: boolean
  guestName: string
  guestPhone: string
  guestEmail?: string
  /** ダイビング日 YYYY-MM-DD */
  diveDate: string
  /** 旧フォームが指定した正確な HH:MM。Issue #5 の時間帯とは別に保持する。 */
  time?: string
  timeSlot: ReservationTimeSlot
  courseId?: string
  /** 自由記述コース名。コースIDへ一意に解決できない場合も保持する。 */
  courseName: string
  guestCount: number
  status: string
  staffId?: string
  staffName?: string
  channel: ReservationChannel
  questionnaireId?: string
  /** 同一予約の複数参加者の問診票IDを保持。区切り文字は | */
  questionnaireIds?: string
  questionnaireToken?: string
  questionnaireTokenExpiresAt?: string
  questionnaireCompleted?: boolean
  /** Main's normalized storage alias; `time` remains accepted for legacy callers. */
  legacyTime?: string
  legacyChannel?: string
  divePoint?: string
  staffNote?: string
  /** 公開予約POSTの再送を同じ予約へ収束させるためのキー。 */
  publicRequestKey?: string
  /** キャンセル時点。既存の履歴なしデータでは未設定のまま保持する。 */
  cancellationPhase?: ReservationCancellationPhase
  /** キャンセル処理を確定した日時（ISO 8601）。 */
  cancelledAt?: string
  /** スタッフが任意で残すキャンセル理由。 */
  cancellationReason?: string
  /** お客様からのキャンセル申請の状態（Issue #97）。申請がなければ未設定。 */
  cancellationRequestStatus?: CancellationRequestStatus
  /** キャンセル申請を受け付けた日時（ISO 8601）。 */
  cancellationRequestedAt?: string
  /** お客様が申請時に入力した理由。 */
  cancellationRequestNote?: string
  /** スタッフが申請を承認または却下した日時（ISO 8601）。 */
  cancellationRequestResolvedAt?: string
  /** 店舗都合の中止・変更に関する顧客連絡履歴（JSON配列・Issue #123）。 */
  shopContactLogs?: string
}

/** 旧 date/course/phone/notes 入力を許す移行期間中のAPI境界型。 */
export type ReservationInput = Partial<Reservation> & {
  date?: string
  course?: string
  phone?: string
  notes?: string
}

export type ReservationEmailStatus =
  | 'pending'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'dead_letter'

/** 予約受付メールの永続Outbox。本文に必要な値はスナップショットとして保持する。 */
export interface ReservationEmail {
  id: string
  reservationId: string
  requestKey: string
  recipientEmail: string
  guestName: string
  diveDate: string
  timeSlot: Reservation['timeSlot']
  courseId: string
  courseName: string
  guestCount: number
  status: ReservationEmailStatus
  attemptCount: number
  availableAt: string
  createdAt: string
  lastAttemptAt?: string
  lockedUntil?: string
  sentAt?: string
  providerMessageId?: string
  lastError?: string
}

/** コースマスタ（Courses シート） */
export interface Course {
  id: string    // コースID: "CRS-" + 連番3桁
  name: string
  type: string
}

/** スタッフマスタ（Staff シート） */
export interface Staff {
  id: string    // スタッフID: "STF-" + 連番3桁
  name: string
  isAdmin: boolean
}

/** ステータスマスタ（Status シート） */
export interface StatusDef {
  id: string    // ステータスID: "STS-" + 連番2桁
  name: string
  color: string // 条件付き書式の表示色（#RRGGBB）
}

export interface QuestionnaireData {
  id: string
  reservationId: string
  submittedAt: string
  /** 旧データには存在しないため、保存時に付与される項目は任意 */
  customerId?: string
  /** 同じフォーム送信の再試行を識別するクライアント生成ID */
  submissionId?: string
  // 基本情報
  lastName: string
  firstName: string
  lastNameKana: string
  firstNameKana: string
  birthDate: string
  gender: 'male' | 'female' | 'other' | 'unanswered'
  postalCode?: string
  address: string
  phone: string
  email?: string
  emergencyName: string
  emergencyRelation: string
  emergencyPhone: string
  // 健康状態
  heartDisease: boolean
  highBloodPressure?: boolean
  hypertension?: boolean
  medicalCertificate?: boolean
  respiratoryDisease: boolean
  earDisease: boolean
  epilepsy: boolean
  diabetes: boolean
  pregnant: boolean
  panicDisorder: boolean
  medication: boolean
  medicationName: string
  latexAllergy: boolean
  // 当日体調
  sleepHours: number | null
  sleepCategory?: string
  alcoholLastNight: boolean
  alcoholToday: boolean
  condition: 'good' | 'normal' | 'bad'
  conditionDetails?: string
  // フライト予定
  flightWithin48h: boolean
  // 経験・スキル
  hasCCard: boolean
  cCardType: string
  cCardOrg: string
  lastDiveDate: string
  lastDivePeriod?: string
  totalDives: number | null
  // 同意
  agreeRisk: boolean
  agreeMedical: boolean
  agreePhoto: boolean
  consentAt?: string
  qrToken?: string
  qrExpiresAt?: string
  qrUsed?: boolean
  doctorDivingPermit?: string
  staffReviewStatus?: string
  staffReviewNotes?: string
  doctorClearance?: '持参あり' | 'なし' | ''
  staffCheckStatus?: '未確認' | '要対応' | '確認済'
  staffCheckNote?: string
  qrIssuedAt?: string
  submissionState?: 'pending' | 'complete'
  /** 複数人予約での参加者の状態（Issue #122）。cancelled / replaced は履歴を残したまま提出枠から除外する */
  participantStatus?: 'active' | 'cancelled' | 'replaced'
  /** 参加者の状態を更新した日時（ISO 8601） */
  participantStatusUpdatedAt?: string
  /** 交代・一部キャンセル時のスタッフメモ */
  participantStatusNote?: string
  /** 参加者交代で確保した1回限りの専用提出資格トークン（Issue #160） */
  replacementToken?: string
  /** 専用提出資格トークンの有効期限（ISO 8601） */
  replacementTokenExpiresAt?: string
  /** 専用提出資格を消費して保存された交代者の問診ID（設定済みなら再利用不可） */
  replacementUsedByQuestionnaireId?: string
  /** 問診・同意・本人確認が揃わず受付を保留している理由（空欄なら保留なし・Issue #125） */
  checkinHoldReason?: string
  /** 受付を保留にした日時（ISO 8601） */
  checkinHeldAt?: string
  /** 未成年参加者の保護者同意確認状態（Issue #175） */
  guardianConsentStatus?: '' | '未確認' | '同伴確認済' | '事前同意書受領済'
}

/** 検索候補に表示し、健康情報を含めない一覧用データ */
export type QuestionnaireSummary = Pick<
  QuestionnaireData,
  'id' | 'reservationId' | 'submittedAt' | 'lastName' | 'firstName' |
  'lastNameKana' | 'firstNameKana' | 'phone'
>

/**
 * 問診票管理画面の一覧1行分（Issue #126）。
 * 健康情報は要注意の件数だけを持ち、申告の中身・住所・緊急連絡先は含めない。
 */
export type QuestionnaireListItem = QuestionnaireSummary &
  Pick<
    QuestionnaireData,
    'customerId' | 'staffReviewStatus' | 'staffCheckStatus' | 'doctorClearance' | 'qrUsed' | 'guardianConsentStatus'
  > & {
    pendingSubmission?: 'needsRecovery' | 'recoveryIssued' | 'inactive'
    healthAlertCount: number
    /** 予約が見つからない場合は空文字 */
    diveDate: string
    courseName: string
    reservationStatus: string
    cancellationRequestPending: boolean
    /** ダイブ日時点（未設定時は本日）で18歳未満か（Issue #175） */
    isMinor?: boolean
    /** ダイブ日時点の年齢（算出不可時は null） */
    ageAtDive?: number | null
  }

/** 顧客別ダイブ履歴の構築に必要な問診票の関連情報。 */
export type QuestionnaireReservationLink = Pick<
  QuestionnaireData,
  'customerId' | 'reservationId'
>

/** ゲストが入力する項目。ID・顧客紐付け・QR情報はサーバー側で設定する。 */
export type QuestionnaireFormData = Omit<
  QuestionnaireData,
  | 'id'
  | 'reservationId'
  | 'submittedAt'
  | 'customerId'
  | 'submissionId'
  | 'consentAt'
  | 'qrToken'
  | 'qrExpiresAt'
  | 'qrUsed'
  | 'doctorDivingPermit'
  | 'staffReviewStatus'
  | 'staffReviewNotes'
  | 'doctorClearance'
  | 'staffCheckStatus'
  | 'staffCheckNote'
  | 'guardianConsentStatus'
  | 'qrIssuedAt'
  | 'submissionState'
  | 'participantStatus'
  | 'participantStatusUpdatedAt'
  | 'participantStatusNote'
  | 'replacementToken'
  | 'replacementTokenExpiresAt'
  | 'replacementUsedByQuestionnaireId'
  | 'checkinHoldReason'
  | 'checkinHeldAt'
>

export interface Customer {
  id: string
  lastName: string
  firstName: string
  lastNameKana: string
  firstNameKana: string
  phone: string
  email: string
  lastVisit: string
  visitCount: number
  hasCCard: boolean
  cCardType: string
  totalDives: number | null
  healthNotes: string
  guideNotes: string
  registeredAt?: string
  createdAt?: string
  updatedAt?: string
  /** 同一予約の再送で来店回数を重複加算しないための処理済み予約ID一覧 */
  countedReservationIds?: string
  /** 旧形式の処理済み問診ID一覧。読み取り時に予約IDへ変換する */
  countedQuestionnaireIds?: string
  birthDate?: string
  gender?: QuestionnaireData['gender'] | 'undisclosed'
  postalCode?: string
  address?: string
  emergencyName?: string
  emergencyRelation?: string
  emergencyPhone?: string
  cCardOrg?: string
  lastDiveDate?: string
  lastDivePeriod?: string
  dmConsent?: string | boolean
  /** 重複顧客の統合先顧客ID（設定されている場合は統合済み＝無効） */
  mergedIntoCustomerId?: string
  /** 顧客統合を実行した日時（ISO 8601） */
  mergedAt?: string
  /** 顧客統合を実行したスタッフ（メールまたは表示名） */
  mergedBy?: string
  /**
   * 来店回数の見直しで「このままでよい」と確認した記録（Issue #147）。
   * JSON：{ visitCount, rosterVisitCount, reviewedAt, reviewedBy }。どちらかの回数が変わるまで見直しリストに出さない
   */
  visitCountReview?: string
  /** 本人からの訂正・削除・開示依頼の対応記録（JSON配列・Issue #124） */
  privacyRequestLogs?: string
}

export interface WeatherDay {
  date: string
  weather: string
  wind: string
  wave: string
  icon: string
  tempHigh?: string
  tempLow?: string
}

export interface RosterEntry {
  id: string
  diveDate: string
  reservationId: string
  questionnaireId: string
  customerId: string
  name: string
  nameKana: string
  birthDate: string
  age: number
  gender: string
  address: string
  phone: string
  emergencyContact: string
  emergencyPhone: string
  course: string
  staffName: string
  checkedInAt: string
  checkInMethod: 'QR読取' | '手動照合' | '手動復旧'
  /** 受付後に海況等で中止になり来店回数から除外した記録か（Issue #177） */
  visitCancelled?: boolean
  /** 海況中止・来店取消を記録した日時（ISO 8601） */
  visitCancelledAt?: string
  /** 中止・来店取消の理由メモ */
  visitCancelReason?: string
  /** GET /api/roster で表示用に結合するダイブレベル情報（永続化列ではない・Issue #176） */
  hasCCard?: boolean
  cCardType?: string
  cCardOrg?: string
  totalDives?: number | null
  lastDivePeriod?: string
}
