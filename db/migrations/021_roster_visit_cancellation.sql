-- Issue #177: allow marking a checked-in roster entry as cancelled (e.g. weather cancellation)
-- so it is excluded from visit_count and last_visit without physically deleting the roster record.

ALTER TABLE roster_entries
  ADD COLUMN IF NOT EXISTS visit_cancelled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS visit_cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS visit_cancel_reason text NOT NULL DEFAULT '';
