jest.mock("./models/alerts", () => ({
  alertModel: {
    getAlerts: jest.fn(),
  },
}));

jest.mock("./models/alertChannel", () => ({
  alertChannelModel: {
    getAll: jest.fn(),
    setConfig: jest.fn(),
  },
}));

jest.mock("./models/alertRule", () => ({
  alertRuleModel: {
    getAll: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  },
}));

jest.mock("./models/telegramLink", () => ({
  telegramLinkModel: { createToken: jest.fn() },
}));

jest.mock("./telegramBot", () => ({ getListeningBotUsername: jest.fn() }));

jest.mock("./logger", () => ({
  logger: {
    warn: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import { resolvers } from "./resolvers";
import { alertModel } from "./models/alerts";
import { alertChannelModel } from "./models/alertChannel";
import { alertRuleModel } from "./models/alertRule";
import { telegramLinkModel } from "./models/telegramLink";
import { getListeningBotUsername } from "./telegramBot";

describe("resolvers", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("Query.alerts", () => {
    it("requires authentication", async () => {
      const result = await resolvers.Query.alerts(null, null, {});
      expect(result).toEqual({
        __typename: "Error",
        code: "AUTHENTICATION_REQUIRED",
      });
    });

    it("maps alert rows into GraphQL shape", async () => {
      (alertModel.getAlerts as jest.Mock).mockResolvedValue([
        {
          id: 1,
          text: "test",
          date_added: "2026-03-03T08:00:00Z",
          hive_id: "hive-1",
          metric_type: "temperature",
          metric_value: 33.3,
          delivered: true,
        },
      ]);

      const result = await resolvers.Query.alerts(null, null, { uid: 44 });
      expect(alertModel.getAlerts).toHaveBeenCalledWith(44);
      expect(result).toEqual([
        {
          id: 1,
          text: "test",
          date_added: "2026-03-03T08:00:00Z",
          hiveId: "hive-1",
          metricType: "temperature",
          metricValue: 33.3,
          delivered: true,
        },
      ]);
    });
  });

  describe("alert rule mutations", () => {
    const rule = { metricType: "WEIGHT", conditionType: "ABOVE", thresholdValue: 50, durationMinutes: 60 };

    it.each([
      [{ metricType: "MOOD" }, "Unsupported metric type"],
      [{ metricType: "constructor" }, "Unsupported metric type"],
      [{ conditionType: "EQUALS" }, "Unsupported condition type"],
      [{ metricType: "ANOMALY", conditionType: "ABOVE" }, "Unsupported condition type for anomalies"],
      [{ durationMinutes: 0 }, "Duration must be between"],
      [{ durationMinutes: 10081 }, "Duration must be between"],
    ])("rejects a rule that could never fire: %j", async (overrides, message) => {
      const args = { id: 1, rule: { ...rule, ...overrides } };
      await expect(resolvers.Mutation.createAlertRule(null, args, { uid: 7 })).rejects.toThrow(message);
      await expect(resolvers.Mutation.updateAlertRule(null, args, { uid: 7 })).rejects.toThrow(message);
      expect(alertRuleModel.create).not.toHaveBeenCalled();
      expect(alertRuleModel.update).not.toHaveBeenCalled();
    });

    it("reports an unknown rule on update", async () => {
      (alertRuleModel.update as jest.Mock).mockResolvedValue(undefined);
      await expect(resolvers.Mutation.updateAlertRule(null, { id: 1, rule }, { uid: 7 })).rejects.toThrow(
        "Alert rule not found"
      );
    });
  });

  describe("Mutation.createTelegramLink", () => {
    it("requires authentication", async () => {
      expect(await resolvers.Mutation.createTelegramLink(null, null, {})).toMatchObject({ code: "AUTHENTICATION_REQUIRED" });
      expect(telegramLinkModel.createToken).not.toHaveBeenCalled();
    });

    it("does not give out a link that nobody would handle", async () => {
      (getListeningBotUsername as jest.Mock).mockReturnValue(null);
      await expect(resolvers.Mutation.createTelegramLink(null, null, { uid: 7 })).rejects.toThrow("unavailable");
      expect(telegramLinkModel.createToken).not.toHaveBeenCalled();
    });

    it("returns a deep link to the bot", async () => {
      (getListeningBotUsername as jest.Mock).mockReturnValue("gratheon_bot");
      (telegramLinkModel.createToken as jest.Mock).mockResolvedValue({
        token: "abc",
        expiresAt: new Date("2026-01-01T00:00:00Z"),
      });
      expect(await resolvers.Mutation.createTelegramLink(null, null, { uid: 7 })).toEqual({
        url: "https://t.me/gratheon_bot?start=abc",
        expiresAt: "2026-01-01T00:00:00.000Z",
      });
      expect(telegramLinkModel.createToken).toHaveBeenCalledWith(7);
    });
  });

  describe("Mutation.setAlertChannel", () => {
    it("validates phone numbers", async () => {
      const result = await resolvers.Mutation.setAlertChannel(
        null,
        {
          config: {
            channelType: "SMS",
            phoneNumber: "not-a-phone",
          },
        },
        { uid: 7 }
      );

      expect(result).toEqual({ __typename: "Error", code: "INVALID_PHONE_NUMBER" });
      expect(alertChannelModel.setConfig).not.toHaveBeenCalled();
    });

    it.each(["Mars/Olympus", "+02:00"])("rejects time zone %s", async (timezone) => {
      await expect(
        resolvers.Mutation.setAlertChannel(null, { config: { channelType: "EMAIL", timezone } }, { uid: 7 })
      ).rejects.toThrow("Unknown time zone");
      expect(alertChannelModel.setConfig).not.toHaveBeenCalled();
    });

    it("accepts an overnight window but not an empty one", async () => {
      const save = (timeStart: string, timeEnd: string) =>
        resolvers.Mutation.setAlertChannel(null, { config: { channelType: "EMAIL", timeStart, timeEnd } }, { uid: 7 });

      expect(await save("09:00", "09:00")).toEqual({ __typename: "Error", code: "INVALID_TIME_RANGE" });
      expect(alertChannelModel.setConfig).not.toHaveBeenCalled();

      await save("22:00", "06:00");
      expect(alertChannelModel.setConfig).toHaveBeenCalledWith(
        7,
        expect.objectContaining({ time_start: "22:00", time_end: "06:00", timezone: null })
      );
    });

    it("accepts valid config and maps response", async () => {
      (alertChannelModel.setConfig as jest.Mock).mockResolvedValue({
        id: 2,
        channel_type: "EMAIL",
        phone_number: null,
        email: "bee@example.com",
        telegram_username: null,
        time_start: "08:00",
        time_end: "20:00",
        timezone: "Europe/Tallinn",
        enabled: true,
      });

      const result = await resolvers.Mutation.setAlertChannel(
        null,
        {
          config: {
            channelType: "EMAIL",
            email: "bee@example.com",
            timeStart: "08:00",
            timeEnd: "20:00",
            timezone: "Europe/Tallinn",
            enabled: true,
          },
        },
        { uid: 9 }
      );

      expect(alertChannelModel.setConfig).toHaveBeenCalledWith(9, {
        channel_type: "EMAIL",
        phone_number: undefined,
        email: "bee@example.com",
        telegram_username: null,
        time_start: "08:00",
        time_end: "20:00",
        timezone: "Europe/Tallinn",
        enabled: true,
      });
      expect(result).toEqual({
        id: 2,
        channelType: "EMAIL",
        phoneNumber: null,
        email: "bee@example.com",
        telegramUsername: null,
        telegramLinked: false,
        timeStart: "08:00",
        timeEnd: "20:00",
        timezone: "Europe/Tallinn",
        enabled: true,
      });
    });
  });
});
