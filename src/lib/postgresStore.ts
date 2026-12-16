/** PostgreSQL implementation of the shared datastore contract. Server-side only. */

import { randomBytes } from 'node:crypto'
import type { PoolClient, QueryResultRow } from 'pg'
import type {
  Customer,
  QuestionnaireData,
  QuestionnaireFormData,
  Reservation,
  ReservationEmail,
  ReservationInput,
  RosterEntry,
} from '@/types'
import { matchesQuestionnaire, nextCustomerId, nextQuestionnaireId } from './questionnaireUtils'
import { matchesCustomer } from './customerSearch'
import { normalizeReservationInput, normalizeReservationPatch } from './reservationNormalization'
import { createReservationQuestionnaireToken, questionnaireTokenExpiryForDiveDate } from './reservationQuestionnaireToken'
import { isConfirmedReservationStatus, isQuestionnaireReservationAllowed } from './reservationStatus'
import { isActiveParticipantQuestionnaire } from './questionnaireCompletion'
import { getQrError, isQuestionnaireUrlValid } from './questionnaireToken'
import { query, withTransaction } from './db'
import {
  isReservationRepresentative,
  matchCustomer,
  normalizeBirthDate,
  normalizeEmail,
  normalizeKana,
  normalizeName,
  normalizePhoneNumber,
  profileChangeNote,
  reviewNote,
  type CustomerMatch,
} from './customerMatching'
import {
  autoLinkedCustomerUpdate,
  newCustomerFromQuestionnaire,
  normalizeVisitDate,
  revertReservationVisit,
  staffConfirmedCustomerUpdate,
} from './customerLedger'
import { buildMergedCustomerUpdate, buildMergedSourcePatch } from './customerMerge'
import { DataStoreConflictError, DataStoreError } from './dataStoreErrors'
import {
  hasConfirmedCustomer,
  type CancelRosterVisitResult,
  type CheckinVisitResult,
} from './visitCount'
import { hashDraftResumeCode, normalizeDraftResumeCode } from './questionnaireDraftStore'
import type {
  CheckinQrDecision,
  CheckinQrResult,
  CustomerMergeResult,
  PublicQuestionnaireSubmission,
  PublicQuestionnaireSubmissionResult,
  QuestionnaireParticipantStatusResult,
  QuestionnaireReassignResult,
  QuestionnaireReassignTarget,
  QuestionnaireResolutionResult,
  RosterCheckinDecision,
  RosterCheckinResult,
  RosterWriteOptions,
  StaffQuestionnaireSubmission,
} from './dataStore'

type Row = QueryResultRow
type EntityType = 'customer' | 'reservation' | 'questionnaire' | 'roster'

/** デッドロックでロールバックされた場合だけ、DB内で完結する処理を最初からやり直す。 */
async function withDeadlockRetry<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await withTransaction(operation)
    } catch (error) {
      if (attempt === 3 || !(error instanceof Error && 'code' in error && error.code === '40P01')) {
        throw error
      }
    }
  }
}

const RESERVATION_FIELDS: (keyof Reservation)[] = [
  'id', 'createdAt', 'updatedAt', 'customerId', 'customerIdManual', 'guestName', 'guestPhone', 'guestEmail',
  'diveDate', 'time', 'timeSlot', 'courseId', 'courseName', 'guestCount', 'status',
  'staffId', 'staffName', 'channel', 'questionnaireId', 'questionnaireIds',
  'questionnaireToken', 'questionnaireTokenExpiresAt', 'questionnaireCompleted', 'divePoint', 'staffNote',
  'publicRequestKey',
  'cancellationPhase', 'cancelledAt', 'cancellationReason',
  'cancellationRequestStatus', 'cancellationRequestedAt', 'cancellationRequestNote', 'cancellationRequestResolvedAt',
  'shopContactLogs',
]

const RESERVATION_EMAIL_FIELDS: (keyof ReservationEmail)[] = [
  'id', 'reservationId', 'requestKey', 'recipientEmail', 'guestName', 'diveDate',
  'timeSlot', 'courseId', 'courseName', 'guestCount', 'status', 'attemptCount',
  'availableAt', 'createdAt', 'lastAttemptAt', 'lockedUntil', 'sentAt',
  'providerMessageId', 'lastError',
]

const RESERVATION_EMAIL_PATCH_FIELDS = RESERVATION_EMAIL_FIELDS.filter(
  (field) => !['id', 'reservationId', 'requestKey', 'recipientEmail', 'createdAt'].includes(field),
)

export const QUESTIONNAIRE_FIELDS: (keyof QuestionnaireData)[] = [
  'id', 'reservationId', 'submittedAt', 'customerId', 'submissionId',
  'lastName', 'firstName', 'lastNameKana', 'firstNameKana', 'birthDate', 'gender',
  'postalCode', 'address', 'phone', 'email', 'emergencyName', 'emergencyRelation', 'emergencyPhone',
  'heartDisease', 'highBloodPressure', 'respiratoryDisease', 'earDisease', 'epilepsy', 'diabetes',
  'pregnant', 'panicDisorder', 'medication', 'medicationName', 'latexAllergy', 'sleepHours', 'sleepCategory',
  'alcoholLastNight', 'alcoholToday', 'condition', 'conditionDetails', 'flightWithin48h',
  'hasCCard', 'cCardType', 'cCardOrg', 'lastDiveDate', 'lastDivePeriod', 'totalDives',
  'medicalCertificate', 'doctorClearance', 'staffCheckStatus', 'staffCheckNote', 'submissionState',
  'agreeRisk', 'agreeMedical', 'agreePhoto', 'consentAt', 'qrToken', 'qrExpiresAt', 'qrUsed',
  'doctorDivingPermit', 'staffReviewStatus', 'staffReviewNotes',
  'participantStatus', 'participantStatusUpdatedAt', 'participantStatusNote',
  'replacementToken', 'replacementTokenExpiresAt', 'replacementUsedByQuestionnaireId',
  'checkinHoldReason', 'checkinHeldAt', 'guardianConsentStatus',
]

export const CUSTOMER_FIELDS: (keyof Customer)[] = [
  'id', 'lastName', 'firstName', 'lastNameKana', 'firstNameKana', 'phone', 'email', 'lastVisit',
  'visitCount', 'hasCCard', 'cCardType', 'totalDives', 'healthNotes', 'guideNotes', 'registeredAt',
  'updatedAt', 'birthDate', 'gender', 'postalCode', 'address', 'emergencyName', 'emergencyRelation',
  'emergencyPhone', 'cCardOrg', 'lastDiveDate', 'lastDivePeriod', 'dmConsent',
  'mergedIntoCustomerId', 'mergedAt', 'mergedBy', 'visitCountReview', 'privacyRequestLogs',
]

const DATE_TIME_FIELDS = new Set([
  'createdAt', 'updatedAt', 'questionnaireTokenExpiresAt', 'submittedAt', 'consentAt', 'qrExpiresAt', 'registeredAt',
  'availableAt', 'lastAttemptAt', 'lockedUntil', 'sentAt', 'cancelledAt',
  'cancellationRequestedAt', 'cancellationRequestResolvedAt', 'mergedAt', 'participantStatusUpdatedAt', 'replacementTokenExpiresAt', 'checkinHeldAt',
])

const NULLABLE_FK_FIELDS = new Set(['customerId', 'mergedIntoCustomerId'])

/** 項目名（camelCase）を列名（snake_case）にする。数字の前も区切る（flightWithin48h → flight_within_48h）。 */
export function columnName(field: string): string {
  return field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`).replace(/([a-z])(\d)/g, '$1_$2')
}

function timestampValue(field: string, value: unknown): unknown {
  if ((DATE_TIME_FIELDS.has(field) || NULLABLE_FK_FIELDS.has(field)) && value === '') return null
  return value
}

function dbEntries<T extends object>(entity: T, fields: readonly string[], includeUndefined = false) {
  return fields.flatMap((field) => {
    if (!Object.prototype.hasOwnProperty.call(entity, field)) return []
    const value = (entity as Record<string, unknown>)[field]
    if (value === undefined && !includeUndefined) return []
    return [[columnName(field), value === undefined ? null : timestampValue(field, value)] as const]
  })
}

function insertSql(table: string, entries: readonly (readonly [string, unknown])[]): { sql: string; values: unknown[] } {
  const columns = entries.map(([column]) => column)
  const values = entries.map(([, value]) => value)
  const placeholders = values.map((_, index) => `$${index + 1}`)
  return {
    sql: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')})`,
    values,
  }
}

async function insertEntity(
  client: PoolClient,
  table: string,
  entityType: EntityType,
  entity: object,
  fields: readonly string[],
): Promise<void> {
  const entries = dbEntries(entity, fields)
  const statement = insertSql(table, entries)
  await client.query(statement.sql, statement.values)
  await enqueueSheets(client, entityType, String((entity as { id: string }).id), 'upsert')
}

async function updateEntity(
  client: PoolClient,
  table: string,
  entityType: EntityType,
  id: string,
  entity: object,
  fields: readonly string[],
  changedFields: object = entity,
  updatedAt?: string,
): Promise<void> {
  const entries = dbEntries(changedFields, fields, true)
    .filter(([column]) => column !== 'id' && column !== 'updated_at')
  if (!entries.length) {
    const result = updatedAt === undefined
      ? await client.query(`UPDATE ${table} SET updated_at = now() WHERE id = $1 RETURNING id`, [id])
      : await client.query(`UPDATE ${table} SET updated_at = $2 WHERE id = $1 RETURNING id`, [id, updatedAt])
    if (!result.rowCount) throw new Error(`${entityType} ${id} not found`)
    await enqueueSheets(client, entityType, id, 'upsert')
    return
  }
  const assignments = entries.map(([column], index) => `${column} = $${index + 1}`)
  const values = entries.map(([, value]) => value)
  if (updatedAt === undefined) {
    assignments.push('updated_at = now()')
  } else {
    values.push(updatedAt)
    assignments.push(`updated_at = $${values.length}`)
  }
  values.push(id)
  const result = await client.query(
    `UPDATE ${table} SET ${assignments.join(', ')} WHERE id = $${values.length} RETURNING id`,
    values,
  )
  if (!result.rowCount) throw new Error(`${entityType} ${id} not found`)
  await enqueueSheets(client, entityType, id, 'upsert')
}

async function enqueueSheets(
  client: PoolClient,
  entityType: EntityType,
  entityId: string,
  operation: 'upsert' | 'delete',
): Promise<void> {
  if (process.env.SHEETS_SYNC_ENABLED !== 'true') return
  await client.query(
    `INSERT INTO sheets_outbox (entity_type, entity_id, operation)
     VALUES ($1, $2, $3)`,
    [entityType, entityId, operation],
  )
}

function stringValue(row: Row, key: string, fallback = ''): string {
  const value = row[key]
  return value === null || value === undefined ? fallback : String(value)
}

function optionalString(row: Row, key: string): string | undefined {
  const value = row[key]
  return value === null || value === undefined || value === '' ? undefined : String(value)
}

function dateTimeString(row: Row, key: string): string | undefined {
  const value = row[key]
  if (value === null || value === undefined || value === '') return undefined
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
}

function booleanValue(row: Row, key: string): boolean {
  return row[key] === true || row[key] === 'true'
}

function numberValue(row: Row, key: string, fallback = 0): number {
  const value = Number(row[key])
  return Number.isFinite(value) ? value : fallback
}

function nullableNumberValue(row: Row, key: string): number | null {
  if (row[key] === null || row[key] === undefined || row[key] === '') return null
  const value = Number(row[key])
  return Number.isFinite(value) ? value : null
}

