-- Preserve excluded legacy IDs so the questionnaire allocator does not reuse them.
-- The questionnaire's source data remains in the archived legacy store.
CREATE TABLE IF NOT EXISTS legacy_questionnaire_exclusions (
  id text PRIMARY KEY,
  reservation_id text NOT NULL REFERENCES reservations(id) ON DELETE RESTRICT
);
