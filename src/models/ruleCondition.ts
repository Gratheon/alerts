export const CONDITION_TYPES = ["ABOVE", "BELOW", "CHANGE_UP", "CHANGE_DOWN"];

// telemetry-api does not return sensor metrics older than 7 days
export const MAX_DURATION_MINUTES = 7 * 24 * 60;
// Older readings say nothing about the current state of the hive
const MAX_READING_AGE_MINUTES = 180;
// Rarely reporting sensors need readings from before the window to prove that a condition persisted
const EXTRA_LOOKBACK_MINUTES = 24 * 60;
const MINUTE_MS = 60000;

export interface MetricPoint {
  time: number;
  value: number;
}

export interface RuleCondition {
  conditionType: string;
  threshold: number;
  durationMinutes: number;
}

export interface ConditionResult {
  /** no_data means that nothing can be concluded, so the previous rule state must be kept */
  status: "met" | "not_met" | "no_data";
  value?: number;
  change?: number;
}

export function lookbackMinutes(durationMinutes: number): number {
  return Math.min(durationMinutes + EXTRA_LOOKBACK_MINUTES, MAX_DURATION_MINUTES);
}

/**
 * ABOVE / BELOW: every reading violates the threshold for at least the rule duration.
 * CHANGE_UP / CHANGE_DOWN: the latest reading differs from the lowest / highest
 * reading within the rule duration by at least the threshold.
 *
 * @param points readings sorted from oldest to newest
 */
export function evaluateCondition(rule: RuleCondition, points: MetricPoint[], now: number): ConditionResult {
  const latest = points[points.length - 1];
  if (!latest || now - latest.time > MAX_READING_AGE_MINUTES * MINUTE_MS) {
    return { status: "no_data" };
  }

  const { conditionType, threshold } = rule;

  if (conditionType === "ABOVE" || conditionType === "BELOW") {
    const violates = (value: number) => (conditionType === "ABOVE" ? value > threshold : value < threshold);

    let streakStart: number | null = null;
    for (let i = points.length - 1; i >= 0 && violates(points[i].value); i--) {
      streakStart = points[i].time;
    }

    // The longest rules cannot be proven in full, as readings never cover the whole 7 days
    const requiredMinutes = Math.min(rule.durationMinutes, MAX_DURATION_MINUTES - MAX_READING_AGE_MINUTES);
    const persisted = streakStart !== null && latest.time - streakStart >= requiredMinutes * MINUTE_MS;
    return { status: persisted ? "met" : "not_met", value: latest.value };
  }

  if (conditionType === "CHANGE_UP" || conditionType === "CHANGE_DOWN") {
    const windowStart = latest.time - rule.durationMinutes * MINUTE_MS;
    let change = 0;
    for (const point of points) {
      if (point.time < windowStart) continue;
      const delta = conditionType === "CHANGE_UP" ? latest.value - point.value : point.value - latest.value;
      change = Math.max(change, delta);
    }
    const met = change > 0 && change >= Math.abs(threshold);
    return { status: met ? "met" : "not_met", value: latest.value, change };
  }

  throw new Error(`Unsupported condition type: ${conditionType}`);
}