function mapReservation(row: Row): Reservation {
  return {
    id: stringValue(row, 'id'),
    createdAt: dateTimeString(row, 'created_at'),
    updatedAt: dateTimeString(row, 'updated_at'),
    customerId: optionalString(row, 'customer_id'),
    customerIdManual: booleanValue(row, 'customer_id_manual'),
    guestName: stringValue(row, 'guest_name'),
    guestPhone: stringValue(row, 'guest_phone'),
    guestEmail: optionalString(row, 'guest_email'),
    diveDate: stringValue(row, 'dive_date'),
    time: optionalString(row, 'time'),
    timeSlot: stringValue(row, 'time_slot', 'unspecified') as Reservation['timeSlot'],
    courseId: optionalString(row, 'course_id'),
    courseName: stringValue(row, 'course_name'),
    guestCount: numberValue(row, 'guest_count', 1),
    status: stringValue(row, 'status'),
    staffId: optionalString(row, 'staff_id'),
    staffName: optionalString(row, 'staff_name'),
    channel: stringValue(row, 'channel', 'hp') as Reservation['channel'],
    questionnaireId: optionalString(row, 'questionnaire_id'),
    questionnaireIds: optionalString(row, 'questionnaire_ids'),
    questionnaireToken: optionalString(row, 'questionnaire_token'),
    questionnaireTokenExpiresAt: dateTimeString(row, 'questionnaire_token_expires_at'),
    questionnaireCompleted: booleanValue(row, 'questionnaire_completed'),
    divePoint: optionalString(row, 'dive_point'),
    staffNote: optionalString(row, 'staff_note'),
    publicRequestKey: optionalString(row, 'public_request_key'),
    cancellationPhase: ['before', 'after'].includes(stringValue(row, 'cancellation_phase'))
      ? stringValue(row, 'cancellation_phase') as Reservation['cancellationPhase']
      : undefined,
    cancelledAt: dateTimeString(row, 'cancelled_at'),
    cancellationReason: optionalString(row, 'cancellation_reason'),
    cancellationRequestStatus: ['pending', 'approved', 'rejected'].includes(stringValue(row, 'cancellation_request_status'))
      ? stringValue(row, 'cancellation_request_status') as Reservation['cancellationRequestStatus']
      : undefined,
    cancellationRequestedAt: dateTimeString(row, 'cancellation_requested_at'),
    cancellationRequestNote: optionalString(row, 'cancellation_request_note'),
    cancellationRequestResolvedAt: dateTimeString(row, 'cancellation_request_resolved_at'),
    shopContactLogs: optionalString(row, 'shop_contact_logs'),
  }
}

function mapReservationEmail(row: Row): ReservationEmail {
  return {
    id: stringValue(row, 'id'),
    reservationId: stringValue(row, 'reservation_id'),
    requestKey: stringValue(row, 'request_key'),
    recipientEmail: stringValue(row, 'recipient_email'),
    guestName: stringValue(row, 'guest_name'),
    diveDate: stringValue(row, 'dive_date'),
    timeSlot: stringValue(row, 'time_slot', 'unspecified') as ReservationEmail['timeSlot'],
    courseId: stringValue(row, 'course_id'),
    courseName: stringValue(row, 'course_name'),
    guestCount: numberValue(row, 'guest_count', 1),
    status: stringValue(row, 'status') as ReservationEmail['status'],
    attemptCount: numberValue(row, 'attempt_count', 0),
    availableAt: dateTimeString(row, 'available_at') ?? '',
    createdAt: dateTimeString(row, 'created_at') ?? '',
    lastAttemptAt: dateTimeString(row, 'last_attempt_at'),
    lockedUntil: dateTimeString(row, 'locked_until'),
    sentAt: dateTimeString(row, 'sent_at'),
    providerMessageId: optionalString(row, 'provider_message_id'),
    lastError: optionalString(row, 'last_error'),
  }
}

function mapQuestionnaire(row: Row): QuestionnaireData {
  return {
    id: stringValue(row, 'id'),
    reservationId: stringValue(row, 'reservation_id'),
    submittedAt: dateTimeString(row, 'submitted_at') ?? '',
    customerId: optionalString(row, 'customer_id'),
    submissionId: optionalString(row, 'submission_id'),
    lastName: stringValue(row, 'last_name'),
    firstName: stringValue(row, 'first_name'),
    lastNameKana: stringValue(row, 'last_name_kana'),
    firstNameKana: stringValue(row, 'first_name_kana'),
    birthDate: stringValue(row, 'birth_date'),
    gender: stringValue(row, 'gender') as QuestionnaireData['gender'],
    postalCode: optionalString(row, 'postal_code'),
    address: stringValue(row, 'address'),
    phone: stringValue(row, 'phone'),
    email: optionalString(row, 'email'),
    emergencyName: stringValue(row, 'emergency_name'),
    emergencyRelation: stringValue(row, 'emergency_relation'),
    emergencyPhone: stringValue(row, 'emergency_phone'),
    heartDisease: booleanValue(row, 'heart_disease'),
    highBloodPressure: booleanValue(row, 'high_blood_pressure'),
    respiratoryDisease: booleanValue(row, 'respiratory_disease'),
    earDisease: booleanValue(row, 'ear_disease'),
    epilepsy: booleanValue(row, 'epilepsy'),
    diabetes: booleanValue(row, 'diabetes'),
    pregnant: booleanValue(row, 'pregnant'),
    panicDisorder: booleanValue(row, 'panic_disorder'),
    medication: booleanValue(row, 'medication'),
    medicationName: stringValue(row, 'medication_name'),
    latexAllergy: booleanValue(row, 'latex_allergy'),
    sleepHours: nullableNumberValue(row, 'sleep_hours'),
    sleepCategory: optionalString(row, 'sleep_category'),
    alcoholLastNight: booleanValue(row, 'alcohol_last_night'),
    alcoholToday: booleanValue(row, 'alcohol_today'),
    condition: stringValue(row, 'condition') as QuestionnaireData['condition'],
    conditionDetails: optionalString(row, 'condition_details'),
    flightWithin48h: booleanValue(row, 'flight_within_48h'),
    hasCCard: booleanValue(row, 'has_c_card'),
    cCardType: stringValue(row, 'c_card_type'),
    cCardOrg: stringValue(row, 'c_card_org'),
    lastDiveDate: stringValue(row, 'last_dive_date'),
    lastDivePeriod: optionalString(row, 'last_dive_period'),
    totalDives: nullableNumberValue(row, 'total_dives'),
    agreeRisk: booleanValue(row, 'agree_risk'),
    agreeMedical: booleanValue(row, 'agree_medical'),
    agreePhoto: booleanValue(row, 'agree_photo'),
    consentAt: dateTimeString(row, 'consent_at'),
    qrToken: optionalString(row, 'qr_token'),
    qrExpiresAt: dateTimeString(row, 'qr_expires_at'),
    qrUsed: booleanValue(row, 'qr_used'),
    doctorDivingPermit: optionalString(row, 'doctor_diving_permit'),
    doctorClearance: optionalString(row, 'doctor_clearance') as QuestionnaireData['doctorClearance'],
    medicalCertificate: booleanValue(row, 'medical_certificate'),
    staffReviewStatus: optionalString(row, 'staff_review_status'),
    staffReviewNotes: optionalString(row, 'staff_review_notes'),
    staffCheckStatus: optionalString(row, 'staff_check_status') as QuestionnaireData['staffCheckStatus'],
    staffCheckNote: optionalString(row, 'staff_check_note'),
    submissionState: optionalString(row, 'submission_state') as QuestionnaireData['submissionState'],
    participantStatus: (optionalString(row, 'participant_status') || undefined) as QuestionnaireData['participantStatus'],
    participantStatusUpdatedAt: dateTimeString(row, 'participant_status_updated_at'),
    participantStatusNote: optionalString(row, 'participant_status_note'),
    replacementToken: optionalString(row, 'replacement_token'),
    replacementTokenExpiresAt: dateTimeString(row, 'replacement_token_expires_at'),
    replacementUsedByQuestionnaireId: optionalString(row, 'replacement_used_by_questionnaire_id'),
    checkinHoldReason: optionalString(row, 'checkin_hold_reason'),
    checkinHeldAt: dateTimeString(row, 'checkin_held_at'),
    guardianConsentStatus: optionalString(row, 'guardian_consent_status') as QuestionnaireData['guardianConsentStatus'],
  }
}

function mapCustomer(row: Row): Customer {
  return {
    id: stringValue(row, 'id'),
    lastName: stringValue(row, 'last_name'),
    firstName: stringValue(row, 'first_name'),
    lastNameKana: stringValue(row, 'last_name_kana'),
    firstNameKana: stringValue(row, 'first_name_kana'),
    phone: stringValue(row, 'phone'),
    email: stringValue(row, 'email'),
    lastVisit: stringValue(row, 'last_visit'),
    visitCount: numberValue(row, 'visit_count'),
    hasCCard: booleanValue(row, 'has_c_card'),
    cCardType: stringValue(row, 'c_card_type'),
    totalDives: nullableNumberValue(row, 'total_dives'),
    healthNotes: stringValue(row, 'health_notes'),
    guideNotes: stringValue(row, 'guide_notes'),
    registeredAt: dateTimeString(row, 'registered_at'),
    updatedAt: dateTimeString(row, 'updated_at'),
    countedReservationIds: stringValue(row, 'counted_reservation_ids', '[]'),
    birthDate: optionalString(row, 'birth_date'),
    gender: optionalString(row, 'gender') as Customer['gender'],
    postalCode: optionalString(row, 'postal_code'),
    address: optionalString(row, 'address'),
    emergencyName: optionalString(row, 'emergency_name'),
    emergencyRelation: optionalString(row, 'emergency_relation'),
    emergencyPhone: optionalString(row, 'emergency_phone'),
    cCardOrg: optionalString(row, 'c_card_org'),
    lastDiveDate: optionalString(row, 'last_dive_date'),
    lastDivePeriod: optionalString(row, 'last_dive_period'),
    dmConsent: optionalString(row, 'dm_consent'),
    mergedIntoCustomerId: optionalString(row, 'merged_into_customer_id'),
    mergedAt: dateTimeString(row, 'merged_at'),
    mergedBy: optionalString(row, 'merged_by'),
    visitCountReview: optionalString(row, 'visit_count_review'),
    privacyRequestLogs: optionalString(row, 'privacy_request_logs'),
  }
}

function mapRosterEntry(row: Row): RosterEntry {
  return {
    id: stringValue(row, 'id'),
    diveDate: stringValue(row, 'dive_date'),
    reservationId: stringValue(row, 'reservation_id'),
    questionnaireId: stringValue(row, 'questionnaire_id'),
    customerId: optionalString(row, 'customer_id') ?? '',
    name: stringValue(row, 'name'),
    nameKana: stringValue(row, 'name_kana'),
    birthDate: stringValue(row, 'birth_date'),
    age: numberValue(row, 'age'),
    gender: stringValue(row, 'gender'),
    address: stringValue(row, 'address'),
    phone: stringValue(row, 'phone'),
    emergencyContact: stringValue(row, 'emergency_contact'),
    emergencyPhone: stringValue(row, 'emergency_phone'),
    course: stringValue(row, 'course'),
    staffName: stringValue(row, 'staff_name'),
    checkedInAt: dateTimeString(row, 'checked_in_at') ?? '',
    checkInMethod: stringValue(row, 'check_in_method') as RosterEntry['checkInMethod'],
    visitCancelled: booleanValue(row, 'visit_cancelled') || undefined,
    visitCancelledAt: dateTimeString(row, 'visit_cancelled_at'),
    visitCancelReason: optionalString(row, 'visit_cancel_reason'),
  }
}

const CUSTOMER_COUNT_SELECT = `
  COALESCE((
    SELECT json_agg(marker.reservation_id ORDER BY marker.counted_at)::text
    FROM customer_reservation_counts marker
    WHERE marker.customer_id = customers.id
  ), '[]') AS counted_reservation_ids
`

async function readCustomer(
  client: PoolClient,
  id: string,
  lock: '' | 'FOR UPDATE' | 'FOR NO KEY UPDATE' = '',
): Promise<Customer | undefined> {
  const result = await client.query(
    `SELECT customers.*, ${CUSTOMER_COUNT_SELECT} FROM customers WHERE id = $1${lock ? ` ${lock}` : ''}`,
    [id],
  )
  return result.rows[0] ? mapCustomer(result.rows[0]) : undefined
}

