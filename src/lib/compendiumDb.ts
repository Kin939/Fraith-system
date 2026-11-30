/**
 * D1-хелперы компендиума (артефакты / расы / предыстории) и конструктора
 * персонажа. Только серверная часть — UI использует `compendium.ts` и
 * `characterBuild.ts`.
 */

import type {
  CompendiumCustomRow,
  CompendiumKind,
  CompendiumObtainedRow,
} from './compendium';
import { isCompendiumKind } from './compendium';
import {
  clampLevel,
  classesFromInput,
  normalizeBuild,
  normalizeChoices,
  totalLevel,
  type CharacterBuild,
  type CharacterBuildInput,
  type CharacterBuildSelection,
} from './characterBuild';
import type { PlayerId } from './types';

type TraitRow = { name: string; text: string };

interface CustomRowDb {
  id: number;
  kind: string;
  name: string;
  name_en: string;
  source: string;
  subtitle: string;
  description: string;
  traits_json: string;
  details_json: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseTraits(raw: string | null | undefined): TraitRow[] {
  const parsed = safeJson<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((item): item is TraitRow => Boolean(item) && typeof item === 'object')
    .map((item) => ({ name: String(item.name ?? ''), text: String(item.text ?? '') }))
    .filter((item) => item.name.length > 0);
}

function mapCustomRow(row: CustomRowDb): CompendiumCustomRow {
  return {
    id: row.id,
    kind: (isCompendiumKind(row.kind) ? row.kind : 'artifact') as CompendiumKind,
    name: row.name,
    nameEn: row.name_en,
    source: row.source,
    subtitle: row.subtitle,
    description: row.description,
    traits: parseTraits(row.traits_json),
    details: safeJson<Record<string, unknown>>(row.details_json, {}),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listCompendiumCustom(db: D1Database): Promise<CompendiumCustomRow[]> {
  const { results } = await db
    .prepare(`SELECT * FROM compendium_entries ORDER BY kind ASC, name COLLATE NOCASE ASC`)
    .all<CustomRowDb>();
  return results.map(mapCustomRow);
}

export async function listCompendiumObtained(db: D1Database): Promise<CompendiumObtainedRow[]> {
  const { results } = await db
    .prepare(`SELECT kind, entry_key, obtained, updated_at FROM compendium_obtained`)
    .all<{ kind: string; entry_key: string; obtained: number; updated_at: string }>();
  return results.map((row) => ({
    kind: (isCompendiumKind(row.kind) ? row.kind : 'artifact') as CompendiumKind,
    entryKey: row.entry_key,
    obtained: Number(row.obtained) === 1,
    updatedAt: row.updated_at,
  }));
}

export interface CompendiumEntryInput {
  kind: CompendiumKind;
  name: string;
  nameEn?: string;
  source?: string;
  subtitle?: string;
  description?: string;
  traits?: TraitRow[];
  details?: Record<string, unknown>;
}

function sanitizeTraits(raw: unknown): TraitRow[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      const obj = (item ?? {}) as { name?: unknown; text?: unknown };
      return { name: String(obj.name ?? '').trim(), text: String(obj.text ?? '').trim() };
    })
    .filter((item) => item.name.length > 0)
    .slice(0, 30);
}

export async function createCompendiumEntry(
  db: D1Database,
  input: CompendiumEntryInput,
  userId: number
): Promise<CompendiumCustomRow> {
  const res = await db
    .prepare(
      `INSERT INTO compendium_entries
         (kind, name, name_en, source, subtitle, description, traits_json, details_json, created_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
    )
    .bind(
      input.kind,
      input.name.trim(),
      (input.nameEn ?? '').trim(),
      (input.source ?? 'Homebrew').trim() || 'Homebrew',
      (input.subtitle ?? '').trim(),
      (input.description ?? '').trim(),
      JSON.stringify(sanitizeTraits(input.traits)),
      JSON.stringify(input.details ?? {}),
      userId
    )
    .run();
  const id = Number(res.meta.last_row_id);
  const row = await db
    .prepare(`SELECT * FROM compendium_entries WHERE id = ?`)
    .bind(id)
    .first<CustomRowDb>();
  if (!row) throw new Error('Не удалось создать запись');
  return mapCustomRow(row);
}

export async function updateCompendiumEntry(
  db: D1Database,
  id: number,
  input: Omit<CompendiumEntryInput, 'kind'>
): Promise<CompendiumCustomRow | null> {
  const existing = await db
    .prepare(`SELECT * FROM compendium_entries WHERE id = ?`)
    .bind(id)
    .first<CustomRowDb>();
  if (!existing) return null;

  await db
    .prepare(
      `UPDATE compendium_entries SET
         name = ?, name_en = ?, source = ?, subtitle = ?, description = ?,
         traits_json = ?, details_json = ?, updated_at = datetime('now')
       WHERE id = ?`
    )
    .bind(
      (input.name ?? existing.name).toString().trim() || existing.name,
      input.nameEn !== undefined ? input.nameEn.trim() : existing.name_en,
      input.source !== undefined ? input.source.trim() || 'Homebrew' : existing.source,
      input.subtitle !== undefined ? input.subtitle.trim() : existing.subtitle,
      input.description !== undefined ? input.description.trim() : existing.description,
      input.traits !== undefined ? JSON.stringify(sanitizeTraits(input.traits)) : existing.traits_json,
      input.details !== undefined ? JSON.stringify(input.details) : existing.details_json,
      id
    )
    .run();
  const row = await db
    .prepare(`SELECT * FROM compendium_entries WHERE id = ?`)
    .bind(id)
    .first<CustomRowDb>();
  return row ? mapCustomRow(row) : null;
}

export async function deleteCompendiumEntry(db: D1Database, id: number): Promise<boolean> {
  const res = await db.prepare(`DELETE FROM compendium_entries WHERE id = ?`).bind(id).run();
  return Number(res.meta.changes ?? 0) > 0;
}

/** Статус «получено» — пишет только Мастер. */
export async function setCompendiumObtained(
  db: D1Database,
  kind: CompendiumKind,
  entryKey: string,
  obtained: boolean,
  userId: number
): Promise<CompendiumObtainedRow> {
  await db
    .prepare(
      `INSERT INTO compendium_obtained (kind, entry_key, obtained, updated_by, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(kind, entry_key) DO UPDATE SET
         obtained = excluded.obtained,
         updated_by = excluded.updated_by,
         updated_at = datetime('now')`
    )
    .bind(kind, entryKey, obtained ? 1 : 0, userId)
    .run();
  const row = await db
    .prepare(
      `SELECT kind, entry_key, obtained, updated_at FROM compendium_obtained
       WHERE kind = ? AND entry_key = ?`
    )
    .bind(kind, entryKey)
    .first<{ kind: string; entry_key: string; obtained: number; updated_at: string }>();
  return {
    kind,
    entryKey,
    obtained: Number(row?.obtained ?? 0) === 1,
    updatedAt: row?.updated_at ?? new Date().toISOString(),
  };
}

/**
 * Кто из игроков что выбрал в конструкторе. Нужно вкладкам «Рассы» и
 * «Предыстории»: там вместо статуса «получено» показывается автор выбора.
 */
export async function listCharacterBuildSelections(
  db: D1Database
): Promise<CharacterBuildSelection[]> {
  const { results } = await db
    .prepare(
      `SELECT player_id, class_key, level, race_key, background_key
         FROM character_builds
        WHERE player_id IN (1, 2, 3)
        ORDER BY player_id ASC`
    )
    .all<{
      player_id: number;
      class_key: string | null;
      level: number;
      race_key: string | null;
      background_key: string | null;
    }>();
  return results.map((row) => ({
    playerId: row.player_id as PlayerId,
    classKey: row.class_key,
    level: Number(row.level ?? 1),
    raceKey: row.race_key,
    backgroundKey: row.background_key,
  }));
}

/* ------------------------------------------------------------- конструктор */

interface BuildRowDb {
  player_id: number;
  class_key: string | null;
  subclass_key: string | null;
  level: number;
  race_key: string | null;
  background_key: string | null;
  classes_json?: string | null;
  choices_json: string;
  updated_by: number | null;
  updated_at: string;
}

function mapBuildRow(row: BuildRowDb | null, playerId: number): CharacterBuild {
  // `classes_json` появился позже плоских колонок: старые записи и отсутствующая
  // колонка нормализуются в один класс через normalizeBuild.
  return normalizeBuild(
    {
      classes: safeJson<unknown>(row?.classes_json ?? null, null),
      classKey: row?.class_key ?? null,
      subclassKey: row?.subclass_key ?? null,
      level: Number(row?.level ?? 1),
      raceKey: row?.race_key ?? null,
      backgroundKey: row?.background_key ?? null,
      choices: safeJson<unknown>(row?.choices_json, {}),
      updatedBy: row?.updated_by ?? null,
      updatedAt: row?.updated_at ?? null,
    },
    playerId as PlayerId
  );
}

export async function getCharacterBuild(db: D1Database, playerId: number): Promise<CharacterBuild> {
  const row = await db
    .prepare(`SELECT * FROM character_builds WHERE player_id = ?`)
    .bind(playerId)
    .first<BuildRowDb>();
  return mapBuildRow(row ?? null, playerId);
}

export async function saveCharacterBuild(
  db: D1Database,
  playerId: number,
  input: CharacterBuildInput,
  userId: number
): Promise<CharacterBuild> {
  const classes = classesFromInput(input);
  const level = clampLevel(totalLevel(classes));
  const choices = normalizeChoices(input.choices);
  const save = (withClasses: boolean) =>
    db
    .prepare(
      withClasses
        ? `INSERT INTO character_builds
             (player_id, class_key, subclass_key, level, race_key, background_key, classes_json, choices_json, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(player_id) DO UPDATE SET
             class_key = excluded.class_key,
             subclass_key = excluded.subclass_key,
             level = excluded.level,
             race_key = excluded.race_key,
             background_key = excluded.background_key,
             classes_json = excluded.classes_json,
             choices_json = excluded.choices_json,
             updated_by = excluded.updated_by,
             updated_at = datetime('now')`
        : `INSERT INTO character_builds
             (player_id, class_key, subclass_key, level, race_key, background_key, choices_json, updated_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(player_id) DO UPDATE SET
             class_key = excluded.class_key,
             subclass_key = excluded.subclass_key,
             level = excluded.level,
             race_key = excluded.race_key,
             background_key = excluded.background_key,
             choices_json = excluded.choices_json,
             updated_by = excluded.updated_by,
             updated_at = datetime('now')`
    )
    .bind(
      ...(withClasses
        ? [
            playerId,
            classes[0]?.classKey ?? null,
            classes[0]?.subclassKey ?? null,
            level,
            input.raceKey ?? null,
            input.backgroundKey ?? null,
            JSON.stringify(classes),
            JSON.stringify(choices),
            userId,
          ]
        : [
            playerId,
            classes[0]?.classKey ?? null,
            classes[0]?.subclassKey ?? null,
            level,
            input.raceKey ?? null,
            input.backgroundKey ?? null,
            JSON.stringify(choices),
            userId,
          ])
    )
    .run();

  try {
    await save(true);
  } catch (err) {
    // Старая база без `classes_json` (колонка добавляется в bootstrap при
    // старте): сохраняем хотя бы плоские поля, чтобы не терять билд.
    const message = err instanceof Error ? err.message : String(err);
    if (!message.includes('classes_json')) throw err;
    console.warn('[build] classes_json недоступен, пишем только плоские поля');
    await save(false);
  }
  return getCharacterBuild(db, playerId);
}
