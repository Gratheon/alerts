import config from "../config/index";
import { postGraphQL } from "./graphql";

export interface Anomaly {
  id: string;
  hiveId: string;
  metricType: string;
  kind: string;
  startedAt: string;
  changeValue: number;
  feedback: string | null;
}

const ANOMALIES_QUERY = `
  query alertAnomalies($hiveIds: [ID!]!, $timeFrom: DateTime!, $timeTo: DateTime!) {
    result: anomalies(hiveIds: $hiveIds, timeFrom: $timeFrom, timeTo: $timeTo) {
      ... on AnomalyList {
        anomalies { id hiveId metricType kind startedAt changeValue feedback }
      }
      ... on TelemetryError { message }
    }
  }
`;

/** telemetry-api returns only anomalies of hives that belong to the user. */
export async function fetchAnomalies(userId: number, hiveIds: string[], from: Date, to: Date): Promise<Anomaly[]> {
  const data = await postGraphQL(
    `${config.telemetryApiUrl}/graphql`,
    ANOMALIES_QUERY,
    { hiveIds, timeFrom: from.toISOString(), timeTo: to.toISOString() },
    { "internal-userid": String(userId) }
  );
  if (data?.result?.message) throw new Error(`telemetry-api: ${data.result.message}`);
  return data?.result?.anomalies || [];
}
