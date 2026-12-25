import { sql, storage } from "../storage";
import { alertModel } from "./alerts";
import { alertChannelModel } from "./alertChannel";
import { alertDeliveryLogModel } from "./alertDeliveryLog";
import { logger } from "../logger";
import { sendAlertEmail } from "../delivery/email";
import { sendAlertSms } from "../delivery/sms";
import { sendAlertTelegramByChatId } from "../delivery/telegram";
import { fetchUserHives, type UserHive } from "../clients/hives";
import { fetchMetricPoints, METRICS } from "../clients/telemetry";
import { alertRuleStateModel } from "./alertRuleState";
import { ANOMALY_METRIC, buildAnomalyText, findUnexplainedAnomalies } from "./anomalyRule";
import { evaluateCondition, lookbackMinutes, type ConditionResult, type RuleCondition } from "./ruleCondition";

interface ChannelDeliveryResult {
  success: boolean;
  externalId?: string;
  error?: string;
}

async function sendToChannel(channel: any, metric_type: string, text: string): Promise<ChannelDeliveryResult> {
  try {
    switch (channel.channel_type) {
      case 'EMAIL': {
        if (!channel.email) return { success: false, error: 'No email configured' };
        const result = await sendAlertEmail({
          to: channel.email,
          subject: `Gratheon Alert: ${metric_type}`,
          message: text
        });
        return { success: result.success, externalId: result.messageId, error: result.error };
      }
      case 'SMS': {
        if (!channel.phone_number) return { success: false, error: 'No phone number configured' };
        const result = await sendAlertSms({ to: channel.phone_number, message: text });
        return { success: result.success, externalId: result.messageSid, error: result.error };
      }
      case 'TELEGRAM': {
        if (!channel.telegram_chat_id) return { success: false, error: 'No Telegram chat ID configured' };
        const result = await sendAlertTelegramByChatId({ chatId: channel.telegram_chat_id, message: text });
        return { success: result.success, externalId: result.messageId?.toString(), error: result.error };
      }
      default:
        return { success: false, error: `Unknown channel type: ${channel.channel_type}` };
    }
  } catch (error: any) {
    return { success: false, error: error.message };
  }
}

function formatDuration(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440} d`;
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${minutes} min`;
}

export function buildAlertText(hive: UserHive, metricType: string, rule: RuleCondition, result: ConditionResult): string {
  const { label, unit } = METRICS[metricType];
  const format = (value: number) => `${Math.round(value * 100) / 100}${unit}`;
  const duration = formatDuration(rule.durationMinutes);
  const reading = `Last reading: ${format(result.value)}.`;

  switch (rule.conditionType) {
    case 'ABOVE':
      return `${hive.label}: ${label} stayed above ${format(rule.threshold)} for ${duration}. ${reading}`;
    case 'BELOW':
      return `${hive.label}: ${label} stayed below ${format(rule.threshold)} for ${duration}. ${reading}`;
    case 'CHANGE_UP':
      return `${hive.label}: ${label} increased by ${format(result.change)} within ${duration}. ${reading}`;
    default:
      return `${hive.label}: ${label} decreased by ${format(result.change)} within ${duration}. ${reading}`;
  }
}

/** Time as HH:MM. Channels saved before time zones were supported have none and use the server time zone. */
function localTime(date: Date, timezone?: string | null): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone || undefined,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

