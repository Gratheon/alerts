import config from "./config/index";
import { callTelegram, sendAlertTelegramByChatId, TelegramApiError } from "./delivery/telegram";
import { logger } from "./logger";
import { LINK_TTL_MINUTES, telegramLinkModel } from "./models/telegramLink";

const POLL_SECONDS = 50;
const NETWORK_RETRY_MS = 5_000;
const REJECTED_RETRY_MS = 60_000;

let botUsername: string | null = null;

/** @returns null unless this process receives bot messages, because nobody would handle a link then */
export const getListeningBotUsername = () => botUsername;

export async function handleTelegramUpdate(update: any) {
  const message = update.message;
  // Alerts are personal, so groups and channels cannot be linked
  if (message?.chat?.type !== "private") return;

  const [, token] = /^\/start(?:\s+(\S+))?\s*$/.exec(message.text || "") || [];
  if (!token) {
    if (message.text?.startsWith("/start")) {
      await reply(message.chat.id, "To receive alerts here, open Alerts → Channels → Telegram in the Gratheon app and press Connect.");
    }
    return;
  }

  const linked = await telegramLinkModel.linkChat(token, message.chat.id, message.from?.username || null);
  await reply(
    message.chat.id,
    linked
      ? "✅ Gratheon alerts will now arrive in this chat. If you did not request this, block the bot."
      : `This link is no longer valid. Links work once and expire after ${LINK_TTL_MINUTES} minutes. Create a new one in the Gratheon app.`
  );
}

// Never throws: a failed reply is only logged, the chat itself is already linked
const reply = (chatId: number, message: string) => sendAlertTelegramByChatId({ chatId, message });

async function connect(signal: AbortSignal): Promise<string> {
  const webhook = await callTelegram("getWebhookInfo", {}, signal);
  if (webhook.url) {
    // Never delete it: the webhook belongs to another consumer of the same bot
    throw new TelegramApiError(`the bot already has a webhook on ${new URL(webhook.url).host}`, 409);
  }
  return (await callTelegram("getMe", {}, signal)).username;
}

/**
 * Receives messages of the bot through long polling, because the service has no public address for a webhook.
 * Telegram allows a single consumer per bot, so only one process may run this.
 * @returns function that stops polling
 */
export function startTelegramBot(): () => void {
  if (!config.telegramPollingEnabled) {
    logger.info("Telegram polling is disabled, users cannot link Telegram chats");
    return () => {};
  }
  if (!config.telegram.botToken) {
    logger.warn("Telegram bot token is not configured, users cannot link Telegram chats");
    return () => {};
  }

  const stop = new AbortController();
  let offset = 0;

  const run = async () => {
    while (!stop.signal.aborted) {
      try {
        if (!botUsername) {
          botUsername = await connect(stop.signal);
          logger.info(`Telegram bot @${botUsername} is listening`);
        }
        const updates = await callTelegram(
          "getUpdates",
          { offset, timeout: POLL_SECONDS, allowed_updates: ["message"] },
          stop.signal,
          (POLL_SECONDS + 10) * 1000
        );
        for (const update of updates) {
          await handleTelegramUpdate(update);
          // Moves only after success, so a database failure does not lose the message
          offset = update.update_id + 1;
        }
      } catch (error: any) {
        botUsername = null;
        if (stop.signal.aborted) break;

        const rejected = error instanceof TelegramApiError && error.status < 500;
        const conflict = rejected && error.status === 409;
        logger.error(`Telegram polling failed: ${error.message}${conflict ? ". Another process uses the same bot token" : ""}`);
        await pause(rejected ? REJECTED_RETRY_MS : NETWORK_RETRY_MS, stop.signal);
      }
    }
    botUsername = null;
  };
  void run();

  return () => stop.abort();
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });
}
