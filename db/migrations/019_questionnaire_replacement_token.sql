-- Issue #160: dedicated one-time replacement slot token for group reservations.
-- Reserves the freed slot exclusively for the replacement participant so the shared
-- reservation URL cannot consume it, and prevents reuse after submission.

ALTER TABLE questionnaires
  ADD COLUMN IF NOT EXISTS replacement_token text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS replacement_token_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS replacement_used_by_questionnaire_id text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_questionnaires_replacement_token
  ON questionnaires (replacement_token)
  WHERE replacement_token <> '';