function parseIdList(value?: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

async function syncCustomerMarkers(client: PoolClient, customerId: string, reservationIds: string[]): Promise<void> {
  await client.query('DELETE FROM customer_reservation_counts WHERE customer_id = $1', [customerId])
  if (reservationIds.length) {
    await client.query(
      `INSERT INTO customer_reservation_counts (customer_id, reservation_id)
       SELECT $1, candidates.reservation_id
       FROM unnest($2::text[]) AS candidates(reservation_id)
       JOIN reservations ON reservations.id = candidates.reservation_id
       ON CONFLICT DO NOTHING`,
      [customerId, reservationIds],
    )
  }
}

async function linkQuestionnaire(client: PoolClient, questionnaire: QuestionnaireData): Promise<Reservation> {
  const result = await client.query('SELECT * FROM reservations WHERE id = $1 FOR UPDATE', [questionnaire.reservationId])
  if (!result.rows[0]) throw new Error(`Reservation ${questionnaire.reservationId} not found`)
  const reservation = mapReservation(result.rows[0])
  const linked = await client.query(
    'SELECT id FROM questionnaires WHERE reservation_id = $1 ORDER BY submitted_at, id',
    [questionnaire.reservationId],
  )
  const ids = new Set<string>([
    ...(reservation.questionnaireIds ?? '').split('|').filter(Boolean),
    ...linked.rows.map((row) => String(row.id)),
    questionnaire.id,
  ])
  const updated: Reservation = {
    ...reservation,
    questionnaireId: questionnaire.id,
    questionnaireIds: Array.from(ids).join('|'),
    questionnaireCompleted: true,
    updatedAt: new Date().toISOString(),
  }
  await client.query(
    `UPDATE reservations SET questionnaire_id = $1, questionnaire_ids = $2,
       questionnaire_completed = true, updated_at = now() WHERE id = $3`,
    [updated.questionnaireId, updated.questionnaireIds, updated.id],
  )
  await enqueueSheets(client, 'reservation', updated.id, 'upsert')
  return updated
}

async function allocateQuestionnaireId(client: PoolClient): Promise<string> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('umibudou:questionnaire-id'), hashtext('allocator'))")
  const result = await client.query('SELECT id FROM questionnaires UNION ALL SELECT id FROM legacy_questionnaire_exclusions')
  return nextQuestionnaireId(result.rows.map((row) => ({ id: String(row.id) }) as QuestionnaireData))
}

async function allocateCustomerId(client: PoolClient): Promise<string> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('umibudou:customer-id'), hashtext('allocator'))")
  const result = await client.query('SELECT id FROM customers')
  return nextCustomerId(result.rows.map((row) => String(row.id)))
}

async function insertCountMarker(client: PoolClient, customerId: string, reservationId: string): Promise<boolean> {
  const result = await client.query(
    `INSERT INTO customer_reservation_counts (customer_id, reservation_id)
     VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING reservation_id`,
    [customerId, reservationId],
  )
  return Boolean(result.rowCount)
}

/**
 * 同一人物の可能性がある送信を直列化する。照合キー（メール・電話番号・氏名＋生年月日）ごとに
 * トランザクションロックを取り、同時送信で同じ人の顧客を二重作成しないようにする。
 */
async function lockCustomerIdentity(client: PoolClient, form: QuestionnaireFormData): Promise<void> {
  const email = normalizeEmail(form.email)
  const phone = normalizePhoneNumber(form.phone)
  const birthDate = normalizeBirthDate(form.birthDate)
  const name = normalizeName(form.lastName, form.firstName)
  const kana = normalizeKana(form.lastNameKana, form.firstNameKana)
  const keys = [
    email && `email:${email}`,
    phone && `phone:${phone}`,
    birthDate && name && `person:${birthDate}:${name}`,
    birthDate && kana && `kana:${birthDate}:${kana}`,
  ].filter((key): key is string => Boolean(key)).sort()
  for (const key of keys) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('umibudou:customer-identity'), hashtext($1))", [key])
  }
}

/**
 * 生年月日の候補検索に使うゼロ埋めなしの形（例：1990-1-1）。
 * 台帳側の「1990/01/01」「1990年1月1日」もSQLで同じ形にして比べる。
 */
function looseBirthDate(value: string): string {
  const normalized = normalizeBirthDate(value)
  if (!normalized) return ''
  const [year, month, day] = normalized.split('-')
  return `${year}-${Number(month)}-${Number(day)}`
}

/**
 * 照合候補になりうる顧客（メール一致・電話番号の下9桁一致・生年月日一致）を行ロック付きで読み、
 * 共通の照合ルール（customerMatching）で判定する。SQLは候補の絞り込みだけに使う。
 */
async function matchCustomerForQuestionnaire(client: PoolClient, form: QuestionnaireFormData): Promise<CustomerMatch> {
  const email = normalizeEmail(form.email)
  const phone = normalizePhoneNumber(form.phone)
  const birthDate = looseBirthDate(form.birthDate)
  const result = await client.query(
    `SELECT customers.*, ${CUSTOMER_COUNT_SELECT} FROM customers
     WHERE merged_into_customer_id IS NULL
       AND (
         ($1 <> '' AND lower(btrim(normalize(email, NFKC), E' \\t\\r\\n\\f')) = $1)
         OR ($2 <> '' AND right(regexp_replace(normalize(phone, NFKC), '[^0-9]', '', 'g'), 9) = right($2, 9))
         OR ($3 <> '' AND regexp_replace(
               normalize(btrim(birth_date), NFKC),
               '^([0-9]{4})[^0-9]+0?([0-9]{1,2})[^0-9]+0?([0-9]{1,2}).*$',
               '\\1-\\2-\\3'
             ) = $3)
       )
     ORDER BY id FOR UPDATE`,
    [email, phone, birthDate],
  )
  return matchCustomer(result.rows.map(mapCustomer), form)
}

function reviewForMatch(match: CustomerMatch): { requiresStaffReview: boolean; notes: string } {
  if (match.kind === 'review') return { requiresStaffReview: true, notes: reviewNote(match) }
  if (match.kind === 'auto' && match.profileChanges.length > 0) {
    return { requiresStaffReview: true, notes: profileChangeNote(match.customer.id, match.profileChanges) }
  }
  return { requiresStaffReview: false, notes: '' }
}

function questionnaireForInsert(
  input: PublicQuestionnaireSubmission | StaffQuestionnaireSubmission,
  reservation: Reservation,
  customerId: string | undefined,
  requiresStaffReview: boolean,
  staffReviewNotes: string,
): Omit<QuestionnaireData, 'id'> {
  const submittedAt = new Date().toISOString()
  return {
    ...input.formData,
    reservationId: input.reservationId,
    submittedAt,
    customerId,
    submissionId: input.submissionId,
    email: input.formData.email ?? '',
    postalCode: input.formData.postalCode ?? '',
    highBloodPressure: input.formData.highBloodPressure ?? false,
    conditionDetails: input.formData.conditionDetails ?? '',
    sleepHours: input.formData.sleepHours ?? null,
    sleepCategory: input.formData.sleepCategory ?? '',
    lastDivePeriod: input.formData.lastDivePeriod ?? input.formData.lastDiveDate,
    medicalCertificate: input.formData.medicalCertificate ?? false,
    consentAt: submittedAt,
    qrToken: randomBytes(16).toString('base64url'),
    qrExpiresAt: questionnaireTokenExpiryForDiveDate(reservation.diveDate),
    qrUsed: false,
    doctorDivingPermit: '',
    doctorClearance: '',
    staffCheckStatus: '未確認',
    staffCheckNote: '',
    staffReviewStatus: requiresStaffReview ? '要対応' : '未確認',
    staffReviewNotes,
    submissionState: 'complete',
  }
}

async function createPublicCustomer(
  client: PoolClient,
  questionnaire: QuestionnaireData,
): Promise<Customer> {
  const id = await allocateCustomerId(client)
  const customer = newCustomerFromQuestionnaire(questionnaire, id)
  await insertEntity(client, 'customers', 'customer', customer, CUSTOMER_FIELDS as readonly string[])
  return customer
}

/**
 * 名簿追加済み・本人確認済みの問診票について来店回数を1回だけ加算する（Issue #96）。
 * 問診票の行ロックで名簿追加と本人確認の順序を直列化し、どちらが後でも取りこぼさない。
 */
async function recordCheckinVisitInTransaction(
  client: PoolClient,
  questionnaire: QuestionnaireData,
  reservation: Reservation,
): Promise<CheckinVisitResult> {
  if (!hasConfirmedCustomer(questionnaire) || !questionnaire.customerId) return 'unconfirmed'
  const checkedIn = await client.query(
    'SELECT id, customer_id FROM roster_entries WHERE questionnaire_id = $1 AND NOT visit_cancelled LIMIT 1 FOR UPDATE',
    [questionnaire.id],
  )
  const entry = checkedIn.rows[0]
  if (!entry) return 'not_checked_in'
  // 名簿 INSERT の外部キーが保持する KEY SHARE と両立させ、顧客キーを変えない来店加算だけを直列化する。
  const customer = await readCustomer(client, questionnaire.customerId, 'FOR NO KEY UPDATE')
  if (!customer) return 'unconfirmed'
  // 本人確認の前に受付した名簿は顧客IDが空欄。来店回数＝名簿の該当顧客IDの件数（DB設計編 No.21）にそろえるため、
  // 顧客が決まった時点で問診票の顧客ID（docs/12 の正）を記録する。加算済みでも空欄なら埋めて収束させる。
  if (entry.customer_id !== customer.id) await setRosterCustomer(client, String(entry.id), customer.id)
  if (!await insertCountMarker(client, customer.id, reservation.id)) return 'already_counted'
  const previous = normalizeVisitDate(customer.lastVisit)
  const lastVisit = previous > reservation.diveDate ? previous : reservation.diveDate
  await updateEntity(client, 'customers', 'customer', customer.id, {
    visitCount: customer.visitCount + 1,
    lastVisit,
  }, CUSTOMER_FIELDS as readonly string[])
  return 'counted'
}

export async function recordCheckinVisit(questionnaireId: string): Promise<CheckinVisitResult> {
  return withTransaction(async (client) => {
    const locked = await lockQuestionnaireReservation(client, questionnaireId)
    if (!locked) return 'unconfirmed'
    return recordCheckinVisitInTransaction(client, locked.questionnaire, locked.reservation)
  })
}

async function setRosterCustomer(client: PoolClient, rosterId: string, customerId: string): Promise<void> {
  const result = await client.query('UPDATE roster_entries SET customer_id = $2 WHERE id = $1', [rosterId, customerId || null])
  if (!result.rowCount) throw new Error(`Roster entry ${rosterId} not found`)
  await enqueueSheets(client, 'roster', rosterId, 'upsert')
}

export async function updateRoster(
  id: string,
  data: Partial<Pick<RosterEntry, 'customerId' | 'visitCancelled' | 'visitCancelledAt' | 'visitCancelReason'>>,
): Promise<void> {
  return withTransaction(async (client) => {
    const sets: string[] = []
    const params: unknown[] = [id]
    if (data.customerId !== undefined) {
      params.push(data.customerId || null)
      sets.push(`customer_id = $${params.length}`)
    }
    if (data.visitCancelled !== undefined) {
      params.push(Boolean(data.visitCancelled))
      sets.push(`visit_cancelled = $${params.length}`)
    }
    if (data.visitCancelledAt !== undefined) {
      params.push(data.visitCancelledAt || null)
      sets.push(`visit_cancelled_at = $${params.length}`)
    }
    if (data.visitCancelReason !== undefined) {
      params.push(data.visitCancelReason)
      sets.push(`visit_cancel_reason = $${params.length}`)
    }
    if (sets.length === 0) return
    const result = await client.query(
      `UPDATE roster_entries SET ${sets.join(', ')} WHERE id = $1`,
      params,
    )
    if (!result.rowCount) throw new Error(`Roster entry ${id} not found`)
    await enqueueSheets(client, 'roster', id, 'upsert')
  })
}

/**
 * 受付済み名簿を「海況中止・来店対象外」として記録し、加算済みの来店回数・最終来店日を取り消す（PostgreSQL用・Issue #177）。
 */
