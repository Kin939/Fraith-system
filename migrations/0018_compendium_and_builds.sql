-- Компендиум кампании: артефакты, расы, предыстории и конструктор персонажа.
--
-- 1) compendium_entries — записи, созданные Мастером (домашние артефакты,
--    расы и предыстории). kind: artifact | race | background.
-- 2) compendium_obtained — статус «получено / не получено» для любой записи.
--    Ключ: `static:<key>` для справочника dnd.su, `custom:<id>` для записи Мастера.
--    Менять статус может только Мастер (проверяется в API).
-- 3) character_builds — конструктор персонажа: класс, подкласс, уровень, раса,
--    предыстория и выбранные опции (боевые стили, приёмы, возывания и т.п.).

CREATE TABLE IF NOT EXISTS compendium_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('artifact', 'race', 'background')),
  name TEXT NOT NULL,
  name_en TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'Homebrew',
  subtitle TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  traits_json TEXT NOT NULL DEFAULT '[]',
  details_json TEXT NOT NULL DEFAULT '{}',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_compendium_entries_kind
  ON compendium_entries(kind ASC, name COLLATE NOCASE ASC);

CREATE TABLE IF NOT EXISTS compendium_obtained (
  kind TEXT NOT NULL,
  entry_key TEXT NOT NULL,
  obtained INTEGER NOT NULL DEFAULT 0,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (kind, entry_key)
);

CREATE TABLE IF NOT EXISTS character_builds (
  player_id INTEGER PRIMARY KEY,
  class_key TEXT,
  subclass_key TEXT,
  level INTEGER NOT NULL DEFAULT 1,
  race_key TEXT,
  background_key TEXT,
  choices_json TEXT NOT NULL DEFAULT '{}',
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
