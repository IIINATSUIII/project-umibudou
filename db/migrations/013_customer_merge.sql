-- Issue #106: duplicate customer merge.
-- Keeps merged source customers as disabled records pointing to their target
-- customer so they are excluded from lists and identity matching while preserving
-- audit history (merged_at, merged_by).

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS merged_into_customer_id text REFERENCES customers(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS merged_at timestamptz,
  ADD COLUMN IF NOT EXISTS merged_by text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS customers_merged_into_idx
  ON customers (merged_into_customer_id)
  WHERE merged_into_customer_id IS NOT NULL;