export async function cancelRosterVisit(
  rosterId: string,
  reason = '',
): Promise<CancelRosterVisitResult> {
  try {
    return await withTransaction(async (client) => {
      const entryResult = await client.query(
        'SELECT * FROM roster_entries WHERE id = $1 FOR UPDATE',
        [rosterId],
      )
      if (!entryResult.rows[0]) return { status: 'not_found' }
      const entry = mapRosterEntry(entryResult.rows[0])
      if (entry.visitCancelled) {
        return { status: 'already_cancelled', visitReverted: false, entry }
      }

      const cancelledAt = new Date().toISOString()
      const trimmedReason = reason.trim().slice(0, 200)
      const updatedRow = await client.query(
        `UPDATE roster_entries
         SET visit_cancelled = true, visit_cancelled_at = $2, visit_cancel_reason = $3
         WHERE id = $1
         RETURNING *`,
        [rosterId, cancelledAt, trimmedReason],
      )
      await enqueueSheets(client, 'roster', rosterId, 'upsert')
      const updatedEntry = mapRosterEntry(updatedRow.rows[0])

      if (!updatedEntry.customerId || !updatedEntry.reservationId) {
        return { status: 'cancelled', visitReverted: false, entry: updatedEntry }
      }

      const otherActive = await client.query(
        `SELECT 1 FROM roster_entries
         WHERE customer_id = $1 AND reservation_id = $2 AND id <> $3 AND NOT visit_cancelled
         LIMIT 1`,
        [updatedEntry.customerId, updatedEntry.reservationId, rosterId],
      )
      if (otherActive.rows[0]) {
        return { status: 'cancelled', visitReverted: false, entry: updatedEntry }
      }

      const customer = await readCustomer(client, updatedEntry.customerId, 'FOR NO KEY UPDATE')
      if (!customer) {
        return { status: 'cancelled', visitReverted: false, entry: updatedEntry }
      }

      const deletedMarker = await client.query(
        `DELETE FROM customer_reservation_counts
         WHERE customer_id = $1 AND reservation_id = $2
         RETURNING reservation_id`,
        [customer.id, updatedEntry.reservationId],
      )
      if (!deletedMarker.rows[0]) {
        return { status: 'cancelled', visitReverted: false, entry: updatedEntry }
      }

      const nextVisitCount = Math.max(0, customer.visitCount - 1)
      let lastVisit = normalizeVisitDate(customer.lastVisit)
      const cancelledDate = normalizeVisitDate(updatedEntry.diveDate)
      if (nextVisitCount === 0) {
        lastVisit = ''
      } else if (!lastVisit || cancelledDate >= lastVisit) {
        const latestResult = await client.query(
          `SELECT MAX(d) AS latest_date FROM (
            SELECT dive_date AS d FROM roster_entries
            WHERE customer_id = $1 AND NOT visit_cancelled AND id <> $2
            UNION ALL
            SELECT r.dive_date AS d
            FROM customer_reservation_counts c
            JOIN reservations r ON r.id = c.reservation_id
            WHERE c.customer_id = $1
          ) dates`,
          [customer.id, rosterId],
        )
        lastVisit = normalizeVisitDate(optionalString(latestResult.rows[0] ?? {}, 'latest_date'))
      }

      await updateEntity(client, 'customers', 'customer', customer.id, {
        visitCount: nextVisitCount,
        lastVisit,
      }, CUSTOMER_FIELDS as readonly string[])

      return { status: 'cancelled', visitReverted: true, entry: updatedEntry }
    })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error &&
      (error.code === '55P03' || error.code === '40P01')) {
      throw new DataStoreConflictError()
    }
    throw error
  }
}

/** 照合ルールで自動紐付けした既存顧客へ、問診の申告と空欄補完を反映する。来店回数は受付時に加算する（docs/13） */
async function applyAutoLinkedQuestionnaire(
  client: PoolClient,
  customer: Customer,
  questionnaire: QuestionnaireData,
): Promise<void> {
  const delta = autoLinkedCustomerUpdate(customer, questionnaire)
  const updatedAt = new Date().toISOString()
  await updateEntity(
    client, 'customers', 'customer', customer.id, { ...customer, ...delta, updatedAt },
    CUSTOMER_FIELDS as readonly string[], { ...delta, updatedAt }, updatedAt,
  )
}

/** 交代提出と同じ順で予約行、問診行をロックする。読取の間に予約との紐付けが変わった票は扱わない。 */
async function lockQuestionnaireReservation(client: PoolClient, questionnaireId: string) {
  const reference = await client.query('SELECT * FROM questionnaires WHERE id = $1', [questionnaireId])
  if (!reference.rows[0]) return undefined
  const reservationId = stringValue(reference.rows[0], 'reservation_id')
  // 名簿・来店マーカーの外部キー検証と両立し、予約の状態変更とは直列化する。
  const reservation = await client.query('SELECT * FROM reservations WHERE id = $1 FOR NO KEY UPDATE', [reservationId])
  if (!reservation.rows[0]) return undefined
  const result = await client.query('SELECT * FROM questionnaires WHERE id = $1 FOR UPDATE', [questionnaireId])
  if (!result.rows[0] || stringValue(result.rows[0], 'reservation_id') !== reservationId) return undefined
  return { questionnaire: mapQuestionnaire(result.rows[0]), reservation: mapReservation(reservation.rows[0]) }
}

/** 代表者本人の問診が顧客に紐付いたら、予約の顧客IDを代表者の顧客にする（未設定のときだけ） */
async function linkReservationRepresentative(
  client: PoolClient,
  questionnaire: QuestionnaireData,
  customerId: string,
): Promise<void> {
  const result = await client.query('SELECT * FROM reservations WHERE id = $1 FOR UPDATE', [questionnaire.reservationId])
  if (!result.rows[0]) return
  const reservation = mapReservation(result.rows[0])
  if (reservation.customerId || reservation.customerIdManual || !isReservationRepresentative(reservation, questionnaire)) return
  await client.query(
    'UPDATE reservations SET customer_id = $1, updated_at = now() WHERE id = $2 AND customer_id IS NULL AND NOT customer_id_manual',
    [customerId, reservation.id],
  )
  await enqueueSheets(client, 'reservation', reservation.id, 'upsert')
}

export async function getReservations(): Promise<Reservation[]> {
  const result = await query('SELECT * FROM reservations ORDER BY dive_date, time, id')
  return result.rows.map(mapReservation)
}

export async function findReservationByPublicRequestKey(requestKey: string): Promise<Reservation | undefined> {
  const result = await query('SELECT * FROM reservations WHERE public_request_key = $1', [requestKey])
  return result.rows[0] ? mapReservation(result.rows[0]) : undefined
}

export async function countRecentPublicReservationsByEmail(normalizedEmail: string, sinceIso: string): Promise<number> {
  const result = await query<{ count: string }>(
    "SELECT count(*) AS count FROM reservations WHERE channel = 'hp' AND lower(btrim(guest_email)) = $1 AND created_at >= $2",
    [normalizedEmail, sinceIso],
  )
  return Number(result.rows[0]?.count ?? 0)
}

export async function addReservation(input: ReservationInput): Promise<Reservation> {
  const normalized = normalizeReservationInput(input)
  const reservation: Reservation = {
    ...normalized,
    questionnaireToken: normalized.questionnaireToken ?? createReservationQuestionnaireToken(),
    questionnaireTokenExpiresAt: normalized.questionnaireTokenExpiresAt ?? questionnaireTokenExpiryForDiveDate(normalized.diveDate),
  }
  await withTransaction(async (client) => {
    await insertEntity(client, 'reservations', 'reservation', reservation, RESERVATION_FIELDS as readonly string[])
  })
  return reservation
}

function samePublicReservation(existing: Reservation, incoming: Reservation): boolean {
  return existing.guestName === incoming.guestName &&
    existing.guestPhone === incoming.guestPhone &&
    existing.guestEmail === incoming.guestEmail &&
    existing.diveDate === incoming.diveDate &&
    existing.timeSlot === incoming.timeSlot &&
    existing.courseId === incoming.courseId &&
    existing.guestCount === incoming.guestCount &&
    (existing.divePoint ?? '') === (incoming.divePoint ?? '') &&
    (existing.staffNote ?? '') === (incoming.staffNote ?? '')
}

const IMMUTABLE_EMAIL_FIELDS: (keyof ReservationEmail)[] = [
  'id', 'reservationId', 'requestKey', 'recipientEmail', 'guestName', 'diveDate',
  'timeSlot', 'courseId', 'courseName', 'guestCount',
]

async function insertReservationEmail(client: PoolClient, email: ReservationEmail): Promise<void> {
  const statement = insertSql('reservation_emails', dbEntries(email, RESERVATION_EMAIL_FIELDS))
  const result = await client.query(
    `${statement.sql} ON CONFLICT (reservation_id) DO NOTHING RETURNING id`,
    statement.values,
  )
  if (result.rowCount) return
  const existing = await client.query('SELECT * FROM reservation_emails WHERE reservation_id = $1', [email.reservationId])
  if (!existing.rows[0]) throw new Error('Reservation email insert conflict')
  const saved = mapReservationEmail(existing.rows[0])
  if (IMMUTABLE_EMAIL_FIELDS.some((field) => saved[field] !== email[field])) {
    throw new Error('Reservation email snapshot conflict')
  }
}

/** Persist a public booking and its receipt in one transaction across all instances. */
export async function createPublicReservationWithReceipt(
  reservation: Reservation,
  email: ReservationEmail,
): Promise<{ status: 'created' | 'replayed' | 'conflict'; reservation: Reservation }> {
  if (!reservation.publicRequestKey || reservation.publicRequestKey !== email.requestKey ||
      reservation.id !== email.reservationId || !reservation.guestEmail) {
    throw new Error('Public reservation receipt does not match its reservation')
  }
  return withTransaction(async (client) => {
    // Serializes retries for one key; the unique index is the final backstop.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [reservation.publicRequestKey])
    const found = await client.query(
      'SELECT * FROM reservations WHERE public_request_key = $1 FOR UPDATE',
      [reservation.publicRequestKey],
    )
    if (found.rows[0]) {
      const existing = mapReservation(found.rows[0])
      if (!samePublicReservation(existing, reservation)) return { status: 'conflict', reservation: existing }
      await insertReservationEmail(client, {
        ...email,
        id: `RE-${existing.id}`,
        reservationId: existing.id,
        recipientEmail: existing.guestEmail ?? email.recipientEmail,
        guestName: existing.guestName,
        diveDate: existing.diveDate,
        timeSlot: existing.timeSlot,
        courseId: existing.courseId ?? '',
        courseName: existing.courseName,
        guestCount: existing.guestCount,
      })
      return { status: 'replayed', reservation: existing }
    }
    await insertEntity(client, 'reservations', 'reservation', reservation, RESERVATION_FIELDS as readonly string[])
    await insertReservationEmail(client, email)
    return { status: 'created', reservation }
  })
}

export async function getReservationEmails(): Promise<ReservationEmail[]> {
  const result = await query('SELECT * FROM reservation_emails ORDER BY created_at, id')
  return result.rows.map(mapReservationEmail)
}

export async function addReservationEmail(email: ReservationEmail): Promise<void> {
  await withTransaction((client) => insertReservationEmail(client, email))
}

export async function updateReservationEmail(id: string, patch: Partial<ReservationEmail>): Promise<void> {
  const entries = dbEntries(patch, RESERVATION_EMAIL_PATCH_FIELDS, true)
  if (!entries.length) return
  const assignments = entries.map(([column], index) => `${column} = $${index + 1}`)
  const result = await query(
    `UPDATE reservation_emails SET ${assignments.join(', ')} WHERE id = $${entries.length + 1}`,
    [...entries.map(([, value]) => value), id],
  )
  if (!result.rowCount) throw new Error(`Reservation email ${id} not found`)
}

