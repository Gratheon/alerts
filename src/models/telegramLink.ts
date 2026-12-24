import { createHash, randomBytes } from "crypto";
import { sql, storage } from "../storage";

export const LINK_TTL_MINUTES = 15;

// Only the hash is stored, so a database leak does not expose usable links
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const telegramLinkModel = {
  /** Creates a one-time token. Telegram allows up to 64 characters of A-Z, a-z, 0-9, _ and - in a deep link. */
  async createToken(user_id): Promise<{ token: string; expiresAt: Date }> {
    const token = randomBytes(32).toString("hex");
    const [row] = await storage().query(sql`
      INSERT INTO telegram_link_token (user_id, token_hash, expires_at)
      VALUES (${user_id}, ${hashToken(token)}, NOW() + ${LINK_TTL_MINUTES} * INTERVAL '1 minute')
      ON CONFLICT (user_id) DO UPDATE SET token_hash=EXCLUDED.token_hash, expires_at=EXCLUDED.expires_at
      RETURNING expires_at
    `);
    return { token, expiresAt: row.expires_at };
  },

  /**
   * Spends the token and links the chat to its owner in one statement, so a token cannot be used twice.
   * @returns false if the token is unknown, used or expired
   */
  async linkChat(token: string, chat_id: number, username: string | null): Promise<boolean> {
    // The time window of a new channel matches the defaults that web-app shows
    const rows = await storage().query(sql`
      WITH link AS (
        DELETE FROM telegram_link_token
        WHERE token_hash=${hashToken(token)} AND expires_at > NOW()
        RETURNING user_id
      )
      INSERT INTO alert_channel_config (user_id, channel_type, telegram_username, telegram_chat_id, time_start, time_end, enabled)
      SELECT user_id, 'TELEGRAM', ${username ? `@${username}` : null}::varchar, ${chat_id}::bigint, '09:00', '22:00', TRUE FROM link
      ON CONFLICT (user_id, channel_type) DO UPDATE SET
        telegram_username=EXCLUDED.telegram_username,
        telegram_chat_id=EXCLUDED.telegram_chat_id
      RETURNING user_id
    `);
    return rows.length > 0;
  },
};
