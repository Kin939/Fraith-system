-- Мультикласс в конструкторе персонажа.
-- `classes_json` — список классов вида
--   [{"classKey":"fighter","subclassKey":"champion","level":5}, …]
-- Плоские class_key/subclass_key/level остались ради листа LSS и старых
-- потребителей: там лежит первый класс и суммарный уровень.

ALTER TABLE character_builds ADD COLUMN classes_json TEXT NOT NULL DEFAULT '[]';
