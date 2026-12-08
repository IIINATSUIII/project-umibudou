-- Temporary server-side drafts for public questionnaire entry (Issue #163).
-- Kept separate from submitted questionnaires so drafts never affect submission counts,
-- reception QR issuance, or visit counts. Only the SHA-256 hash of the resume code is stored.
CREATE TABLE IF NOT EXISTS questionnaire_drafts (
  id uuid PRIMARY KEY,
  reservation_id text NOT NULL,
  resume_code_hash text NOT NULL UNIQUE,
  step text NOT NULL,
  form_data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS questionnaire_drafts_reservation_idx
  ON questionnaire_drafts(reservation_id);

CREATE INDEX IF NOT EXISTS questionnaire_drafts_expiry_idx
  ON questionnaire_drafts(expires_at);
