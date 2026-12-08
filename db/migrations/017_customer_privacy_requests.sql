-- Issue #124: privacy / health-data correction and deletion request tracking.
-- Stores staff-recorded request entries (JSON array) on customers so verification,
-- scope across primary store / synced Sheets / backups, and outcomes stay auditable.

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS privacy_request_logs text NOT NULL DEFAULT '';
