import config from "../config/index";
import type { MetricPoint } from "../models/ruleCondition";
import { DAILY_LOSS_EXTRA_MINUTES, dailyLossPoints } from "./dailyLoss";
import { postGraphQL } from "./graphql";

// Points are averaged into this many buckets, so long windows of frequent readings stay small
const MAX_POINTS = 2000;

interface MetricDefinition {
  label: string;
  unit: string;
  sensorField?: string;
  entranceValue?: (record: any) => number | null;
  dailyLoss?: boolean;
}

// WHY: the entrance charts treat 0 as "nothing measured", alerts must see the same data as the user
const positive = (value: number | null | undefined) => (value > 0 ? value : null);

/** Keys match the metricType values that web-app charts save in alert rules. */
export const METRICS: Record<string, MetricDefinition> = {
  WEIGHT: { label: "weight", unit: " kg", sensorField: "weightKg" },
  TEMPERATURE: { label: "temperature", unit: " °C", sensorField: "temperatureCelsius" },
  HUMIDITY: { label: "humidity", unit: "%", sensorField: "humidityPercent" },
  ENTRANCE_ACTIVITY: {
    label: "entrance net flow",
    unit: " bees",
    entranceValue: (r) => (r.beesIn == null || r.beesOut == null ? null : r.beesIn - r.beesOut),
  },
  ENTRANCE_DAILY_LOSS: { label: "daily bee loss", unit: " bees", dailyLoss: true },
  ENTRANCE_SPEED: { label: "bee speed", unit: " px/frame", entranceValue: (r) => positive(r.avgSpeed) },
  ENTRANCE_DETECTED: { label: "detected bees", unit: "", entranceValue: (r) => positive(r.detectedBees) },
  ENTRANCE_STATIONARY: { label: "stationary bees", unit: "", entranceValue: (r) => positive(r.stationaryBees) },
  ENTRANCE_INTERACTIONS: { label: "bee interactions", unit: "", entranceValue: (r) => positive(r.beeInteractions) },
};

const ENTRANCE_QUERY = `
  query alertEntranceMetrics($hiveId: ID!, $timeFrom: DateTime!, $timeTo: DateTime!) {
    result: entranceMovement(hiveId: $hiveId, timeFrom: $timeFrom, timeTo: $timeTo) {
      ... on EntranceMovementList {
        metrics { time beesIn beesOut avgSpeed stationaryBees detectedBees beeInteractions }
      }
      ... on TelemetryError { message }
    }
  }
`;

const sensorQuery = (field: string) => `
  query alertSensorMetrics($hiveId: ID!, $timeRangeMin: Int, $maxPoints: Int) {
    result: ${field}(hiveId: $hiveId, timeRangeMin: $timeRangeMin, maxPoints: $maxPoints) {
      ... on MetricFloatList { metrics { t v } }
      ... on TelemetryError { message }
    }
  }
`;

/**
 * Readings of one hive for the last `minutes`, oldest first.
 * @param userId owner of the hive, telemetry-api refuses hives of other users
 * @param longitude of the apiary, defines when a day ends for daily metrics
 */
export async function fetchMetricPoints(
  userId: number,
  hiveId: string,
  metricType: string,
  minutes: number,
  now = new Date(),
  longitude = 0
): Promise<MetricPoint[]> {
  const metric = METRICS[metricType];
  if (!metric) throw new Error(`Unsupported metric type: ${metricType}`);

  const url = `${config.telemetryApiUrl}/graphql`;
  const headers = { "internal-userid": String(userId) };
  const from = now.getTime() - (minutes + (metric.dailyLoss ? DAILY_LOSS_EXTRA_MINUTES : 0)) * 60000;
  const data = metric.sensorField
    ? await postGraphQL(
        url,
        sensorQuery(metric.sensorField),
        { hiveId, timeRangeMin: minutes, maxPoints: MAX_POINTS },
        headers
      )
    : await postGraphQL(
        url,
        ENTRANCE_QUERY,
        { hiveId, timeFrom: new Date(from).toISOString(), timeTo: now.toISOString() },
        headers
      );

  const result = data?.result;
  if (result?.message) throw new Error(`telemetry-api: ${result.message}`);

  if (metric.dailyLoss) {
    const periodStart = now.getTime() - minutes * 60000;
    return dailyLossPoints(result?.metrics || [], longitude, from).filter((point) => point.time >= periodStart);
  }

  return (result?.metrics || [])
    .map((record) =>
      metric.sensorField
        ? { time: Date.parse(record.t), value: record.v }
        : { time: Date.parse(record.time), value: metric.entranceValue(record) }
    )
    .filter((point) => point.value != null && Number.isFinite(point.time))
    .sort((a, b) => a.time - b.time);
}
