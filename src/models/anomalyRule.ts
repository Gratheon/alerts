import { fetchAnomalies, type Anomaly } from "../clients/anomalies";
import { fetchHiveLogs, type HiveLog } from "../clients/hiveLogs";
import type { UserHive } from "../clients/hives";

/** Rules of this type have no threshold, telemetry-api decides what is unusual for each hive. */
export const ANOMALY_METRIC = "ANOMALY";
export const ANOMALY_CONDITION = "DETECTED";

const HOUR_MS = 3600000;
// Same as for other alerts: older ones are not worth a message
const MAX_ANOMALY_AGE_MS = 24 * HOUR_MS;
const LOG_DISTANCE_MS = 12 * HOUR_MS;

// Gains and temporary changes are only shown on the chart
const NOTIFIED_KINDS: Record<string, string> = {
  SUDDEN_LOSS: "within about 2 hours. Possible reasons: swarm, theft or honey extraction.",
  GRADUAL_LOSS: "over several hours. Possible reasons: robbing or feed consumption.",
};

// Beekeeper actions that change the weight of a hive. Keep in sync with web-app src/shared/charts/anomalies.ts
const WEIGHT_CHANGING_ACTIONS = new Set([
  "STRUCTURE_ADD",
  "STRUCTURE_REMOVE",
  "STRUCTURE_MOVE",
  "STRUCTURE_CHANGE",
  "INSPECTION",
  "LOCATION_MOVE",
  "COLLAPSE",
  "LINEAGE",
]);

export function isExplainedByLog(anomaly: Anomaly, logs: HiveLog[]): boolean {
  return logs.some(
    (log) =>
      WEIGHT_CHANGING_ACTIONS.has(log.action) &&
      Math.abs(Date.parse(log.createdAt) - Date.parse(anomaly.startedAt)) <= LOG_DISTANCE_MS
  );
}

export function buildAnomalyText(hive: UserHive, anomaly: Anomaly): string {
  const kg = Math.abs(Math.round(anomaly.changeValue * 10) / 10);
  return `${hive.label}: unusual weight loss of ${kg} kg ${NOTIFIED_KINDS[anomaly.kind]} If it was your work, mark it on the weight chart.`;
}

/** Recent anomalies worth a message: losses that neither the hive log nor the user has explained. */
export async function findUnexplainedAnomalies(userId: number, hives: UserHive[], now = new Date()): Promise<Anomaly[]> {
  if (hives.length === 0) return [];
  const from = new Date(now.getTime() - MAX_ANOMALY_AGE_MS);
  const anomalies = await fetchAnomalies(userId, hives.map((hive) => hive.id), from, now);

  const result: Anomaly[] = [];
  for (const anomaly of anomalies) {
    if (!NOTIFIED_KINDS[anomaly.kind] || anomaly.feedback) continue;
    if (isExplainedByLog(anomaly, await fetchHiveLogs(userId, anomaly.hiveId))) continue;
    result.push(anomaly);
  }
  return result;
}