/** Claim one due receipt without letting another worker claim the same row. */
export async function claimReservationEmail(
  nowMs: number,
  maxAttempts: number,
  leaseMs: number,
): Promise<ReservationEmail | undefined> {
  const now = new Date(nowMs).toISOString()
  const until = new Date(nowMs + leaseMs).toISOString()
  return withTransaction(async (client) => {
    const result = await client.query(
      `WITH candidate AS (
         SELECT id FROM reservation_emails
         WHERE attempt_count < $2 AND available_at <= $1
           AND (status IN ('pending', 'failed') OR
             (status = 'sending' AND (locked_until IS NULL OR locked_until <= $1)))
         ORDER BY created_at, id
         FOR UPDATE SKIP LOCKED LIMIT 1
       )
       UPDATE reservation_emails AS email
       SET status = 'sending', attempt_count = email.attempt_count + 1,
           last_attempt_at = $1, locked_until = $3
       FROM candidate WHERE email.id = candidate.id
       RETURNING email.*`,
      [now, maxAttempts, until],
    )
    return result.rows[0] ? mapReservationEmail(result.rows[0]) : undefined
  })
}

/** Complete or release a lease only if this worker still owns its exact attempt. */
export async function updateReservationEmailIfClaimed(
  id: string,
  attemptCount: number,
  lockedUntil: string,
  patch: Partial<ReservationEmail>,
): Promise<boolean> {
  const entries = dbEntries(patch, RESERVATION_EMAIL_PATCH_FIELDS, true)
  if (!entries.length) return false
  const assignments = entries.map(([column], index) => `${column} = $${index + 1}`)
  const values = entries.map(([, value]) => value)
  const result = await query(
    `UPDATE reservation_emails SET ${assignments.join(', ')}
     WHERE id = $${values.length + 1} AND status = 'sending'
       AND attempt_count = $${values.length + 2}
       AND locked_until = $${values.length + 3}`,
    [...values, id, attemptCount, lockedUntil],
  )
  return Boolean(result.rowCount)
}

/** Requeue under a row lock, without taking an active worker's lease. */
export async function retryReservationEmailByReservationId(
  reservationId: string,
): Promise<'requeued' | 'already_sent' | 'not_found' | 'in_progress'> {
  return withTransaction(async (client) => {
    const result = await client.query(
      'SELECT status, locked_until FROM reservation_emails WHERE reservation_id = $1 FOR UPDATE',
      [reservationId],
    )
    const row = result.rows[0]
    if (!row) return 'not_found'
    if (row.status === 'sent') return 'already_sent'
    const lockedUntil = dateTimeString(row, 'locked_until')
    if (row.status === 'sending' && lockedUntil && Date.parse(lockedUntil) > Date.now()) {
      return 'in_progress'
    }
    await client.query(
      `UPDATE reservation_emails
       SET status = 'pending', attempt_count = 0, available_at = now(),
           locked_until = NULL, last_attempt_at = NULL, last_error = NULL
       WHERE reservation_id = $1`,
      [reservationId],
    )
    return 'requeued'
  })
}

export async function updateReservation(
  id: string,
  input: ReservationInput,
  expectedUpdatedAt?: string,
): Promise<void> {
  await withTransaction(async (client) => {
    const result = await client.query('SELECT * FROM reservations WHERE id = $1 FOR UPDATE', [id])
    if (!result.rows[0]) throw new Error(`Reservation ${id} not found`)
    const existing = mapReservation(result.rows[0])
    if (expectedUpdatedAt !== undefined && (existing.updatedAt ?? '') !== expectedUpdatedAt) {
      throw new DataStoreConflictError()
    }
    const patch = normalizeReservationPatch(input)
    const updatedAt = typeof patch.updatedAt === 'string' ? patch.updatedAt : new Date().toISOString()
    const updated = { ...existing, ...patch, updatedAt }
    if (patch.diveDate !== undefined && patch.questionnaireTokenExpiresAt == null) {
      updated.questionnaireTokenExpiresAt = questionnaireTokenExpiryForDiveDate(updated.diveDate)
    }
    const changes = { ...patch, updatedAt }
    if (patch.diveDate !== undefined && patch.questionnaireTokenExpiresAt == null) {
      changes.questionnaireTokenExpiresAt = updated.questionnaireTokenExpiresAt
    }
    await updateEntity(client, 'reservations', 'reservation', id, updated, RESERVATION_FIELDS as readonly string[], changes, updatedAt)
  })
}

/**
 * 問診票・名簿が紐付いていない予約のみを物理削除する。
 * 予約行を FOR UPDATE でロックした同一トランザクション内で関連レコードを確認する。
 */
export async function deleteReservation(
  id: string,
): Promise<'deleted' | 'not_found' | 'has_related_records'> {
  return withTransaction(async (client) => {
    const locked = await client.query<{ id: string }>(
      'SELECT id FROM reservations WHERE id = $1 FOR UPDATE',
      [id],
    )
    if (!locked.rows[0]) return 'not_found'

    const [linkedQuestionnaire, linkedRoster] = await Promise.all([
      client.query('SELECT 1 FROM questionnaires WHERE reservation_id = $1 LIMIT 1', [id]),
      client.query('SELECT 1 FROM roster_entries WHERE reservation_id = $1 LIMIT 1', [id]),
    ])
    if (linkedQuestionnaire.rows.length > 0 || linkedRoster.rows.length > 0) {
      return 'has_related_records'
    }

    await client.query('DELETE FROM customer_reservation_counts WHERE reservation_id = $1', [id])
    await client.query('DELETE FROM reservation_emails WHERE reservation_id = $1', [id])
    await client.query('DELETE FROM legacy_questionnaire_exclusions WHERE reservation_id = $1', [id])
    await client.query('DELETE FROM questionnaire_drafts WHERE reservation_id = $1', [id])
    await client.query('DELETE FROM reservations WHERE id = $1', [id])
    return 'deleted'
  })
}

export async function getQuestionnaires(): Promise<QuestionnaireData[]> {
  const result = await query('SELECT * FROM questionnaires ORDER BY submitted_at, id')
  return result.rows.map(mapQuestionnaire)
}

export async function getReservationById(id: string): Promise<Reservation | undefined> {
  const result = await query('SELECT * FROM reservations WHERE id = $1', [id])
  return result.rows[0] ? mapReservation(result.rows[0]) : undefined
}

export async function getQuestionnairesByReservationId(reservationId: string): Promise<QuestionnaireData[]> {
  const result = await query('SELECT * FROM questionnaires WHERE reservation_id = $1 ORDER BY submitted_at, id', [reservationId])
  return result.rows.map(mapQuestionnaire)
}

export async function getQuestionnaireBySubmissionId(submissionId: string): Promise<QuestionnaireData | undefined> {
  const result = await query('SELECT * FROM questionnaires WHERE submission_id = $1', [submissionId])
  return result.rows[0] ? mapQuestionnaire(result.rows[0]) : undefined
}

/** 公開API用：トークンに対応する予約1件と、その予約の問診だけを読む（全件を読まない） */
export async function getQuestionnaireAccessScope(token: string): Promise<{ reservations: Reservation[]; questionnaires: QuestionnaireData[] }> {
  const shared = await query('SELECT * FROM reservations WHERE questionnaire_token = $1', [token])
  let reservationId: string | undefined = shared.rows[0]?.id as string | undefined
  if (!reservationId) {
    const replacement = await query(
      "SELECT reservation_id FROM questionnaires WHERE replacement_token = $1 AND replacement_token <> '' AND participant_status = 'replaced' LIMIT 1",
      [token],
    )
    reservationId = replacement.rows[0]?.reservation_id as string | undefined
  }
  if (!reservationId) return { reservations: [], questionnaires: [] }
  const reservation = shared.rows[0] ? mapReservation(shared.rows[0]) : await getReservationById(reservationId)
  return {
    reservations: reservation ? [reservation] : [],
    questionnaires: await getQuestionnairesByReservationId(reservationId),
  }
}

export async function addQuestionnaire(data: Omit<QuestionnaireData, 'id'>): Promise<QuestionnaireData> {
  return withTransaction(async (client) => {
    await client.query('SELECT id FROM reservations WHERE id = $1 FOR UPDATE', [data.reservationId])
    const questionnaire: QuestionnaireData = {
      submissionState: 'complete',
      ...data,
      id: await allocateQuestionnaireId(client),
    }
    await insertEntity(client, 'questionnaires', 'questionnaire', questionnaire, QUESTIONNAIRE_FIELDS as readonly string[])
    await linkQuestionnaire(client, questionnaire)
    return questionnaire
  })
}

export async function searchQuestionnaires(search: string): Promise<QuestionnaireData[]> {
  const all = await getQuestionnaires()
  return all.filter((questionnaire) => matchesQuestionnaire(questionnaire, search))
}

export async function getQuestionnaireById(id: string): Promise<QuestionnaireData | undefined> {
  const result = await query('SELECT * FROM questionnaires WHERE id = $1', [id])
  return result.rows[0] ? mapQuestionnaire(result.rows[0]) : undefined
}

export async function updateQuestionnaire(
  id: string,
  data: Partial<QuestionnaireData>,
): Promise<QuestionnaireData> {
  return withTransaction(async (client) => {
    const result = await client.query('SELECT * FROM questionnaires WHERE id = $1 FOR UPDATE', [id])
    if (!result.rows[0]) throw new Error(`Questionnaire ${id} not found`)
    const updated: QuestionnaireData = { ...mapQuestionnaire(result.rows[0]), ...data, id }
    await updateEntity(client, 'questionnaires', 'questionnaire', id, updated, QUESTIONNAIRE_FIELDS as readonly string[], data)
    return updated
  })
}

export async function getCustomers(): Promise<Customer[]> {
  const result = await query(`SELECT customers.*, ${CUSTOMER_COUNT_SELECT} FROM customers ORDER BY id`)
  return result.rows.map(mapCustomer)
}

export async function searchCustomers(search: string): Promise<Customer[]> {
  return (await getCustomers()).filter((customer) => matchesCustomer(customer, search))
}

export async function getRoster(): Promise<RosterEntry[]> {
  const result = await query('SELECT * FROM roster_entries ORDER BY checked_in_at DESC, id')
  return result.rows.map(mapRosterEntry)
}

async function insertRoster(client: PoolClient, data: RosterEntry): Promise<RosterEntry> {
  const result = await client.query(
    `INSERT INTO roster_entries (
      id, dive_date, reservation_id, questionnaire_id, customer_id, name, name_kana,
      birth_date, age, gender, address, phone, emergency_contact, emergency_phone,
      course, staff_name, checked_in_at, check_in_method
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18
    ) ON CONFLICT (questionnaire_id) DO NOTHING RETURNING *`,
    [
      data.id,
      data.diveDate,
      data.reservationId,
      data.questionnaireId,
      data.customerId || null,
      data.name,
      data.nameKana,
      data.birthDate,
      data.age,
      data.gender,
      data.address,
      data.phone,
      data.emergencyContact,
      data.emergencyPhone,
      data.course,
      data.staffName,
      data.checkedInAt,
      data.checkInMethod,
    ],
  )
  if (result.rows[0]) {
    await enqueueSheets(client, 'roster', String(result.rows[0].id), 'upsert')
    return mapRosterEntry(result.rows[0])
  }
  const existing = await client.query(
    'SELECT * FROM roster_entries WHERE questionnaire_id = $1',
    [data.questionnaireId],
  )
  if (!existing.rows[0]) throw new Error('Failed to save roster entry')
  return mapRosterEntry(existing.rows[0])
}

async function assertHandoffRosterEntry(
  client: PoolClient,
  data: RosterEntry,
  questionnaire: QuestionnaireData,
  reservation: Reservation,
): Promise<void> {
  if (
    !isActiveParticipantQuestionnaire(questionnaire) ||
    questionnaire.reservationId !== data.reservationId ||
    questionnaire.checkinHoldReason?.trim() ||
    !questionnaire.agreeRisk || !questionnaire.agreeMedical ||
    (hasConfirmedCustomer(questionnaire) ? questionnaire.customerId ?? '' : '') !== data.customerId
  ) {
    throw new DataStoreError('checkin_questionnaire_changed')
  }
  if (!isConfirmedReservationStatus(reservation.status) || reservation.diveDate !== data.diveDate) {
    throw new DataStoreError('reservation_not_confirmed')
  }
  if (data.customerId) {
    // 顧客統合は顧客行を先にロックする。外部キー検証で相互待ちになる前に受付を中断する。
    try {
      const { rowCount } = await client.query(
        'SELECT id FROM customers WHERE id = $1 FOR KEY SHARE NOWAIT',
        [data.customerId],
      )
      if (!rowCount) throw new DataStoreError('checkin_questionnaire_changed')
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === '55P03') {
        throw new DataStoreError('checkin_questionnaire_changed')
      }
      throw error
    }
  }
}

