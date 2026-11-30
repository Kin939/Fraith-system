/**
 * Конструктор персонажа: класс, подкласс, уровень, раса, предыстория и
 * выбранные опции (боевые стили, приёмы, возывания, инфузии и т.п.).
 *
 * Хранится отдельно от профиля LSS (`character_builds`) и не ломает лист:
 * на листе появляется блок «Класс», собранный из этих данных.
 */

import type { PlayerId } from './types';

export interface CharacterBuild {
  playerId: PlayerId;
  classKey: string | null;
  subclassKey: string | null;
  level: number;
  raceKey: string | null;
  backgroundKey: string | null;
  /** Ключ опции: `<featureName>|<pool>` → выбранные option key. */
  choices: Record<string, string[]>;
  updatedBy: number | null;
  updatedAt: string | null;
}

export const MIN_LEVEL = 1;
export const MAX_LEVEL = 20;

export function emptyBuild(playerId: PlayerId): CharacterBuild {
  return {
    playerId,
    classKey: null,
    subclassKey: null,
    level: 1,
    raceKey: null,
    backgroundKey: null,
    choices: {},
    updatedBy: null,
    updatedAt: null,
  };
}

export function clampLevel(level: number): number {
  if (!Number.isFinite(level)) return MIN_LEVEL;
  return Math.max(MIN_LEVEL, Math.min(MAX_LEVEL, Math.trunc(level)));
}

/** Ключ выбора для особенности с пулом опций. */
export function choiceKey(featureName: string, pool: string): string {
  return `${featureName}|${pool}`;
}

export function normalizeChoices(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || key.length > 200) continue;
    if (!Array.isArray(value)) continue;
    const list = value
      .filter((item): item is string => typeof item === 'string' && item.length > 0 && item.length <= 80)
      .slice(0, 12);
    if (list.length > 0) out[key] = Array.from(new Set(list));
  }
  return out;
}

function normalizeKey(value: unknown, maxLen = 60): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return null;
  return trimmed;
}

export function normalizeBuild(raw: unknown, playerId: PlayerId): CharacterBuild {
  const source = (raw ?? {}) as Partial<CharacterBuild>;
  const level = clampLevel(Number(source.level ?? MIN_LEVEL));
  return {
    playerId,
    classKey: normalizeKey(source.classKey),
    subclassKey: normalizeKey(source.subclassKey),
    level,
    raceKey: normalizeKey(source.raceKey),
    backgroundKey: normalizeKey(source.backgroundKey),
    choices: normalizeChoices(source.choices),
    updatedBy: typeof source.updatedBy === 'number' ? source.updatedBy : null,
    updatedAt: typeof source.updatedAt === 'string' ? source.updatedAt : null,
  };
}

/**
 * Кто из игроков выбрал расу/предысторию — для вкладок «Рассы» и
 * «Предыстории»: вместо «получено» там показывается автор выбора.
 */
export interface CharacterBuildSelection {
  playerId: PlayerId;
  classKey: string | null;
  level: number;
  raceKey: string | null;
  backgroundKey: string | null;
}

export function buildHasContent(build: CharacterBuild): boolean {
  return Boolean(build.classKey || build.raceKey || build.backgroundKey);
}

/** Черновик для сохранения: без служебных полей. */
export interface CharacterBuildInput {
  classKey: string | null;
  subclassKey: string | null;
  level: number;
  raceKey: string | null;
  backgroundKey: string | null;
  choices: Record<string, string[]>;
}

export function toBuildInput(build: CharacterBuild): CharacterBuildInput {
  return {
    classKey: build.classKey,
    subclassKey: build.subclassKey,
    level: clampLevel(build.level),
    raceKey: build.raceKey,
    backgroundKey: build.backgroundKey,
    choices: normalizeChoices(build.choices),
  };
}

/** Сводка для листа: строки блока «Класс». */
export interface SheetSummaryLine {
  label: string;
  value: string;
}

export function summarizeBuildForSheet(
  build: CharacterBuild,
  className: string | null,
  subclassName: string | null,
  raceName: string | null,
  backgroundName: string | null
): SheetSummaryLine[] {
  const lines: SheetSummaryLine[] = [];
  if (className) lines.push({ label: 'Класс', value: className });
  if (subclassName) lines.push({ label: 'Подкласс', value: subclassName });
  if (raceName) lines.push({ label: 'Раса', value: raceName });
  if (backgroundName) lines.push({ label: 'Предыстория', value: backgroundName });
  lines.push({ label: 'Уровень', value: String(build.level) });
  return lines;
}
