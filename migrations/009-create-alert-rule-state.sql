CREATE TABLE IF NOT EXISTS alert_rule_state (
  rule_id INTEGER NOT NULL,
  hive_id VARCHAR(50) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (rule_id, hive_id),
  CONSTRAINT fk_alert_rule_state_rules FOREIGN KEY (rule_id) REFERENCES alert_rules(id) ON DELETE CASCADE
);
