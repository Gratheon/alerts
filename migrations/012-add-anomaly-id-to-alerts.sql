-- Anomaly from telemetry-api that caused the alert. One anomaly creates one alert, even if several rules match
ALTER TABLE alerts
  ADD COLUMN IF NOT EXISTS anomaly_id BIGINT;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_alerts_user_anomaly ON alerts(user_id, anomaly_id);
