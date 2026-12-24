jest.mock("./models/alertEvaluator", () => ({
  alertEvaluator: { evaluateRules: jest.fn(), retryFailedDeliveries: jest.fn() },
}));
jest.mock("./logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { alertEvaluator } from "./models/alertEvaluator";
import { startAlertScheduler } from "./scheduler";

const evaluateRules = alertEvaluator.evaluateRules as jest.Mock;
const retryFailedDeliveries = alertEvaluator.retryFailedDeliveries as jest.Mock;

describe("startAlertScheduler", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  it("runs evaluation and retry every interval until stopped", async () => {
    const stop = startAlertScheduler(60);
    await jest.advanceTimersByTimeAsync(120000);
    expect(evaluateRules).toHaveBeenCalledTimes(2);
    expect(retryFailedDeliveries).toHaveBeenCalledTimes(2);

    stop();
    await jest.advanceTimersByTimeAsync(120000);
    expect(evaluateRules).toHaveBeenCalledTimes(2);
  });

  it("survives a failed evaluation", async () => {
    evaluateRules.mockRejectedValueOnce(new Error("db is down"));
    const stop = startAlertScheduler(60);
    await jest.advanceTimersByTimeAsync(120000);
    stop();
    expect(retryFailedDeliveries).toHaveBeenCalledTimes(2);
    expect(evaluateRules).toHaveBeenCalledTimes(2);
  });

  it("does not overlap slow cycles", async () => {
    let finish;
    evaluateRules.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const stop = startAlertScheduler(60);
    await jest.advanceTimersByTimeAsync(300000);
    expect(evaluateRules).toHaveBeenCalledTimes(1);

    finish();
    await jest.advanceTimersByTimeAsync(60000);
    expect(evaluateRules).toHaveBeenCalledTimes(2);
    stop();
  });

  it("can be disabled", async () => {
    startAlertScheduler(0);
    await jest.advanceTimersByTimeAsync(120000);
    expect(evaluateRules).not.toHaveBeenCalled();
  });
});