function toMinutes(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

export const alertEvaluator = {
  async evaluateRules() {
    const rules = await storage().query(
      sql`SELECT id, user_id, hive_id, apiary_id, metric_type, condition_type, threshold_value, duration_minutes
          FROM alert_rules
          WHERE enabled = true
          ORDER BY user_id, id`
    );
    logger.debug(`Evaluating ${rules.length} active alert rules`);

    const rulesByUser = new Map<number, any[]>();
    for (const rule of rules) {
      rulesByUser.set(rule.user_id, [...(rulesByUser.get(rule.user_id) || []), rule]);
    }

    for (const [userId, userRules] of rulesByUser) {
      let hives: UserHive[];
      try {
        // SECURITY: telemetry-api does not check hive ownership and hive_id comes from the user,
        // so only hives that swarm-api returns for this user may be evaluated
        hives = await fetchUserHives(userId);
      } catch (error: any) {
        logger.error(`Cannot load hives of user ${userId}, skipping their alert rules: ${error.message}`);
        continue;
      }

      for (const rule of userRules) {
        const ruleHives = hives.filter((hive) =>
          rule.hive_id ? rule.hive_id === hive.id : !rule.apiary_id || rule.apiary_id === hive.apiaryId
        );

        if (rule.metric_type === ANOMALY_METRIC) {
          try {
            await this.evaluateAnomalyRule(rule, ruleHives);
          } catch (error: any) {
            logger.error(`Failed to evaluate anomaly rule ${rule.id}: ${error.message}`);
          }
          continue;
        }

        for (const hive of ruleHives) {
          try {
            await this.evaluateRuleForHive(rule, hive);
          } catch (error: any) {
            logger.error(`Failed to evaluate alert rule ${rule.id} for hive ${hive.id}: ${error.message}`);
          }
        }
      }
    }
  },

  async evaluateAnomalyRule(rule: any, hives: UserHive[]) {
    for (const anomaly of await findUnexplainedAnomalies(rule.user_id, hives)) {
      await this.createAndDeliverAlert(
        rule.user_id,
        buildAnomalyText(hives.find((hive) => hive.id === anomaly.hiveId), anomaly),
        anomaly.hiveId,
        anomaly.metricType,
        anomaly.changeValue,
        rule.id,
        anomaly.id
      );
    }
  },

  async evaluateRuleForHive(rule: any, hive: UserHive) {
    const condition = {
      conditionType: rule.condition_type,
      threshold: Number(rule.threshold_value), // Postgres NUMERIC arrives as a string
      durationMinutes: rule.duration_minutes,
    };
    const now = new Date();
    const points = await fetchMetricPoints(
      hive.id,
      rule.metric_type,
      lookbackMinutes(condition.durationMinutes),
      now,
      hive.longitude
    );
    const result = evaluateCondition(condition, points, now.getTime());

    if (result.status === 'no_data') return;
    if (result.status === 'not_met') {
      await alertRuleStateModel.resolve(rule.id, hive.id);
      return;
    }

    if (!(await alertRuleStateModel.claim(rule.id, hive.id, condition.durationMinutes))) return;

    logger.info(`Alert rule ${rule.id} fired for hive ${hive.id}`);
    try {
      await this.createAndDeliverAlert(
        rule.user_id,
        buildAlertText(hive, rule.metric_type, condition, result),
        hive.id,
        rule.metric_type,
        result.value,
        rule.id
      );
    } catch (error) {
      await alertRuleStateModel.release(rule.id, hive.id);
      throw error;
    }
  },

  async shouldSendAlert(user_id: number, channel_type: string): Promise<boolean> {
    const config = await alertChannelModel.getConfig(user_id, channel_type);
    if (!config || !config.enabled) return false;

    const current = toMinutes(localTime(new Date(), config.timezone));
    const start = toMinutes(config.time_start || '00:00');
    const end = toMinutes(config.time_end || '23:59');

    // A window that starts later than it ends goes past midnight, e.g. 22:00-06:00
    return start > end
      ? current >= start || current < end
      : current >= start && current < end;
  },

  async createAndDeliverAlert(user_id: number, text: string, hive_id: string, metric_type: string, metric_value: number, alert_rule_id: number, anomaly_id: string | null = null) {
    const alertId = await alertModel.createAlert(user_id, {
      text,
      hive_id,
      metric_type,
      metric_value,
      alert_rule_id,
      anomaly_id
    });
    if (!alertId) return; // the user already knows about this anomaly

    // The alert is saved at this point. Delivery problems must not escape,
    // otherwise the rule would fire again and create a duplicate.
    try {
      const channels = await alertChannelModel.getAll(user_id);
      let delivered = false;

      for (const channel of channels) {
        if (!channel.enabled) continue;
        const channelType = channel.channel_type;

        if (!(await this.shouldSendAlert(user_id, channelType))) {
          logger.info(`Postponing alert ${alertId} for user ${user_id} on ${channelType} (outside time window)`);
          await alertDeliveryLogModel.logDeliveryAttempt(alertId, user_id, channelType, 'pending');
          continue;
        }

        const result = await sendToChannel(channel, metric_type, text);
        if (result.success) {
          delivered = true;
          await alertDeliveryLogModel.logDeliveryAttempt(alertId, user_id, channelType, 'sent', undefined, result.externalId);
        } else {
          logger.error(`Failed to deliver alert ${alertId} via ${channelType}: ${result.error}`);
          await alertDeliveryLogModel.logDeliveryAttempt(alertId, user_id, channelType, 'failed', result.error);
        }
      }

      if (delivered) await alertModel.markAsDelivered(alertId);
    } catch (error: any) {
      logger.error(`Delivery of alert ${alertId} was interrupted: ${error.message}`);
    }

    return alertId;
  },

  /** Sends failed deliveries again, and postponed ones once the time window of the channel opens. */
  async retryFailedDeliveries(maxRetries = 3) {
    const deliveries = await alertDeliveryLogModel.getDueDeliveries(maxRetries);

    for (const { alert_id, user_id, channel_type } of deliveries) {
      try {
        const channel = await alertChannelModel.getConfig(user_id, channel_type);
        if (!channel || !channel.enabled) continue;
        if (!(await this.shouldSendAlert(user_id, channel_type))) continue;

        const [alert] = await storage().query(
          sql`SELECT text, metric_type FROM alerts WHERE id=${alert_id}`
        );
        if (!alert) continue;

        const result = await sendToChannel(channel, alert.metric_type, alert.text);
        if (result.success) {
          await alertDeliveryLogModel.updateDeliveryStatus(alert_id, channel_type, 'sent', undefined, result.externalId);
          await alertModel.markAsDelivered(alert_id);
        } else {
          logger.error(`Repeated delivery of alert ${alert_id} via ${channel_type} failed: ${result.error}`);
          await alertDeliveryLogModel.updateDeliveryStatus(alert_id, channel_type, 'failed', result.error);
        }
      } catch (error: any) {
        logger.error(`Cannot process delivery of alert ${alert_id} via ${channel_type}: ${error.message}`);
      }
    }
  }
};
