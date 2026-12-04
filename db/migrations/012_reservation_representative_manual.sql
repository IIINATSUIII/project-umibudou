-- Issue #108: manual reservation representative customer assignment.
-- Tracks whether a staff member explicitly set or cleared Reservation.customerId
-- so automatic representative detection does not overwrite manual choices.

ALTER TABLE reservations
  ADD COLUMN IF NOT EXISTS customer_id_manual boolean NOT NULL DEFAULT false;
