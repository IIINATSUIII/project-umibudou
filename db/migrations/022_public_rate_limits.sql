-- 公開API（予約・問診・キャンセル申請・受付QR）の回数制限。
-- インスタンスごとのメモリでは数が分かれてしまうため、DBで数える。
CREATE TABLE IF NOT EXISTS public_rate_limits (
  key text NOT NULL,
  window_start timestamptz NOT NULL,
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);

CREATE INDEX IF NOT EXISTS idx_public_rate_limits_window_start
  ON public_rate_limits (window_start);