export async function addRoster(
  data: RosterEntry,
  { requireConfirmedReservation = false }: RosterWriteOptions = {},
): Promise<RosterEntry> {
  return withDeadlockRetry(async (client) => {
    if (requireConfirmedReservation) {
      const locked = await lockQuestionnaireReservation(client, data.questionnaireId)
      if (!locked) throw new DataStoreError('checkin_questionnaire_changed')
      await assertHandoffRosterEntry(client, data, locked.questionnaire, locked.reservation)
    }
    return insertRoster(client, data)
  })
}

export async function checkInRoster(
  questionnaireId: string,
  decide: RosterCheckinDecision,
  { requireConfirmedReservation = false }: RosterWriteOptions = {},
): Promise<RosterCheckinResult> {
  return withDeadlockRetry(async (client) => {
    const locked = await lockQuestionnaireReservation(client, questionnaireId)
    if (!locked) return { error: '問診情報が見つかりません' }
    const { questionnaire, reservation } = locked
    const result = await client.query('SELECT * FROM roster_entries WHERE questionnaire_id = $1', [questionnaireId])
    const existing = result.rows[0] ? mapRosterEntry(result.rows[0]) : undefined
    const decision = decide(questionnaire, reservation, existing)
    if ('error' in decision) return decision
    if (!existing && requireConfirmedReservation) {
      await assertHandoffRosterEntry(client, decision.entry, questionnaire, reservation)
    }
    const entry = existing ?? await insertRoster(client, decision.entry)
    if (!questionnaire.qrUsed) {
      await updateEntity(client, 'questionnaires', 'questionnaire', questionnaireId, {
        qrUsed: true,
      }, QUESTIONNAIRE_FIELDS as readonly string[])
    }
    const visit = await recordCheckinVisitInTransaction(client, questionnaire, reservation)
    return { ok: true, entry, ...(existing ? { alreadyExists: true } : {}), visit }
  })
}

export async function consumeCheckinQr(token: string, decide: CheckinQrDecision): Promise<CheckinQrResult> {
  return withDeadlockRetry(async (client) => {
    const reference = await client.query('SELECT id FROM questionnaires WHERE qr_token = $1', [token])
    if (!reference.rows[0]) return decide(undefined, undefined)
    const locked = await lockQuestionnaireReservation(client, stringValue(reference.rows[0], 'id'))
    if (!locked || locked.questionnaire.qrToken !== token) return decide(undefined, undefined)

    const result = decide(locked.questionnaire, locked.reservation)
    if (!('error' in result) && !result.alreadyCheckedIn) {
      await updateEntity(client, 'questionnaires', 'questionnaire', locked.questionnaire.id, {
        qrUsed: true,
      }, QUESTIONNAIRE_FIELDS as readonly string[])
    }
    return result
  })
}

export async function addCustomer(data: Customer): Promise<void> {
  await withTransaction(async (client) => {
    await insertEntity(client, 'customers', 'customer', data, CUSTOMER_FIELDS as readonly string[])
    await syncCustomerMarkers(client, data.id, parseIdList(data.countedReservationIds))
  })
}

/**
 * スタッフの手動登録（Issue #141）。照合と追加の間に他の登録が割り込まないよう、
 * 手動登録どうしは共通のロックで、問診からの登録とは照合キーごとのロック（lockCustomerIdentity）で直列化する。
 */
export async function addCustomerUnlessDuplicate<T>(
  data: Customer,
  findDuplicates: (customers: Customer[]) => T[],
): Promise<{ status: 'created' } | { status: 'duplicate'; candidates: T[] }> {
  return withTransaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('umibudou:customer-registration'), hashtext('manual'))")
    await lockCustomerIdentity(client, data as unknown as QuestionnaireFormData)
    const result = await client.query(`SELECT customers.*, ${CUSTOMER_COUNT_SELECT} FROM customers ORDER BY id`)
    const candidates = findDuplicates(result.rows.map(mapCustomer))
    if (candidates.length > 0) return { status: 'duplicate' as const, candidates }
    await insertEntity(client, 'customers', 'customer', data, CUSTOMER_FIELDS as readonly string[])
    await syncCustomerMarkers(client, data.id, parseIdList(data.countedReservationIds))
    return { status: 'created' as const }
  })
}

async function updateLockedCustomer(client: PoolClient, existing: Customer, data: Partial<Customer>): Promise<void> {
  const updatedAt = typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString()
  const updated: Customer = { ...existing, ...data, updatedAt }
  await updateEntity(client, 'customers', 'customer', existing.id, updated, CUSTOMER_FIELDS as readonly string[], {
    ...data,
    updatedAt,
  }, updatedAt)
  if (data.countedReservationIds !== undefined) {
    await syncCustomerMarkers(client, existing.id, parseIdList(data.countedReservationIds))
  }
}

export async function updateCustomer(
  id: string,
  data: Partial<Customer>,
  expectedUpdatedAt?: string,
): Promise<void> {
  await withTransaction(async (client) => {
    const existing = await readCustomer(client, id, 'FOR UPDATE')
    if (!existing) throw new Error(`Customer ${id} not found`)
    if (expectedUpdatedAt !== undefined && (existing.updatedAt ?? '') !== expectedUpdatedAt) {
      throw new DataStoreConflictError()
    }
    await updateLockedCustomer(client, existing, data)
  })
}

export async function updateVisitReview<T>(
  id: string,
  decide: (current: Customer | undefined, roster: RosterEntry[], questionnaires: QuestionnaireData[]) => {
    result: T
    update?: Partial<Customer>
  },
): Promise<T> {
  try {
    return await withTransaction(async (client) => {
      // 行ロックだけでは、新規受付や別の顧客からの付け替えが照合後に割り込める。
      // 先に問診・名簿の書き込みを止め、顧客との逆順ロックが長く待たないようにする。
      await client.query('LOCK TABLE questionnaires, roster_entries IN SHARE MODE NOWAIT')
      await client.query("SET LOCAL lock_timeout = '1s'")
      const current = await readCustomer(client, id, 'FOR UPDATE')
      if (!current) return decide(undefined, [], []).result

      const roster = await client.query(`
        SELECT r.*
        FROM roster_entries r
        JOIN questionnaires q ON q.id = r.questionnaire_id
        WHERE r.customer_id = $1 OR q.customer_id = $1
        ORDER BY r.checked_in_at DESC, r.id
      `, [id])
      const questionnaires = await client.query(`
        SELECT q.*
        FROM questionnaires q
        WHERE q.customer_id = $1 OR EXISTS (
          SELECT 1 FROM roster_entries r WHERE r.questionnaire_id = q.id AND r.customer_id = $1
        )
      `, [id])
      const { result, update } = decide(current, roster.rows.map(mapRosterEntry), questionnaires.rows.map(mapQuestionnaire))
      if (update) await updateLockedCustomer(client, current, update)
      return result
    })
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error &&
      (error.code === '55P03' || error.code === '40P01')) {
      throw new DataStoreConflictError()
    }
    throw error
  }
}

async function submitQuestionnaire(
  input: PublicQuestionnaireSubmission | StaffQuestionnaireSubmission,
): Promise<PublicQuestionnaireSubmissionResult> {
  const isPublicSubmission = 'reservationToken' in input
  return withTransaction(async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('umibudou:questionnaire-submission'), hashtext($1))",
      [input.submissionId],
    )
    const reservationResult = await client.query('SELECT * FROM reservations WHERE id = $1 FOR UPDATE', [input.reservationId])
    const priorResult = await client.query(
      'SELECT * FROM questionnaires WHERE submission_id = $1',
      [input.submissionId],
    )
    let prior = priorResult.rows[0] ? mapQuestionnaire(priorResult.rows[0]) : undefined
    if (prior && prior.reservationId !== input.reservationId) {
      throw new DataStoreError('submission_conflict')
    }

    if (!reservationResult.rows[0]) throw new DataStoreError('reservation_not_found')
    const reservation = mapReservation(reservationResult.rows[0])
    // Recheck cancellation after acquiring the reservation row lock so a concurrent
    // cancellation that committed after the API precheck cannot accept a new submission.
    if (!isQuestionnaireReservationAllowed(reservation.status)) {
      throw new DataStoreError('reservation_not_found')
    }
    const replacementToken = isPublicSubmission ? input.replacementToken?.trim() : undefined
    if (
      isPublicSubmission &&
      !replacementToken &&
      (!reservation.questionnaireToken || reservation.questionnaireToken !== input.reservationToken)
    ) {
      throw new DataStoreError('reservation_not_found')
    }

    if (isPublicSubmission && prior) {
      // 予約ロック取得後、QRだけを更新する受付経路とも問診行のロックで直列化する。
      const lockedPrior = await client.query(
        'SELECT * FROM questionnaires WHERE id = $1 AND reservation_id = $2 AND submission_id = $3 FOR NO KEY UPDATE',
        [prior.id, reservation.id, input.submissionId],
      )
      if (!lockedPrior.rows[0]) throw new DataStoreError('submission_conflict')
      prior = mapQuestionnaire(lockedPrior.rows[0])
    }

    let replacementSourceId: string | null = null
    let remainingGuestSlots = 0
    if (isPublicSubmission && replacementToken) {
      const sourceResult = await client.query(
        "SELECT * FROM questionnaires WHERE reservation_id = $1 AND participant_status = 'replaced' AND replacement_token = $2 FOR UPDATE",
        [reservation.id, replacementToken],
      )
      const source = sourceResult.rows[0] ? mapQuestionnaire(sourceResult.rows[0]) : undefined
      if (!source) {
        throw new DataStoreError('reservation_not_found')
      }
      if (prior) {
        if (source.replacementUsedByQuestionnaireId !== prior.id) {
          throw new DataStoreError('submission_conflict')
        }
        if (!isActiveParticipantQuestionnaire(prior) || (prior.submissionState === 'complete' && getQrError(prior))) {
          throw new DataStoreError('replacement_token_used')
        }
        if (prior.submissionState === 'pending') {
          throw new DataStoreError('questionnaire_replay_incomplete')
        }
        return {
          status: 'replayed',
          questionnaire: prior,
          requiresStaffReview: prior.staffReviewStatus === '要対応',
          hasNextParticipant: false,
        }
      }
      if (source.replacementUsedByQuestionnaireId) {
        throw new DataStoreError('replacement_token_used')
      }
      const expiry = source.replacementTokenExpiresAt ? new Date(source.replacementTokenExpiresAt) : null
      const reservationExpiry = new Date(questionnaireTokenExpiryForDiveDate(reservation.diveDate))
      if (
        !expiry ||
        Number.isNaN(expiry.getTime()) ||
        expiry.getTime() <= Date.now() ||
        reservationExpiry.getTime() <= Date.now()
      ) {
        throw new DataStoreError('questionnaire_expired')
      }
      replacementSourceId = source.id
    } else if (prior) {
      if (isPublicSubmission &&
        (!isActiveParticipantQuestionnaire(prior) || (prior.submissionState === 'complete' && getQrError(prior)))) {
        throw new DataStoreError('questionnaire_replay_unavailable')
      }
      // 旧ストアから取り込まれた未完了票には、提出完了の応答を返さない。
      if (isPublicSubmission && prior.submissionState === 'pending') {
        throw new DataStoreError('questionnaire_replay_incomplete')
      }
    }

    if (isPublicSubmission && !replacementToken) {
      const expiry = reservation.questionnaireTokenExpiresAt ? new Date(reservation.questionnaireTokenExpiresAt) : null
      const expired = !expiry || Number.isNaN(expiry.getTime()) || expiry.getTime() <= Date.now()
      if (!prior && expired) {
        throw new DataStoreError('questionnaire_expired')
      }

      if (!expired) {
        const capacity = Number.isFinite(reservation.guestCount)
          ? Math.max(1, Math.floor(reservation.guestCount))
          : 1
        const countResult = await client.query(
          `SELECT COUNT(*) AS count FROM questionnaires
           WHERE reservation_id = $1 AND (
             COALESCE(NULLIF(participant_status, ''), 'active') = 'active'
             OR (
               participant_status = 'replaced'
               AND COALESCE(replacement_token, '') <> ''
               AND COALESCE(replacement_used_by_questionnaire_id, '') = ''
             )
           )`,
          [reservation.id],
        )
        remainingGuestSlots = capacity - Number(countResult.rows[0]?.count ?? 0)
      }
      if (!prior && remainingGuestSlots <= 0) {
        throw new DataStoreError('reservation_guest_limit')
      }
    }

    if (prior) {
      return {
        status: 'replayed',
        questionnaire: prior,
        requiresStaffReview: prior.staffReviewStatus === '要対応',
        hasNextParticipant: remainingGuestSlots > 0 && isQuestionnaireUrlValid(reservation),
      }
    }

    await lockCustomerIdentity(client, input.formData)
    const match = await matchCustomerForQuestionnaire(client, input.formData)
    const { requiresStaffReview, notes } = reviewForMatch(match)
    const questionnaireBase = questionnaireForInsert(input, reservation, undefined, requiresStaffReview, notes)
    const questionnaire: QuestionnaireData = {
      ...questionnaireBase,
      id: await allocateQuestionnaireId(client),
    }

    // 本人確認待ち（review）は顧客ID空欄のまま保存し、スタッフが反映先を決めるまで台帳を変更しない。
    if (match.kind === 'new') {
      const createdCustomer = await createPublicCustomer(client, questionnaire)
      questionnaire.customerId = createdCustomer.id
    } else if (match.kind === 'auto') {
      await applyAutoLinkedQuestionnaire(client, match.customer, questionnaire)
      questionnaire.customerId = match.customer.id
    }

    // Insert the final questionnaire only after the customer has been created so its FK is valid.
    await insertEntity(client, 'questionnaires', 'questionnaire', questionnaire, QUESTIONNAIRE_FIELDS as readonly string[])
    if (replacementSourceId) {
      await client.query(
        'UPDATE questionnaires SET replacement_used_by_questionnaire_id = $1, updated_at = now() WHERE id = $2',
        [questionnaire.id, replacementSourceId],
      )
      await enqueueSheets(client, 'questionnaire', replacementSourceId, 'upsert')
    }
    await linkQuestionnaire(client, questionnaire)
    if (questionnaire.customerId) {
      await linkReservationRepresentative(client, questionnaire, questionnaire.customerId)
    }
    if ('draftResumeCode' in input && input.draftResumeCode) {
      const compact = normalizeDraftResumeCode(input.draftResumeCode)
      if (compact) {
        await client.query(
          'DELETE FROM questionnaire_drafts WHERE reservation_id = $1 AND resume_code_hash = $2',
          [reservation.id, hashDraftResumeCode(compact)],
        )
      }
    }

    return {
      status: 'saved',
      questionnaire,
      requiresStaffReview,
      hasNextParticipant: remainingGuestSlots > 1 && isQuestionnaireUrlValid(reservation),
    }
  })
}

