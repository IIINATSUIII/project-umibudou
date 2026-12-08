-- Issue #122: group reservation participant swap / partial cancellation.
-- Keeps submitted questionnaire and consent records intact while allowing staff
-- to release a reservation's questionnaire slot when a participant cancels or is replaced.

ALTER TABLE questionnaires
  ADD COLUMN IF NOT EXISTS participant_status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS participant_status_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS participant_status_note text NOT NULL DEFAULT '';
