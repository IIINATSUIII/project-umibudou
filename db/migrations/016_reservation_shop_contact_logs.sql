-- Issue #123: shop-initiated cancellation / reschedule contact log.
-- Stores contact attempts as a JSON array on reservations so cancellation/change
-- decisions and customer contact results are tracked separately.

ALTER TABLE reservations
  ADD COLUMN IF NOT EXISTS shop_contact_logs text NOT NULL DEFAULT '';
