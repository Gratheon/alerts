import { evaluateCondition, lookbackMinutes, MAX_DURATION_MINUTES } from "./ruleCondition";

const NOW = Date.parse("2026-12-01T12:00:00Z");

/** [minutes ago, value] pairs, oldest first */
const readings = (...pairs: [number, number][]) =>
  pairs.map(([ago, value]) => ({ time: NOW - ago * 60000, value }));

const evaluate = (conditionType: string, threshold: number, durationMinutes: number, points) =>
  evaluateCondition({ conditionType, threshold, durationMinutes }, points, NOW);

describe("evaluateCondition", () => {
  it("concludes nothing without recent readings", () => {
    expect(evaluate("ABOVE", 35, 60, []).status).toBe("no_data");
    expect(evaluate("ABOVE", 35, 60, readings([400, 40], [300, 40])).status).toBe("no_data");
  });

  it("fires ABOVE only when the violation lasted for the whole duration", () => {
    expect(evaluate("ABOVE", 35, 60, readings([90, 30], [60, 36], [30, 37], [0, 38]))).toEqual({
      status: "met",
      value: 38,
    });
    expect(evaluate("ABOVE", 35, 60, readings([60, 30], [30, 37], [0, 38])).status).toBe("not_met");
  });

  it("restarts the duration after a normal reading", () => {
    expect(evaluate("ABOVE", 35, 60, readings([120, 40], [30, 34], [20, 40], [0, 40])).status).toBe("not_met");
  });

  it("does not fire on a single reading or on a value equal to the threshold", () => {
    expect(evaluate("ABOVE", 35, 1, readings([0, 40])).status).toBe("not_met");
    expect(evaluate("ABOVE", 35, 60, readings([60, 35], [0, 35])).status).toBe("not_met");
  });

  it("supports BELOW with negative thresholds", () => {
    expect(evaluate("BELOW", -5, 60, readings([60, -6], [0, -7])).status).toBe("met");
    expect(evaluate("BELOW", -5, 60, readings([60, -6], [0, -4])).status).toBe("not_met");
  });

  it("can fire for sensors that report rarely", () => {
    expect(evaluate("ABOVE", 35, 60, readings([130, 40], [10, 40])).status).toBe("met");
  });

  it("can fire with the longest allowed duration", () => {
    expect(evaluate("ABOVE", 35, MAX_DURATION_MINUTES, readings([MAX_DURATION_MINUTES - 5, 40], [0, 40])).status).toBe("met");
  });

  it("compares CHANGE conditions with the extreme value inside the window", () => {
    expect(evaluate("CHANGE_DOWN", 5, 60, readings([60, 50], [30, 52], [0, 46]))).toEqual({
      status: "met",
      value: 46,
      change: 6,
    });
    expect(evaluate("CHANGE_UP", 5, 60, readings([60, 50], [30, 48], [0, 52])).status).toBe("not_met");
    expect(evaluate("CHANGE_UP", 4, 60, readings([60, 50], [30, 48], [0, 52])).status).toBe("met");
  });

  it("ignores changes that happened before the window or in the other direction", () => {
    expect(evaluate("CHANGE_DOWN", 5, 60, readings([61, 80], [30, 50], [0, 50])).status).toBe("not_met");
    expect(evaluate("CHANGE_UP", 5, 60, readings([60, 80], [0, 50])).status).toBe("not_met");
  });

  it("does not fire CHANGE with zero threshold when nothing changed", () => {
    expect(evaluate("CHANGE_UP", 0, 60, readings([60, 50], [0, 50])).status).toBe("not_met");
  });

  it("rejects unknown conditions", () => {
    expect(() => evaluate("EQUALS", 1, 60, readings([0, 1]))).toThrow("Unsupported condition type");
  });
});

describe("lookbackMinutes", () => {
  it("never exceeds what telemetry-api allows", () => {
    expect(lookbackMinutes(60)).toBe(1500);
    expect(lookbackMinutes(MAX_DURATION_MINUTES)).toBe(MAX_DURATION_MINUTES);
  });
});
