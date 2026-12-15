import { describe, expect, it } from 'vitest'
import {
  buildRows,
  enqueueImportedSheetsProjections,
  excludePendingQuestionnaires,
  inspectPendingQuestionnaires,
  validateRelations,
} from './migrate-legacy-to-postgres.mjs'

const source = () => ({
  customers: [{ id: 'C-1', visitCount: 0 }],
  reservations: [{
    id: 'R-1', diveDate: '2026-10-28', guestCount: 1, customerId: 'C-1',
    questionnaireId: 'Q-1', publicRequestKey: 'key-1', cancellationPhase: 'after',
    cancelledAt: '2026-10-28T10:00:00.000Z', cancellationReason: '悪天候',
    cancellationRequestStatus: 'approved', cancellationRequestedAt: '2026-10-27T10:00:00.000Z',
    cancellationRequestNote: '体調不良', cancellationRequestResolvedAt: '2026-10-28T10:00:00.000Z',
  }],
  questionnaires: [{
    id: 'Q-1', reservationId: 'R-1', submittedAt: '2026-10-28T09:00:00.000Z',
    guardianConsentStatus: '事前同意書受領済',
  }],
  roster: [{
    id: 'N-1', diveDate: '2026-10-28', reservationId: 'R-1', questionnaireId: 'Q-1',
    customerId: 'C-1', age: 30, checkedInAt: '2026-10-28T09:30:00.000Z', checkInMethod: 'QR読取',
    visitCancelled: true, visitCancelledAt: '2026-10-28T10:00:00.000Z', visitCancelReason: '台風中止',
  }],
  reservationEmails: [{
    id: 'E-1', reservationId: 'R-1', requestKey: 'key-1', recipientEmail: 'guest@example.com',
    diveDate: '2026-10-28', guestCount: 1, status: 'sent', attemptCount: 1,
    availableAt: '2026-10-28T08:00:00.000Z', createdAt: '2026-10-28T08:00:00.000Z',
    sentAt: '2026-10-28T08:01:00.000Z',
  }],
})

const sourceWithOrphan = () => {
  const input = source()
  Object.assign(input.questionnaires[0], {
    participantStatus: 'replaced',
    replacementToken: 'synthetic-replacement-token',
  })
  input.questionnaires.push({
    id: 'M-0002', reservationId: 'R-1', submittedAt: '2026-10-28T11:00:00.000Z',
    submissionState: 'pending', lastName: 'Synthetic person', qrToken: 'synthetic-receipt-token',
  })
  return input
}

