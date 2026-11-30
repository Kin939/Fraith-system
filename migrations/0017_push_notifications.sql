-- Web Push уведомления (упоминания в мессенджере и задел под бой/квесты).
--
-- 1) push_subscriptions — подписки браузеров. endpoint уникален: одно устройство
--    = одна строка, повторная подписка обновляет ключи (ON CONFLICT DO UPDATE).
-- 2) notification_preferences — персональные тумблеры. Записи может не быть:
--    отсутствие строки трактуется как «всё включено» (default-on).

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_push_subs_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  web_push_enabled INTEGER NOT NULL DEFAULT 1,
  mention_notifications INTEGER NOT NULL DEFAULT 1,
  turn_notifications INTEGER NOT NULL DEFAULT 1,
  quest_notifications INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
