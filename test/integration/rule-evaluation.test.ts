import * as http from 'http';
import type { AddressInfo } from 'net';

jest.mock('../../src/delivery/email', () => ({ sendAlertEmail: jest.fn() }));

import config from '../../src/config';
import { sendAlertEmail } from '../../src/delivery/email';
import { logger } from '../../src/logger';
import { alertChannelModel } from '../../src/models/alertChannel';
import { alertDeliveryLogModel } from '../../src/models/alertDeliveryLog';
import { alertEvaluator } from '../../src/models/alertEvaluator';
import { alertRuleModel } from '../../src/models/alertRule';
import { alertModel } from '../../src/models/alerts';
import { initStorage, sql, storage } from '../../src/storage';

/**
 * Runs the rule engine against real Postgres (docker-compose.test.yml),
 * with swarm-api and telemetry-api replaced by a local HTTP stub.
 */
const sendEmail = sendAlertEmail as jest.Mock;
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();

describe('Alert rule evaluation', () => {
  let server: http.Server;
  let userId: number;
  let nextUserId = Math.floor(Date.now() / 1000);
  let weights: Record<string, [number, number][]>;
  let entranceRecords: { time: string; beesOut: number; beesIn: number }[];
  let telemetryHiveIds: string[];
  let anomalies: any[];
  let hiveLogs: { action: string; createdAt: string }[];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        if (req.headers['internal-userid'] !== String(userId)) {
          res.statusCode = 401;
          res.end();
          return;
        }
        const { query, variables } = JSON.parse(body);
        let data;
        if (query.includes('apiaries')) {
          const own = req.headers['internal-userid'] === String(userId);
          data = {
            apiaries: own
              ? [
                  { id: '1', name: 'Home', hives: [{ id: '10', hiveNumber: 7 }, { id: '11', hiveNumber: null }] },
                  { id: '2', name: 'Forest', hives: [{ id: '20', hiveNumber: 1 }] },
                ]
              : [],
          };
        } else if (query.includes('hiveLogs')) {
          data = { hiveLogs: req.headers['internal-userid'] === String(userId) ? hiveLogs : [] };
        } else if (query.includes('anomalies')) {
          const own = req.headers['internal-userid'] === String(userId);
          data = { result: { anomalies: own ? anomalies.filter((a) => variables.hiveIds.includes(a.hiveId)) : [] } };
        } else if (query.includes('entranceMovement')) {
          data = { result: { metrics: entranceRecords } };
        } else {
          telemetryHiveIds.push(variables.hiveId);
          const points = weights[variables.hiveId] || [];
          data = { result: { metrics: points.map(([ago, v]) => ({ t: minutesAgo(ago), v })) } };
        }
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    config.swarmApiUrl = url;
    config.telemetryApiUrl = url;
    config.postgres = { ...config.postgres, host: 'localhost', port: process.env.TEST_DB_PORT || '5307' };
    await initStorage(logger);
  });

  afterAll(async () => {
    await storage().dispose();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(async () => {
    userId = nextUserId++;
    weights = {};
    entranceRecords = [];
    telemetryHiveIds = [];
    anomalies = [];
    hiveLogs = [];
    sendEmail.mockReset().mockResolvedValue({ success: true, messageId: 'ses-1' });
    await setEmailChannel('00:00', '24:00');
  });

  afterEach(async () => {
    await storage().query(sql`DELETE FROM alert_rules WHERE user_id=${userId}`);
  });

  const setEmailChannel = (time_start: string, time_end: string) =>
    alertChannelModel.setConfig(userId, {
      channel_type: 'EMAIL',
      phone_number: null,
      email: 'bee@example.com',
      telegram_username: null,
      time_start,
      time_end,
      enabled: true,
    });

  const rule = (overrides = {}) => ({
    hive_id: '10',
    apiary_id: null,
    metric_type: 'WEIGHT',
    condition_type: 'ABOVE',
    threshold_value: 50.5,
    duration_minutes: 60,
    enabled: true,
    ...overrides,
  });

  it('delivers one alert per incident', async () => {
    const { id } = await alertRuleModel.create(userId, rule());
    weights['10'] = [[90, 40], [70, 52], [1, 53]];

    await alertEvaluator.evaluateRules();
    await alertEvaluator.evaluateRules();

    const alerts = await alertModel.getAlerts(userId);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ hive_id: '10', metric_type: 'WEIGHT', delivered: true });
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith({
      to: 'bee@example.com',
      subject: 'Gratheon Alert: WEIGHT',
      message: 'Hive #7 (Home): weight stayed above 50.5 kg for 1 h. Last reading: 53 kg.',
    });

    // The incident ends, but the rule is still in cooldown
    weights['10'] = [[1, 40]];
    await alertEvaluator.evaluateRules();
    weights['10'] = [[70, 52], [1, 53]];
    await alertEvaluator.evaluateRules();
    expect(await alertModel.getAlerts(userId)).toHaveLength(1);

    // Cooldown is over, so the new incident fires
    await storage().query(sql`
      UPDATE alert_rule_state SET last_triggered_at = NOW() - INTERVAL '2 hours' WHERE rule_id=${id}
    `);
    await alertEvaluator.evaluateRules();
    expect(await alertModel.getAlerts(userId)).toHaveLength(2);
  });

  it('alerts about the bee loss of the last finished day', async () => {
    await alertRuleModel.create(userId, rule({ metric_type: 'ENTRANCE_DAILY_LOSS', threshold_value: 500, duration_minutes: 1 }));
    const today = new Date().setUTCHours(0, 0, 0, 0);
    entranceRecords = [
      { time: new Date(today - 12 * 3600000).toISOString(), beesOut: 2000, beesIn: 1380 },
      { time: new Date(Math.max(today, Date.now() - 5 * 60000)).toISOString(), beesOut: 9000, beesIn: 0 },
      { time: new Date().toISOString(), beesOut: 0, beesIn: 0 },
    ];

    await alertEvaluator.evaluateRules();
    await alertEvaluator.evaluateRules();

    const alerts = await alertModel.getAlerts(userId);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].text).toBe(
      'Hive #7 (Home): daily bee loss stayed above 500 bees for 1 min. Last reading: 620 bees.'
    );
  });

  it('applies apiary rules to hives of that apiary and general rules to all hives', async () => {
    const dropped: [number, number][] = [[50, 40], [1, 30]];
    weights = { '10': dropped, '11': dropped, '20': dropped };
    const drop = { hive_id: null, condition_type: 'CHANGE_DOWN', threshold_value: 5 };

    const { id } = await alertRuleModel.create(userId, rule({ ...drop, apiary_id: '1' }));
    await alertEvaluator.evaluateRules();
    expect((await alertModel.getAlerts(userId)).map((a) => a.hive_id).sort()).toEqual(['10', '11']);

    await alertRuleModel.delete(userId, id);
    await alertRuleModel.create(userId, rule(drop));
    await alertEvaluator.evaluateRules();
    expect(await alertModel.getAlerts(userId)).toHaveLength(5);
  });

  it('never reads metrics of a hive that belongs to someone else', async () => {
    await alertRuleModel.create(userId, rule({ hive_id: '999' }));
    weights['999'] = [[70, 90], [1, 90]];

    await alertEvaluator.evaluateRules();

    expect(telemetryHiveIds).toEqual([]);
    expect(await alertModel.getAlerts(userId)).toHaveLength(0);
  });

  it('postpones delivery until the time window opens', async () => {
    await setEmailChannel('00:00', '00:00'); // closed window
    await alertRuleModel.create(userId, rule());
    weights['10'] = [[70, 52], [1, 53]];

    await alertEvaluator.evaluateRules();
    await alertEvaluator.retryFailedDeliveries();
    expect(sendEmail).not.toHaveBeenCalled();
    let [alert] = await alertModel.getAlerts(userId);
    expect(alert.delivered).toBe(false);

    await setEmailChannel('00:00', '24:00');
    await alertEvaluator.retryFailedDeliveries();
    await alertEvaluator.retryFailedDeliveries();
    expect(sendEmail).toHaveBeenCalledTimes(1);
    [alert] = await alertModel.getAlerts(userId);
    expect(alert.delivered).toBe(true);
  });

  it('retries a failed delivery after a pause', async () => {
    sendEmail.mockResolvedValueOnce({ success: false, error: 'SES is down' });
    await alertRuleModel.create(userId, rule());
    weights['10'] = [[70, 52], [1, 53]];

    await alertEvaluator.evaluateRules();
    await alertEvaluator.retryFailedDeliveries();
    expect(sendEmail).toHaveBeenCalledTimes(1);

    await storage().query(sql`
      UPDATE alert_delivery_log SET updated_at = NOW() - INTERVAL '6 minutes' WHERE user_id=${userId}
    `);
    await alertEvaluator.retryFailedDeliveries();
    expect(sendEmail).toHaveBeenCalledTimes(2);

    const [alert] = await alertModel.getAlerts(userId);
    expect(alert.delivered).toBe(true);
    expect(await alertDeliveryLogModel.getDeliveryStatus(alert.id)).toMatchObject([{ delivery_status: 'sent' }]);
  });

  it('lets an edited rule fire again and protects rules of other users', async () => {
    const { id } = await alertRuleModel.create(userId, rule());
    weights['10'] = [[70, 52], [1, 53]];
    await alertEvaluator.evaluateRules();

    expect(await alertRuleModel.update(userId + 1000000, id, rule({ threshold_value: 1 }))).toBeUndefined();
    await alertEvaluator.evaluateRules();
    expect(await alertModel.getAlerts(userId)).toHaveLength(1);

    await alertRuleModel.update(userId, id, rule({ threshold_value: 45 }));
    await alertEvaluator.evaluateRules();
    expect(await alertModel.getAlerts(userId)).toHaveLength(2);
  });

  describe('anomaly rules', () => {
    const anomalyRule = (overrides = {}) =>
      rule({ hive_id: null, metric_type: 'ANOMALY', condition_type: 'DETECTED', threshold_value: 0, ...overrides });
    let nextAnomalyId = Date.now();
    const anomaly = (overrides = {}) => ({
      id: String(nextAnomalyId++),
      hiveId: '10',
      metricType: 'WEIGHT',
      kind: 'SUDDEN_LOSS',
      startedAt: minutesAgo(180),
      changeValue: -2.34,
      feedback: null,
      ...overrides,
    });

    it('sends one alert per anomaly, even if several rules match', async () => {
      await alertRuleModel.create(userId, anomalyRule());
      await alertRuleModel.create(userId, anomalyRule({ apiary_id: '1' }));
      anomalies = [anomaly()];

      await alertEvaluator.evaluateRules();
      await alertEvaluator.evaluateRules();

      expect(sendEmail).toHaveBeenCalledTimes(1);
      const alerts = await alertModel.getAlerts(userId);
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ hive_id: '10', metric_type: 'WEIGHT', delivered: true });
      expect(alerts[0].text).toContain('Hive #7 (Home): unusual weight loss of 2.3 kg within about 2 hours.');

      anomalies.push(anomaly({ hiveId: '11', kind: 'GRADUAL_LOSS' }));
      await alertEvaluator.evaluateRules();
      expect(await alertModel.getAlerts(userId)).toHaveLength(2);
    });

    it.each([
      ['explained by an inspection', {}, [{ action: 'INSPECTION', createdAt: minutesAgo(300) }], 0],
      ['a note does not explain it', {}, [{ action: 'NOTE', createdAt: minutesAgo(180) }], 1],
      ['the inspection was long ago', {}, [{ action: 'INSPECTION', createdAt: minutesAgo(180 + 13 * 60) }], 1],
      ['the user left feedback', { feedback: 'MY_WORK' }, [], 0],
      ['weight gain', { kind: 'GAIN', changeValue: 3 }, [], 0],
      ['weight came back', { kind: 'TEMPORARY' }, [], 0],
      ['hive outside of the rule', { hiveId: '20' }, [], 0],
    ])('%s', async (_, overrides, logs, expected) => {
      await alertRuleModel.create(userId, anomalyRule({ apiary_id: '1' }));
      anomalies = [anomaly(overrides)];
      hiveLogs = logs;

      await alertEvaluator.evaluateRules();

      expect(await alertModel.getAlerts(userId)).toHaveLength(expected);
    });
  });
});
