import { sql, storage } from "../storage";

export const alertChannelModel = {
  async getAll(user_id) {
    const rows = await storage().query(
      sql`SELECT id, channel_type, phone_number, email, telegram_username, telegram_chat_id, time_start, time_end, timezone, enabled 
          FROM alert_channel_config 
          WHERE user_id=${user_id}`
    );
    return rows;
  },

  async getConfig(user_id, channel_type) {
    const rows = await storage().query(
      sql`SELECT id, channel_type, phone_number, email, telegram_username, telegram_chat_id, time_start, time_end, timezone, enabled 
          FROM alert_channel_config 
          WHERE user_id=${user_id} AND channel_type=${channel_type}`
    );
    return rows[0] || null;
  },

  /** The linked Telegram chat is kept until the username changes. Chats are linked in telegramLinkModel.
   * The saved time zone is kept when a client does not send one. */
  async setConfig(user_id, { channel_type, phone_number, email, telegram_username, time_start, time_end, timezone = null, enabled }) {
    await storage().query(sql`
      INSERT INTO alert_channel_config (user_id, channel_type, phone_number, email, telegram_username, time_start, time_end, timezone, enabled)
      VALUES (${user_id}, ${channel_type}, ${phone_number}, ${email}, ${telegram_username}, ${time_start}, ${time_end}, ${timezone}, ${enabled})
      ON CONFLICT (user_id, channel_type) DO UPDATE SET
        phone_number=EXCLUDED.phone_number,
        email=EXCLUDED.email,
        telegram_username=EXCLUDED.telegram_username,
        telegram_chat_id=CASE
          WHEN LOWER(LTRIM(COALESCE(alert_channel_config.telegram_username, ''), '@')) = LOWER(LTRIM(COALESCE(EXCLUDED.telegram_username, ''), '@'))
          THEN alert_channel_config.telegram_chat_id
        END,
        time_start=EXCLUDED.time_start,
        time_end=EXCLUDED.time_end,
        timezone=COALESCE(EXCLUDED.timezone, alert_channel_config.timezone),
        enabled=EXCLUDED.enabled
    `);
    return this.getConfig(user_id, channel_type);
  },

  async deleteConfig(user_id, channel_type) {
    await storage().query(
      sql`DELETE FROM alert_channel_config WHERE user_id=${user_id} AND channel_type=${channel_type}`
    );
    return true;
  },
}; 