describe('legacy PostgreSQL import', () => {
  it('preserves cancellation details, roster and receipt delivery state', () => {
    const issues = []
    const warnings = []
    const rows = buildRows(source(), 'json', issues)
    validateRelations(rows, issues, warnings)

    expect(issues).toEqual([])
    expect(rows.reservations[0]).toMatchObject({
      public_request_key: 'key-1', cancellation_phase: 'after',
      cancelled_at: '2026-10-28T10:00:00.000Z', cancellation_reason: '悪天候',
      cancellation_request_status: 'approved', cancellation_requested_at: '2026-10-27T10:00:00.000Z',
      cancellation_request_note: '体調不良', cancellation_request_resolved_at: '2026-10-28T10:00:00.000Z',
    })
    expect(rows.questionnaires[0]).toMatchObject({
      guardian_consent_status: '事前同意書受領済',
    })
    expect(rows.roster[0]).toMatchObject({
      reservation_id: 'R-1', questionnaire_id: 'Q-1', checked_in_at: '2026-10-28T09:30:00.000Z',
      visit_cancelled: true, visit_cancelled_at: '2026-10-28T10:00:00.000Z', visit_cancel_reason: '台風中止',
    })
    expect(rows.reservationEmails[0]).toMatchObject({
      request_key: 'key-1', status: 'sent', attempt_count: 1,
      sent_at: '2026-10-28T08:01:00.000Z',
    })
  })

  it.each(['json', 'sheets'])('preserves participant replacement state from %s', (sourceKind) => {
    const input = source()
    Object.assign(input.questionnaires[0], {
      participantStatus: 'replaced',
      participantStatusUpdatedAt: '2026-10-28T10:00:00.000Z',
      participantStatusNote: '参加者変更',
      checkinHoldReason: '確認待ち',
      checkinHeldAt: '2026-10-28T10:00:00.000Z',
      replacementToken: 'synthetic-token',
      replacementTokenExpiresAt: '2026-10-29T15:00:00.000Z',
      replacementUsedByQuestionnaireId: 'Q-2',
    })
    input.questionnaires.push({ id: 'Q-2', reservationId: 'R-1', submittedAt: '2026-10-28T11:00:00.000Z' })
    const issues = []
    const sourceRows = sourceKind === 'sheets'
      ? Object.fromEntries(Object.entries(input).map(([type, rows]) => [
        type,
        rows.map((row) => ({ record: Object.fromEntries(Object.entries(row).map(([key, value]) => [key, String(value)])) })),
      ]))
      : input
    const rows = buildRows(sourceRows, sourceKind, issues)
    validateRelations(rows, issues, [])

    expect(issues).toEqual([])
    expect(rows.questionnaires[0]).toMatchObject({
      participant_status: 'replaced',
      participant_status_updated_at: '2026-10-28T10:00:00.000Z',
      participant_status_note: '参加者変更',
      checkin_hold_reason: '確認待ち',
      checkin_held_at: '2026-10-28T10:00:00.000Z',
      replacement_token: 'synthetic-token',
      replacement_token_expires_at: '2026-10-29T15:00:00.000Z',
      replacement_used_by_questionnaire_id: 'Q-2',
    })
    expect(rows.questionnaires[1].participant_status).toBe('active')
  })

  it('rejects inconsistent receipt and roster references before writing', () => {
    const input = source()
    input.roster[0].questionnaireId = 'Q-missing'
    input.questionnaires[0].replacementUsedByQuestionnaireId = 'Q-missing'
    input.reservationEmails[0].requestKey = 'different-key'
    const issues = []
    const rows = buildRows(input, 'json', issues)
    validateRelations(rows, issues, [])

    expect(issues.map((issue) => issue.reason)).toContain('missing_questionnaire_reference')
    expect(issues.map((issue) => issue.reason)).toContain('request_key_mismatch')
    expect(issues.map((issue) => issue.reason)).toContain('invalid_replacement_questionnaire_reference')
  })

  it('accepts legacy manual recovery as a roster check-in method', () => {
    const input = source()
    input.roster[0].checkInMethod = '手動復旧'
    const issues = []
    const rows = buildRows(input, 'json', issues)
    expect(issues).toEqual([])
    expect(rows.roster[0].check_in_method).toBe('手動復旧')
  })

  it('blocks importing an incomplete replacement to PostgreSQL until the original store finishes it', () => {
    const input = source()
    Object.assign(input.questionnaires[0], {
      participantStatus: 'replaced', replacementUsedByQuestionnaireId: 'Q-2',
    })
    input.questionnaires.push({
      id: 'Q-2', reservationId: 'R-1', submittedAt: '2026-10-28T11:00:00.000Z', submissionState: 'pending',
    })
    const issues = []
    const rows = buildRows(input, 'json', issues)
    validateRelations(rows, issues, [])
    expect(issues).toEqual([{
      entity: 'questionnaires', id: 'Q-2', reason: 'pending_submission_requires_completion_before_import',
    }])
  })

  it('lists only identifiers and dependency flags for a stranded pending questionnaire', () => {
    const issues = []
    const rows = buildRows(sourceWithOrphan(), 'json', issues)
    expect(issues).toEqual([])
    expect(inspectPendingQuestionnaires(rows)).toEqual([{
      id: 'M-0002', reservationId: 'R-1', openReplacementSourceIds: ['Q-1'], blockers: [],
    }])
  })

  it('requires explicit exclusion and preserves the original data and open replacement slot', () => {
    const input = sourceWithOrphan()
    const issues = []
    const rows = buildRows(input, 'json', issues)
    const selected = new Set(['M-0002'])
    expect(excludePendingQuestionnaires(rows, selected, issues)).toEqual([
      { id: 'M-0002', reservation_id: 'R-1' },
    ])
    validateRelations(rows, issues, [])
    expect(issues).toEqual([])
    expect(rows.questionnaires).toHaveLength(1)
    expect(rows.questionnaires[0]).toMatchObject({
      id: 'Q-1', participant_status: 'replaced', replacement_used_by_questionnaire_id: '',
    })
    expect(input.questionnaires[1]).toMatchObject({
      id: 'M-0002', lastName: 'Synthetic person', submissionState: 'pending',
    })
  })

  it.each([
    ['not pending', (input) => { input.questionnaires[1].submissionState = 'complete' }, 'exclusion_target_is_not_pending'],
    ['reservation link', (input) => { input.reservations[0].questionnaireIds = 'Q-1|M-0002' }, 'referenced_by_reservation'],
    ['replacement link', (input) => { input.questionnaires[0].replacementUsedByQuestionnaireId = 'M-0002' }, 'referenced_by_replacement'],
    ['roster link', (input) => { input.roster[0].questionnaireId = 'M-0002' }, 'pending_questionnaire_has_checkin_state'],
    ['visit link', (input) => { input.customers[0].countedQuestionnaireIds = ['M-0002'] }, 'referenced_by_visit_count'],
    ['check-in hold', (input) => { input.questionnaires[1].checkinHoldReason = 'Review pending' }, 'pending_questionnaire_has_checkin_state'],
    ['duplicate ID', (input) => { input.questionnaires.push({ ...input.questionnaires[1] }) }, 'invalid_pending_questionnaire_id'],
  ])('rejects exclusion with a %s', (_case, edit, reason) => {
    const input = sourceWithOrphan()
    edit(input)
    const issues = []
    const rows = buildRows(input, 'json', issues)
    expect(excludePendingQuestionnaires(rows, new Set(['M-0002']), issues)).toEqual([])
    expect(issues).toContainEqual({ entity: 'questionnaires', id: 'M-0002', reason })
    expect(rows.questionnaires).toContainEqual(expect.objectContaining({ id: 'M-0002' }))
  })

  it.each(['json', 'sheets'])('blocks exclusion for live or undated legacy check-in handoffs from %s', (sourceKind) => {
    const input = sourceWithOrphan()
    input.checkinHandoffs = [{ id: 'N-2', questionnaireId: 'M-0002', expiresAt: new Date(Date.now() + 60_000).toISOString() }]
    const normalized = (legacy) => sourceKind === 'sheets'
      ? Object.fromEntries(Object.entries(legacy).map(([type, rows]) => [
        type, rows.map((record) => ({ record })),
      ]))
      : legacy
    for (const expiresAt of [input.checkinHandoffs[0].expiresAt, '', 'invalid', '0', '2020-02-30T00:00:00Z']) {
      input.checkinHandoffs[0].expiresAt = expiresAt
      const issues = []
      const rows = buildRows(normalized(input), sourceKind, issues)
      expect(inspectPendingQuestionnaires(rows)[0].blockers).toContain('referenced_by_checkin_handoff')
      expect(excludePendingQuestionnaires(rows, new Set(['M-0002']), issues)).toEqual([])
      expect(issues).toContainEqual({
        entity: 'questionnaires', id: 'M-0002', reason: 'referenced_by_checkin_handoff',
      })
    }

    input.checkinHandoffs[0].expiresAt = new Date(Date.now() - 60_000).toISOString()
    const issues = []
    const rows = buildRows(normalized(input), sourceKind, issues)
    expect(excludePendingQuestionnaires(rows, new Set(['M-0002']), issues)).toEqual([
      { id: 'M-0002', reservation_id: 'R-1' },
    ])
    expect(issues).toEqual([])
  })

  it('rejects excluding multiple pending questionnaires if their last visit evidence would disappear', () => {
    const input = sourceWithOrphan()
    input.customers.push({ id: 'C-2', visitCount: 1 })
    input.questionnaires[1].customerId = 'C-2'
    input.questionnaires.push({ ...input.questionnaires[1], id: 'M-0003', qrToken: '' })
    const issues = []
    const rows = buildRows(input, 'json', issues)
    expect(inspectPendingQuestionnaires(rows).every(({ blockers }) => !blockers.length)).toBe(true)
    expect(excludePendingQuestionnaires(rows, new Set(['M-0002', 'M-0003']), issues)).toEqual([])
    expect(issues).toEqual(['M-0002', 'M-0003'].map((id) => ({
      entity: 'questionnaires', id, reason: 'pending_questionnaire_is_only_evidence_for_visit_count',
    })))
    expect(rows.questionnaires).toHaveLength(3)
  })

  it('queues the imported JSON projections for Sheets in the same transaction', async () => {
    const calls = []
    const client = { query: async (sql, values) => calls.push({ sql, values }) }
    const rows = buildRows(source(), 'json', [])
    await enqueueImportedSheetsProjections(client, rows)

    expect(calls).toHaveLength(1)
    expect(calls[0].sql).toContain('INSERT INTO sheets_outbox')
    expect(calls[0].values).toEqual([
      'customer', 'C-1', 'upsert',
      'reservation', 'R-1', 'upsert',
      'questionnaire', 'Q-1', 'upsert',
      'roster', 'N-1', 'upsert',
    ])
  })
})
