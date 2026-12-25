jest.mock("./graphql", () => ({ postGraphQL: jest.fn() }));

import { dailyLossPoints } from "./dailyLoss";
import { postGraphQL } from "./graphql";
import { fetchMetricPoints } from "./telemetry";

const FROM = Date.parse("2026-06-01T00:00:00Z");
const reading = (time: string, beesOut: number | null, beesIn: number | null) => ({ time, beesOut, beesIn });
const values = (records, longitude = 0, from = FROM) => dailyLossPoints(records, longitude, from).map((p) => p.value);

describe("dailyLossPoints", () => {
  it("assigns the loss of the finished day to readings of the next day", () => {
    const points = dailyLossPoints(
      [
        reading("2026-06-01T09:00:00Z", 300, 50),
        reading("2026-06-01T20:00:00Z", 10, 200),
        // Foragers of the current day are still outside, this is not a loss
        reading("2026-06-02T11:00:00Z", 5000, 100),
      ],
      0,
      FROM
    );
    expect(points).toEqual([{ time: Date.parse("2026-06-02T11:00:00Z"), value: 60 }]);
  });

  it("is never negative", () => {
    expect(values([reading("2026-06-01T09:00:00Z", 10, 50), reading("2026-06-02T09:00:00Z", 0, 0)])).toEqual([0]);
  });

  it("ignores one-directional readings, incomplete days and days without readings", () => {
    const next = reading("2026-06-02T09:00:00Z", 0, 0);
    expect(values([reading("2026-06-01T09:00:00Z", 10, null), next])).toEqual([]);
    expect(values([reading("2026-06-01T09:00:00Z", 10, 0), next], 0, FROM + 1)).toEqual([]);
    expect(values([reading("2026-06-01T09:00:00Z", 10, 0), reading("2026-06-03T09:00:00Z", 0, 0)])).toEqual([]);
  });

  it("splits days at solar midnight of the apiary", () => {
    // In California 02:00 UTC is still the evening of the previous day, when bees return
    const records = [
      reading("2026-06-02T18:00:00Z", 500, 0),
      reading("2026-06-03T02:00:00Z", 0, 480),
      reading("2026-06-03T18:00:00Z", 0, 0),
    ];
    expect(values(records, -120)).toEqual([20]);
  });
});

describe("fetchMetricPoints for ENTRANCE_DAILY_LOSS", () => {
  it("loads enough history to know the loss for the whole period", async () => {
    (postGraphQL as jest.Mock).mockResolvedValue({
      result: { metrics: [reading("2026-06-08T09:00:00Z", 700, 100), reading("2026-06-09T09:00:00Z", 1, 0)] },
    });

    const now = new Date("2026-06-09T10:00:00Z");
    expect(await fetchMetricPoints(3, "10", "ENTRANCE_DAILY_LOSS", 60, now, 25)).toEqual([
      { time: Date.parse("2026-06-09T09:00:00Z"), value: 600 },
    ]);
    expect((postGraphQL as jest.Mock).mock.calls[0][2]).toEqual({
      hiveId: "10",
      timeFrom: "2026-06-07T09:00:00.000Z",
      timeTo: "2026-06-09T10:00:00.000Z",
    });
  });
});

describe("fetchMetricPoints", () => {
  it.each(["WEIGHT", "ENTRANCE_ACTIVITY"])("names the user in the request for %s", async (metricType) => {
    (postGraphQL as jest.Mock).mockReset().mockResolvedValue({ result: { metrics: [] } });

    await fetchMetricPoints(3, "10", metricType, 60);

    expect((postGraphQL as jest.Mock).mock.calls[0][3]).toEqual({ "internal-userid": "3" });
  });
});
