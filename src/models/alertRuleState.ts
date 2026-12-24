import { sql, storage } from "../storage";

// Protects from a message every minute when a value hovers around the threshold
const MIN_COOLDOWN_MINUTES = 60;

/** Remembers which rules already fired per hive, so that one incident creates one alert. */
export const alertRuleStateModel = {
  /** Atomically marks the rule as fired. Returns false if it is already active or in cooldown. */
  async claim(rule_id: number, hive_id: string, duration_minutes: number): Promise<boolean> {
    const cooldown = Math.max(duration_minutes, MIN_COOLDOWN_MINUTES);
    const rows = await storage().query(sql`
      INSERT INTO alert_rule_state (rule_id, hive_id, active, last_triggered_at)
      VALUES (${rule_id}, ${hive_id}, TRUE, NOW())
      ON CONFLICT (rule_id, hive_id) DO UPDATE SET active=TRUE, last_triggered_at=NOW()
      WHERE alert_rule_state.active=FALSE
        AND alert_rule_state.last_triggered_at <= NOW() - make_interval(mins => ${cooldown}::int)
      RETURNING rule_id
    `);
    return rows.length > 0;
  },

  /** The condition is over, the next incident may fire again. */
  async resolve(rule_id: number, hive_id: string) {
    await storage().query(sql`
      UPDATE alert_rule_state SET active=FALSE
      WHERE rule_id=${rule_id} AND hive_id=${hive_id} AND active=TRUE
    `);
  },

  /** Forgets a claim whose alert could not be saved, so the next cycle tries again. */
  async release(rule_id: number, hive_id: string) {
    await storage().query(sql`DELETE FROM alert_rule_state WHERE rule_id=${rule_id} AND hive_id=${hive_id}`);
  },
};