export async function submitPublicQuestionnaire(
  input: PublicQuestionnaireSubmission,
): Promise<PublicQuestionnaireSubmissionResult> {
  return submitQuestionnaire(input)
}

export async function submitStaffQuestionnaire(
  input: StaffQuestionnaireSubmission,
): Promise<PublicQuestionnaireSubmissionResult> {
  return submitQuestionnaire(input)
}

/**
 * 複数人予約の参加者交代・一部キャンセル・有効復帰を、予約行と問診行のロック内で原子的に行う（Issue #160）。
 */
export async function updateQuestionnaireParticipantStatus(input: {
  questionnaireId: string
  participantStatus: 'active' | 'cancelled' | 'replaced'
  requirePendingSubmission?: boolean
  participantStatusNote?: string
  replacementToken?: string
  replacementTokenExpiresAt?: string
}): Promise<QuestionnaireParticipantStatusResult> {
  return withDeadlockRetry(async (client) => {
    const locked = await lockQuestionnaireReservation(client, input.questionnaireId)
    if (!locked) return { status: 'not_found' }
    const { questionnaire: existing, reservation } = locked
    if (input.requirePendingSubmission &&
        (input.participantStatus !== 'replaced' || existing.submissionState !== 'pending')) {
      return { status: 'conflict', message: '問診票の状態が変わりました。画面を更新して確認してください。' }
    }

    if (existing.replacementUsedByQuestionnaireId) {
      return { status: 'conflict', message: 'すでに交代者の問診が提出済みのため状態を変更できません' }
    }
    // 旧版は名簿に追加せず、未完了票のQRだけを使用済みにできた。再提出時は下の名簿確認で判定する。
    if (existing.qrUsed && input.participantStatus !== 'active' && !input.requirePendingSubmission) {
      return { status: 'conflict', message: '受付済みの問診票は交代・一部キャンセルに変更できません' }
    }

    const patch: Partial<QuestionnaireData> = {
      participantStatus: input.participantStatus,
      participantStatusUpdatedAt: new Date().toISOString(),
      ...(input.participantStatusNote !== undefined ? { participantStatusNote: input.participantStatusNote } : {}),
    }

    if (input.participantStatus === 'replaced') {
      const now = Date.now()
      const canReissuePending = input.requirePendingSubmission &&
        existing.participantStatus === 'replaced' &&
        !(Date.parse(existing.replacementTokenExpiresAt ?? '') > now)
      if (!isActiveParticipantQuestionnaire(existing) && !canReissuePending) {
        return { status: 'conflict', message: '有効な参加者の問診票のみ交代登録できます' }
      }
      const rosterResult = await client.query(
        'SELECT 1 FROM roster_entries WHERE questionnaire_id = $1 LIMIT 1',
        [existing.id],
      )
      if (rosterResult.rows.length > 0) {
        return { status: 'conflict', message: 'すでに名簿へ追加済みの参加者は交代登録できません' }
      }
      if (!isQuestionnaireReservationAllowed(reservation.status)) {
        return { status: 'conflict', message: '有効な予約が見つかりません' }
      }
      const replacementExpiry = questionnaireTokenExpiryForDiveDate(reservation.diveDate)
      if (input.requirePendingSubmission && !(Date.parse(replacementExpiry) > now)) {
        return { status: 'conflict', message: '予約の問診受付期間が終了しているため、再提出リンクを発行できません。' }
      }
      patch.replacementToken = input.replacementToken ?? ''
      patch.replacementTokenExpiresAt = input.replacementTokenExpiresAt ?? replacementExpiry
      patch.replacementUsedByQuestionnaireId = ''
    } else if (input.participantStatus === 'cancelled') {
      patch.replacementToken = ''
      patch.replacementTokenExpiresAt = ''
      patch.replacementUsedByQuestionnaireId = ''
    } else if (input.participantStatus === 'active') {
      if (existing.participantStatus === 'cancelled' || existing.participantStatus === 'replaced') {
        const capacity = Number.isFinite(reservation.guestCount)
          ? Math.max(1, Math.floor(reservation.guestCount))
          : 1
        const countResult = await client.query(
          `SELECT COUNT(*) AS count FROM questionnaires
           WHERE reservation_id = $1 AND id <> $2 AND (
             COALESCE(NULLIF(participant_status, ''), 'active') = 'active'
             OR (
               participant_status = 'replaced'
               AND COALESCE(replacement_token, '') <> ''
               AND COALESCE(replacement_used_by_questionnaire_id, '') = ''
             )
           )`,
          [reservation.id, existing.id],
        )
        if (Number(countResult.rows[0]?.count ?? 0) >= capacity) {
          return { status: 'conflict', message: 'この予約の参加人数分の問診がすでに揃っているため、有効な参加者に戻せません' }
        }
      }
      patch.replacementToken = ''
      patch.replacementTokenExpiresAt = ''
      patch.replacementUsedByQuestionnaireId = ''
    }

    await updateEntity(client, 'questionnaires', 'questionnaire', existing.id, patch, QUESTIONNAIRE_FIELDS as readonly string[])
    const updatedResult = await client.query('SELECT * FROM questionnaires WHERE id = $1', [existing.id])
    return { status: 'updated', questionnaire: mapQuestionnaire(updatedResult.rows[0]) }
  })
}

export async function resolveQuestionnaireForCustomer(
  questionnaireId: string,
  customerId: string,
): Promise<QuestionnaireResolutionResult> {
  return withTransaction(async (client) => {
    const locked = await lockQuestionnaireReservation(client, questionnaireId)
    if (!locked) return { status: 'not_found' }
    const { questionnaire, reservation } = locked
    if (questionnaire.customerId && questionnaire.customerId !== customerId) {
      return { status: 'customer_conflict', customerId: questionnaire.customerId }
    }
    if (questionnaire.customerId === customerId && questionnaire.staffReviewStatus !== '要対応') {
      return { status: 'resolved', questionnaire }
    }
    if (questionnaire.staffReviewStatus !== '要対応') return { status: 'not_pending' }

    const customer = await readCustomer(client, customerId, 'FOR UPDATE')
    if (!customer) return { status: 'customer_not_found' }
    const notes = `本人確認済み。顧客ID ${customerId} へ反映しました。`
    const updateResult = await client.query(
      `UPDATE questionnaires SET customer_id = $1, staff_review_status = '確認済',
         staff_review_notes = $2, updated_at = now()
       WHERE id = $3 AND staff_review_status = '要対応'
         AND (customer_id IS NULL OR customer_id = $1)
       RETURNING *`,
      [customerId, notes, questionnaireId],
    )
    if (!updateResult.rows[0]) return { status: 'not_pending' }

    // スタッフが本人確認した反映なので、プロフィールも問診の値で更新する（docs/12）。
    // 来店回数は本人確認では加算しない。受付（名簿追加）済みなら下で1回だけ加算する（docs/13）。
    const linked = await client.query('SELECT * FROM questionnaires WHERE customer_id = $1', [customerId])
    const delta = staffConfirmedCustomerUpdate(customer, questionnaire, linked.rows.map(mapQuestionnaire))
    const updatedAt = new Date().toISOString()
    await updateEntity(
      client, 'customers', 'customer', customerId, { ...customer, ...delta, updatedAt },
      CUSTOMER_FIELDS as readonly string[], { ...delta, updatedAt }, updatedAt,
    )
    await linkReservationRepresentative(client, questionnaire, customerId)
    const resolvedQuestionnaire = mapQuestionnaire(updateResult.rows[0])
    await enqueueSheets(client, 'questionnaire', questionnaireId, 'upsert')
    await recordCheckinVisitInTransaction(client, resolvedQuestionnaire, reservation)
    return { status: 'resolved', questionnaire: resolvedQuestionnaire }
  })
}

/**
 * 本人確認の結果「既存顧客とは別人」と判断した問診を、新規顧客として台帳へ登録する。
 * 顧客IDを先に問診票へ記録しないため、トランザクション内で採番・登録・確認済みへの更新をまとめて行う。
 */
export async function registerQuestionnaireAsNewCustomer(
  questionnaireId: string,
): Promise<QuestionnaireResolutionResult> {
  return withTransaction(async (client) => {
    const locked = await lockQuestionnaireReservation(client, questionnaireId)
    if (!locked) return { status: 'not_found' }
    const { questionnaire, reservation } = locked
    if (questionnaire.staffReviewStatus !== '要対応') return { status: 'not_pending' }
    if (questionnaire.customerId) return { status: 'customer_conflict', customerId: questionnaire.customerId }

    const customer = await createPublicCustomer(client, questionnaire)
    const updateResult = await client.query(
      `UPDATE questionnaires SET customer_id = $1, staff_review_status = '確認済',
         staff_review_notes = $2, updated_at = now()
       WHERE id = $3 AND staff_review_status = '要対応' AND customer_id IS NULL
       RETURNING *`,
      [customer.id, `本人確認の結果、新規顧客 ${customer.id} として登録しました。`, questionnaireId],
    )
    if (!updateResult.rows[0]) throw new Error('Questionnaire changed while registering a new customer')
    await linkReservationRepresentative(client, questionnaire, customer.id)
    await enqueueSheets(client, 'questionnaire', questionnaireId, 'upsert')
    // 新規登録では来店回数を加算しない。先に名簿へ追加（受付）済みなら、ここで1回だけ加算する（docs/13）。
    const resolvedQuestionnaire = mapQuestionnaire(updateResult.rows[0])
    await recordCheckinVisitInTransaction(client, resolvedQuestionnaire, reservation)
    return { status: 'resolved', questionnaire: resolvedQuestionnaire }
  })
}

