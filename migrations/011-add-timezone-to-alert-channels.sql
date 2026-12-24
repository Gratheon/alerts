-- IANA name, e.g. Europe/Tallinn. NULL means the time window uses the server time zone
ALTER TABLE alert_channel_config
  ADD COLUMN IF NOT EXISTS timezone VARCHAR(64);
