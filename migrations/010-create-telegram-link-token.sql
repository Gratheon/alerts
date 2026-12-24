CREATE TABLE IF NOT EXISTS telegram_link_token (
  user_id INTEGER PRIMARY KEY, -- a new link replaces the previous one
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL
);
