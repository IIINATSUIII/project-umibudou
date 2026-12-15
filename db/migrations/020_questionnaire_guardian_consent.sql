-- Issue #175: track guardian consent confirmation for minor participants (< 18 at dive date).

ALTER TABLE questionnaires
  ADD COLUMN IF NOT EXISTS guardian_consent_status text NOT NULL DEFAULT '';
