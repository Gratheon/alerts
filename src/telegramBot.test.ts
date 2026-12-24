jest.mock("./config/index", () => ({
  __esModule: true,
  default: { telegramPollingEnabled: true, telegram: { botToken: "token" } },
}));
jest.mock("./logger", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("./models/telegramLink", () => ({ LINK_TTL_MINUTES: 15, telegramLinkModel: { linkChat: jest.fn() } }));
jest.mock("./delivery/telegram", () => ({
  TelegramApiError: class extends Error {
    constructor(message: string, readonly status: number) {
      super(message);
    }
  },
  callTelegram: jest.fn(),
  sendAlertTelegramByChatId: jest.fn(),
}));

import config from "./config/index";
import { callTelegram, sendAlertTelegramByChatId, TelegramApiError } from "./delivery/telegram";
import { logger } from "./logger";
import { telegramLinkModel } from "./models/telegramLink";
import { getListeningBotUsername, handleTelegramUpdate, startTelegramBot } from "./telegramBot";

const api = callTelegram as jest.Mock;
const linkChat = telegramLinkModel.linkChat as jest.Mock;
const update = (text: string, chatType = "private") => ({
  update_id: 10,
  message: { text, chat: { id: 555, type: chatType }, from: { username: "bee" } },
});
const flush = () => jest.advanceTimersByTimeAsync(0);

describe("telegramBot", () => {
  let stop = () => {};

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
    config.telegramPollingEnabled = true;
  });

  afterEach(async () => {
    stop();
    await flush();
    jest.useRealTimers();
  });

  describe("handleTelegramUpdate", () => {
    it("links a private chat by the token", async () => {
      linkChat.mockResolvedValue(true);
      await handleTelegramUpdate(update("/start abc"));
      expect(linkChat).toHaveBeenCalledWith("abc", 555, "bee");
      expect(sendAlertTelegramByChatId).toHaveBeenCalledWith({ chatId: 555, message: expect.stringContaining("will now arrive") });
    });

    it("reports a used or expired token", async () => {
      linkChat.mockResolvedValue(false);
      await handleTelegramUpdate(update("/start abc"));
      expect(sendAlertTelegramByChatId).toHaveBeenCalledWith({ chatId: 555, message: expect.stringContaining("no longer valid") });
    });

    it.each([
      ["a group", update("/start abc", "group")],
      ["other text", update("hello abc")],
      ["an update without a message", { update_id: 1 }],
      ["/start without a token", update("/start")],
    ])("does not link %s", async (_, value) => {
      await handleTelegramUpdate(value);
      expect(linkChat).not.toHaveBeenCalled();
    });
  });

  describe("startTelegramBot", () => {
    // Every getUpdates call takes the next step, the last one waits like a real long poll
    function fakeApi(steps: (() => any)[], webhookUrl = "") {
      api.mockImplementation(async (method, _params, signal: AbortSignal) => {
        if (method === "getWebhookInfo") return { url: webhookUrl };
        if (method === "getMe") return { username: "gratheon_bot" };
        const step = steps.shift();
        if (step) return step();
        return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
      });
    }
    const polls = () => api.mock.calls.filter(([method]) => method === "getUpdates").map(([, params]) => params.offset);

    it("does not touch the bot unless polling is enabled", () => {
      config.telegramPollingEnabled = false;
      stop = startTelegramBot();
      expect(api).not.toHaveBeenCalled();
    });

    it("confirms handled updates with the offset", async () => {
      linkChat.mockResolvedValue(true);
      fakeApi([() => [update("/start abc")]]);
      stop = startTelegramBot();
      await flush();
      expect(getListeningBotUsername()).toBe("gratheon_bot");
      expect(polls()).toEqual([0, 11]);
    });

    it("handles an update again if the database failed", async () => {
      linkChat.mockRejectedValueOnce(new Error("db is down")).mockResolvedValue(true);
      fakeApi([() => [update("/start abc")], () => [update("/start abc")]]);
      stop = startTelegramBot();
      await jest.advanceTimersByTimeAsync(5000);
      expect(polls()).toEqual([0, 0, 11]);
    });

    it("leaves a webhook of another consumer alone", async () => {
      fakeApi([], "https://other.example.com/hook");
      stop = startTelegramBot();
      await flush();
      expect(getListeningBotUsername()).toBeNull();
      expect(api.mock.calls.map(([method]) => method)).toEqual(["getWebhookInfo"]);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("other.example.com"));
    });

    it("backs off and stops offering links when another process polls the bot", async () => {
      fakeApi([() => { throw new TelegramApiError("Conflict", 409); }]);
      stop = startTelegramBot();
      await jest.advanceTimersByTimeAsync(59_000);
      expect(getListeningBotUsername()).toBeNull();
      expect(polls()).toHaveLength(1);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("Another process uses the same bot token"));

      await jest.advanceTimersByTimeAsync(1000);
      expect(polls()).toHaveLength(2);
      expect(getListeningBotUsername()).toBe("gratheon_bot");
    });
  });
});
