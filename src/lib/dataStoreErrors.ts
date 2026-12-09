export type DataStoreErrorCode =
  | 'reservation_not_found'
  | 'reservation_not_confirmed'
  | 'checkin_questionnaire_changed'
  | 'questionnaire_expired'
  | 'questionnaire_replay_unavailable'
  | 'questionnaire_replay_incomplete'
  | 'replacement_token_used'
  | 'submission_conflict'
  | 'reservation_guest_limit'

/** Raised when a PostgreSQL row changed after the caller read its expected version. */
export class DataStoreConflictError extends Error {
  constructor() {
    super('The record was updated by another request')
    this.name = 'DataStoreConflictError'
  }
}

export class DataStoreError extends Error {
  constructor(public readonly code: DataStoreErrorCode) {
    super(code)
    this.name = 'DataStoreError'
  }
}
