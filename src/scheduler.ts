import config from "./config/index";
import { logger } from "./logger";
import { alertEvaluator } from "./models/alertEvaluator";

async function runStep(name: string, step: () => Promise<unknown>) {
  try {
    await step();
  } catch (error: any) {
    logger.error(`${name} failed: ${error.message}`);
  }
}

/**
 * Periodically evaluates alert rules and sends postponed or failed deliveries.
 * The next cycle is planned only after the previous one ends, so cycles never overlap.
 * @returns function that stops the scheduler
 */
export function startAlertScheduler(intervalSeconds = Number(config.alertEvaluationIntervalSeconds)): () => void {
  if (!(intervalSeconds > 0)) {
    logger.warn("Alert scheduler is disabled, alert rules will not be evaluated");
    return () => {};
  }

  let stopped = false;
  let timer: NodeJS.Timeout;

  const plan = () => {
    timer = setTimeout(async () => {
      await runStep("Alert rule evaluation", () => alertEvaluator.evaluateRules());
      await runStep("Alert delivery retry", () => alertEvaluator.retryFailedDeliveries());
      if (!stopped) plan();
    }, intervalSeconds * 1000);
    timer.unref();
  };

  plan();
  logger.info(`Alert scheduler started, interval ${intervalSeconds}s`);

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
