-- 復旧受付を通常の手動照合と区別して永続化する（Issue #125）。
ALTER TABLE roster_entries
  DROP CONSTRAINT roster_entries_check_in_method_check,
  ADD CONSTRAINT roster_entries_check_in_method_check
    CHECK (check_in_method IN ('QR読取', '手動照合', '手動復旧'));