/**
 * 誤って紐付けた問診票の顧客を別顧客（または新規顧客）へ付け替える（Issue #107）。
 * 元の顧客からは同じ予約の他問診が残っていない場合のみ来店加算を取り消し、
 * 当該問診が受付（名簿追加）済みなら新顧客へ名簿と来店回数を反映する。
 */
export async function reassignQuestionnaireCustomer(
  questionnaireId: string,
  target: QuestionnaireReassignTarget,
): Promise<QuestionnaireReassignResult> {
  return withTransaction(async (client) => {
    const locked = await lockQuestionnaireReservation(client, questionnaireId)
    if (!locked) return { status: 'not_found' }
    const { questionnaire, reservation } = locked
    const previousCustomerId = questionnaire.customerId
    if (!previousCustomerId) return { status: 'not_linked' }
    if ('customerId' in target && target.customerId === previousCustomerId) {
      return { status: 'same_customer' }
    }

    let previousCustomer: Customer | undefined
    let targetCustomer: Customer | undefined
    if ('customerId' in target) {
      const lockIds = [previousCustomerId, target.customerId].sort()
      const locked = new Map<string, Customer>()
      for (const id of lockIds) {
        const c = await readCustomer(client, id, 'FOR UPDATE')
        if (c) locked.set(id, c)
      }
      previousCustomer = locked.get(previousCustomerId)
      targetCustomer = locked.get(target.customerId)
      if (!targetCustomer) return { status: 'customer_not_found' }
    } else {
      previousCustomer = await readCustomer(client, previousCustomerId, 'FOR UPDATE')
    }

    const remainingResult = await client.query(
      'SELECT id, reservation_id, submitted_at FROM questionnaires WHERE customer_id = $1 AND id <> $2',
      [previousCustomerId, questionnaireId],
    )
    const remainingForPrevious = remainingResult.rows.map((row) => ({
      id: stringValue(row, 'id'),
      reservationId: stringValue(row, 'reservation_id'),
      submittedAt: dateTimeString(row, 'submitted_at') ?? '',
    }))
    const hasOtherInSameReservation = remainingForPrevious.some(
      (q) => q.reservationId === questionnaire.reservationId,
    )

    const now = new Date().toISOString()
    let newCustomerId: string
    if ('createCustomer' in target) {
      const created = await createPublicCustomer(client, questionnaire)
      newCustomerId = created.id
    } else {
      newCustomerId = target.customerId
      const linked = await client.query('SELECT * FROM questionnaires WHERE customer_id = $1', [newCustomerId])
      const targetDelta = staffConfirmedCustomerUpdate(
        targetCustomer!,
        questionnaire,
        linked.rows.map(mapQuestionnaire),
      )
      await updateEntity(
        client,
        'customers',
        'customer',
        newCustomerId,
        { ...targetCustomer!, ...targetDelta, updatedAt: now },
        CUSTOMER_FIELDS as readonly string[],
        { ...targetDelta, updatedAt: now },
        now,
      )
    }

    if (previousCustomer) {
      const { removedCount, delta } = revertReservationVisit(
        previousCustomer,
        questionnaire.reservationId,
        remainingForPrevious,
      )
      if (removedCount) {
        await client.query(
          'DELETE FROM customer_reservation_counts WHERE customer_id = $1 AND reservation_id = $2',
          [previousCustomerId, questionnaire.reservationId],
        )
        await updateEntity(
          client,
          'customers',
          'customer',
          previousCustomerId,
          { ...previousCustomer, ...delta, updatedAt: now },
          CUSTOMER_FIELDS as readonly string[],
          { ...delta, updatedAt: now },
          now,
        )
      }
    }

    const notes = `顧客の紐付けを ${previousCustomerId} から ${newCustomerId} へ付け替えました。元顧客（${previousCustomerId}）のプロフィール・申告内容は必要に応じて顧客詳細で手修正してください。`
    const updateResult = await client.query(
      `UPDATE questionnaires
         SET customer_id = $1, staff_review_status = '確認済',
             staff_review_notes = $2, updated_at = now()
       WHERE id = $3
       RETURNING *`,
      [newCustomerId, notes, questionnaireId],
    )
    if (!updateResult.rows[0]) throw new Error('Failed to reassign questionnaire')

    if (!reservation.customerIdManual && reservation.customerId === previousCustomerId && !hasOtherInSameReservation) {
      const nextRepId = isReservationRepresentative(reservation, questionnaire) ? newCustomerId : null
      await client.query(
        'UPDATE reservations SET customer_id = $1, updated_at = now() WHERE id = $2',
        [nextRepId, reservation.id],
      )
      await enqueueSheets(client, 'reservation', reservation.id, 'upsert')
    } else if (!reservation.customerIdManual && !reservation.customerId && isReservationRepresentative(reservation, questionnaire)) {
      await client.query(
        'UPDATE reservations SET customer_id = $1, updated_at = now() WHERE id = $2',
        [newCustomerId, reservation.id],
      )
      await enqueueSheets(client, 'reservation', reservation.id, 'upsert')
    }

    await enqueueSheets(client, 'questionnaire', questionnaireId, 'upsert')
    // すでに名簿へ追加（受付）済みの問診なら、名簿の顧客IDを新顧客へ直し来店回数を1回加算する。
    const reassigned = mapQuestionnaire(updateResult.rows[0])
    await recordCheckinVisitInTransaction(client, reassigned, reservation)
    return {
      status: 'reassigned',
      questionnaire: reassigned,
      previousCustomerId,
      newCustomerId,
    }
  })
}

/**
 * 重複した顧客を1人に統合する（Issue #106）。
 * 問診票・予約・受付名簿・処理済み予約ID（customer_reservation_counts）を残す顧客へ付け替え、
 * 来店回数・最終来店日・ガイドメモを更新し、統合元は削除せず統合済みとして無効化する。
 */
export async function mergeCustomers(
  targetCustomerId: string,
  sourceCustomerId: string,
  mergedBy: string,
): Promise<CustomerMergeResult> {
  if (targetCustomerId === sourceCustomerId) {
    return { status: 'same_customer' }
  }
  return withDeadlockRetry(async (client) => {
    const lockIds = [targetCustomerId, sourceCustomerId].sort()
    const locked = new Map<string, Customer>()
    for (const id of lockIds) {
      const customer = await readCustomer(client, id, 'FOR UPDATE')
      if (customer) locked.set(id, customer)
    }
    const target = locked.get(targetCustomerId)
    const source = locked.get(sourceCustomerId)
    if (!target || !source) return { status: 'not_found' }
    if (target.mergedIntoCustomerId || source.mergedIntoCustomerId) {
      return { status: 'already_merged' }
    }

    const movedQResult = await client.query(
      'UPDATE questionnaires SET customer_id = $1, updated_at = now() WHERE customer_id = $2 RETURNING id',
      [targetCustomerId, sourceCustomerId],
    )
    const movedRResult = await client.query(
      'UPDATE reservations SET customer_id = $1, updated_at = now() WHERE customer_id = $2 RETURNING id',
      [targetCustomerId, sourceCustomerId],
    )
    const movedRosterResult = await client.query(
      'UPDATE roster_entries SET customer_id = $1 WHERE customer_id = $2 RETURNING id',
      [targetCustomerId, sourceCustomerId],
    )

    await client.query(
      `INSERT INTO customer_reservation_counts (customer_id, reservation_id, counted_at)
       SELECT $1, reservation_id, counted_at
       FROM customer_reservation_counts
       WHERE customer_id = $2
       ON CONFLICT (customer_id, reservation_id) DO NOTHING`,
      [targetCustomerId, sourceCustomerId],
    )
    await client.query(
      'DELETE FROM customer_reservation_counts WHERE customer_id = $1',
      [sourceCustomerId],
    )

    const targetRosterResult = await client.query(
      'SELECT reservation_id, dive_date, visit_cancelled FROM roster_entries WHERE customer_id = $1',
      [targetCustomerId],
    )
    const targetRoster = targetRosterResult.rows.map((row) => ({
      reservationId: stringValue(row, 'reservation_id'),
      diveDate: stringValue(row, 'dive_date'),
      visitCancelled: booleanValue(row, 'visit_cancelled'),
    }))

    const { delta: targetDelta, mergedReservationIds } = buildMergedCustomerUpdate(
      target,
      source,
      targetRoster,
    )
    const now = new Date().toISOString()
    const updatedTarget: Customer = { ...target, ...targetDelta, updatedAt: now }
    await updateEntity(
      client,
      'customers',
      'customer',
      targetCustomerId,
      updatedTarget,
      CUSTOMER_FIELDS as readonly string[],
      { ...targetDelta, updatedAt: now },
      now,
    )
    await syncCustomerMarkers(client, targetCustomerId, mergedReservationIds)

    const sourcePatch = buildMergedSourcePatch(targetCustomerId, mergedBy, now)
    const updatedSource: Customer = { ...source, ...sourcePatch }
    await updateEntity(
      client,
      'customers',
      'customer',
      sourceCustomerId,
      updatedSource,
      CUSTOMER_FIELDS as readonly string[],
      sourcePatch,
      now,
    )

    for (const row of movedQResult.rows) {
      await enqueueSheets(client, 'questionnaire', stringValue(row, 'id'), 'upsert')
    }
    for (const row of movedRResult.rows) {
      await enqueueSheets(client, 'reservation', stringValue(row, 'id'), 'upsert')
    }
    for (const row of movedRosterResult.rows) {
      await enqueueSheets(client, 'roster', stringValue(row, 'id'), 'upsert')
    }

    return {
      status: 'merged',
      target: updatedTarget,
      source: updatedSource,
      movedQuestionnaires: movedQResult.rowCount ?? movedQResult.rows.length,
      movedReservations: movedRResult.rowCount ?? movedRResult.rows.length,
    }
  })
}

async function loadLatestSheetsProjection(
  client: PoolClient,
  entityType: EntityType,
  entityId: string,
  lock: boolean,
): Promise<Customer | Reservation | QuestionnaireData | RosterEntry | undefined> {
  if (entityType === 'customer') return readCustomer(client, entityId, lock ? 'FOR UPDATE' : '')
  if (entityType === 'roster') {
    const result = await client.query(
      `SELECT * FROM roster_entries WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [entityId],
    )
    return result.rows[0] ? mapRosterEntry(result.rows[0]) : undefined
  }
  if (entityType === 'reservation') {
    const result = await client.query(
      `SELECT * FROM reservations WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
      [entityId],
    )
    return result.rows[0] ? mapReservation(result.rows[0]) : undefined
  }

  const result = await client.query(
    `SELECT * FROM questionnaires WHERE id = $1${lock ? ' FOR UPDATE' : ''}`,
    [entityId],
  )
  return result.rows[0] ? mapQuestionnaire(result.rows[0]) : undefined
}

/** Load the canonical row when an outbox reference is dispatched. */
export async function getLatestSheetsProjection(
  entityType: EntityType,
  entityId: string,
): Promise<Customer | Reservation | QuestionnaireData | RosterEntry | undefined> {
  return withTransaction((client) => loadLatestSheetsProjection(client, entityType, entityId, false))
}

/** Re-enqueue only the current row reference after an outbox lease was lost. */
export async function requeueLatestSheetsProjection(
  entityType: EntityType,
  entityId: string,
): Promise<boolean> {
  return withTransaction(async (client) => {
    const projection = await loadLatestSheetsProjection(client, entityType, entityId, true)
    if (!projection) return false
    await enqueueSheets(client, entityType, entityId, 'upsert')
    return true
  })
}
