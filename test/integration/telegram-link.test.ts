import * as http from 'http';
import type { AddressInfo } from 'net';

import config from '../../src/config';
import { callTelegram } from '../../src/delivery/telegram';
import { logger } from '../../src/logger';
import { alertChannelModel } from '../../src/models/alertChannel';
import { telegramLinkModel } from '../../src/models/telegramLink';
import { resolvers } from '../../src/resolvers';
import { initStorage, sql, storage } from '../../src/storage';
import { getListeningBotUsername, startTelegramBot } from '../../src/telegramBot';

/**
 * Runs the linking flow against real Postgres (docker-compose.test.yml),
 * with Telegram replaced by a local HTTP stub.
 */
const BOT_TOKEN = '1:secret';

async function waitFor(check: () => unknown) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Condition was not met in 5 seconds');
}

describe('Telegram chat linking', () => {
  let server: http.Server;
  let stopBot: () => void;
  let updates: any[] = [];
  let sent: { chat_id: number; text: string }[] = [];
  let nextUpdateId = 1;
  let userId = Math.floor(Date.now() / 1000) + 100000;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', async () => {
        const params = JSON.parse(body);
        const respond = (result: any) => {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: true, result }));
        };
        switch (req.url) {
          case `/bot${BOT_TOKEN}/getWebhookInfo`:
            return respond({ url: '' });
          case `/bot${BOT_TOKEN}/getMe`:
            return respond({ username: 'gratheon_test_bot' });
          case `/bot${BOT_TOKEN}/sendMessage`:
            sent.push(params);
            return respond({ message_id: sent.length });
          case `/bot${BOT_TOKEN}/getUpdates`:
            await new Promise((resolve) => setTimeout(resolve, 20));
            updates = updates.filter((update) => update.update_id >= params.offset);
            return respond(updates);
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    config.telegramApiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    config.telegram = { botToken: BOT_TOKEN };
    config.telegramPollingEnabled = true;
    config.postgres = { ...config.postgres, host: 'localhost', port: process.env.TEST_DB_PORT || '5307' };
    await initStorage(logger);
    stopBot = startTelegramBot();
    await waitFor(getListeningBotUsername);
  });

  afterAll(async () => {
    stopBot?.();
    await waitFor(() => !getListeningBotUsername());
    await storage().dispose();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    userId++;
    sent = [];
  });

  const createToken = async (uid = userId) => {
    const { url } = (await resolvers.Mutation.createTelegramLink(null, null, { uid: String(uid) })) as any;
    expect(url).toMatch(/^https:\/\/t\.me\/gratheon_test_bot\?start=[\w-]{1,64}$/);
    return url.split('=')[1];
  };
  const pressStart = async (token: string, chatId: number, username?: string) => {
    const count = sent.length;
    updates.push({
      update_id: nextUpdateId++,
      message: { text: `/start ${token}`, chat: { id: chatId, type: 'private' }, from: { username } },
    });
    await waitFor(() => sent.length > count);
  };
  const save = (telegramUsername: string | null, overrides = {}) =>
    resolvers.Mutation.setAlertChannel(
      null,
      { config: { channelType: 'TELEGRAM', telegramUsername, timeStart: '08:00', timeEnd: '20:00', enabled: true, ...overrides } },
      { uid: String(userId) }
    );
  const chatId = async (uid = userId) => (await alertChannelModel.getConfig(uid, 'TELEGRAM'))?.telegram_chat_id;

  it('links the chat and keeps saved channel settings', async () => {
    expect(await save('@typo')).toMatchObject({ telegramLinked: false });

    const bigChatId = 7000000001; // does not fit into 32 bits
    await pressStart(await createToken(), bigChatId, 'BeeKeeper');

    expect(await chatId()).toBe(bigChatId);
    expect(sent).toEqual([{ chat_id: bigChatId, text: expect.stringContaining('will now arrive') }]);
    expect(await resolvers.Query.alertChannels(null, null, { uid: String(userId) })).toMatchObject([
      { telegramUsername: '@BeeKeeper', telegramLinked: true, timeStart: '08:00', timeEnd: '20:00' },
    ]);
  });

  it('creates the channel when it was not saved before', async () => {
    await pressStart(await createToken(), 501);
    expect(await alertChannelModel.getConfig(userId, 'TELEGRAM')).toMatchObject({
      telegram_chat_id: 501, telegram_username: null, enabled: true, time_start: '09:00', time_end: '22:00',
    });
    // A Telegram account without a username stays linked after saving
    expect(await save('')).toMatchObject({ telegramLinked: true });
  });

  it('keeps the chat until the username changes', async () => {
    await pressStart(await createToken(), 502, 'BeeKeeper');

    expect(await save('@BeeKeeper', { enabled: false })).toMatchObject({ telegramLinked: true, enabled: false });
    expect(await save(' beekeeper ')).toMatchObject({ telegramLinked: true });
    expect(await chatId()).toBe(502);

    expect(await save('@someone_else')).toMatchObject({ telegramLinked: false });
    expect(await chatId()).toBeNull();
  });

  it('accepts a token only once', async () => {
    const token = await createToken();
    await pressStart(token, 503, 'owner');
    await pressStart(token, 666, 'thief');
    expect(await chatId()).toBe(503);
    expect(sent[1]).toMatchObject({ chat_id: 666, text: expect.stringContaining('no longer valid') });

    const contested = await createToken();
    const results = await Promise.all([1, 2].map((id) => telegramLinkModel.linkChat(contested, id, null)));
    expect(results.sort()).toEqual([false, true]);
  });

  it('rejects expired, replaced and unknown tokens', async () => {
    const replaced = await createToken();
    const expired = await createToken();
    await storage().query(sql`UPDATE telegram_link_token SET expires_at = NOW() - INTERVAL '1 second' WHERE user_id=${userId}`);

    for (const token of [replaced, expired, 'unknown']) await pressStart(token, 504, 'bee');
    expect(await chatId()).toBeUndefined();
  });

  it('does not store the token in plain text', async () => {
    const token = await createToken();
    const [row] = await storage().query(sql`SELECT token_hash FROM telegram_link_token WHERE user_id=${userId}`);
    expect(row.token_hash).not.toContain(token);
  });

  it('hides the bot token in network errors', async () => {
    const url = config.telegramApiUrl;
    config.telegramApiUrl = 'http://127.0.0.1:1';
    const error = await callTelegram('sendMessage', {}).catch((e) => e);
    config.telegramApiUrl = url;
    expect(error.message).toContain('<token>');
    expect(error.message).not.toContain(BOT_TOKEN);
  });
});
