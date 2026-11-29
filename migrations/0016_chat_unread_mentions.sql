-- Уведомления мессенджера.
--
-- 1) chat_read_state — докуда каждый участник дочитал общий чат.
--    Непрочитанные = сообщения с id > last_read_message_id и не его собственные.
-- 2) chat_message_mentions — кого пинганули через «@» в конкретном сообщении.

CREATE TABLE IF NOT EXISTS chat_read_state (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_read_message_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS chat_message_mentions (
  message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (message_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_chat_message_mentions_user
  ON chat_message_mentions(user_id ASC, message_id DESC);
