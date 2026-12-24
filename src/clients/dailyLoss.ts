import type { MetricPoint } from "../models/ruleCondition";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A finished day and the day before it must be loaded to know the loss at the start of the period */
export const DAILY_LOSS_EXTRA_MINUTES = 2 * 24 * 60;

interface EntranceRecord {
  time: string;
  beesIn?: number | null;
  beesOut?: number | null;
}

/**
 * Daily bee loss: bees that left the hive during a day and did not return, summed over all entrances.
 * Every reading gets the loss of the last finished day before it, or no value if that day was not measured.
 *
 * WHY: the current day is never used, as foragers are still outside and would look like a loss.
 * WHY: the user's time zone is unknown here, so days are split at solar midnight of the apiary.
 *
 * @param from start of the loaded period, days that began earlier are incomplete and ignored
 */
export function dailyLossPoints(records: EntranceRecord[], longitude: number, from: number): MetricPoint[] {
  const offset = (longitude / 360) * DAY_MS;
  const dayOf = (time: number) => Math.floor((time + offset) / DAY_MS);

  const readings = records
    .filter((r) => r.beesIn != null && r.beesOut != null)
    .map((r) => ({ time: Date.parse(r.time), lost: r.beesOut - r.beesIn }))
    .filter((r) => Number.isFinite(r.time))
    .sort((a, b) => a.time - b.time);

  const lossByDay = new Map<number, number>();
  for (const { time, lost } of readings) {
    const day = dayOf(time);
    if (day * DAY_MS - offset < from) continue;
    lossByDay.set(day, (lossByDay.get(day) || 0) + lost);
  }

  return readings
    .filter(({ time }) => lossByDay.has(dayOf(time) - 1))
    .map(({ time }) => ({ time, value: Math.max(0, lossByDay.get(dayOf(time) - 1)) }));
}
