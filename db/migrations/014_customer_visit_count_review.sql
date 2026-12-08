-- Issue #147: visit count review list.
-- Stores the staff decision "this visit count is correct as is" together with the
-- counts it was made for (JSON: visitCount, rosterVisitCount, reviewedAt, reviewedBy),
-- so the customer disappears from the review list until either count changes.

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS visit_count_review text NOT NULL DEFAULT '';
