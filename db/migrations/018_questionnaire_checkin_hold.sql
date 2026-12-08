-- Issue #125: fallback check-in hold state for missing consent/verification.
-- Allows staff to mark a questionnaire as held so it cannot be checked in until resolved.

ALTER TABLE questionnaires
  ADD COLUMN IF NOT EXISTS checkin_hold_reason text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS checkin_held_at timestamptz;
