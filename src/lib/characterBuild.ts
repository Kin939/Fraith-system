/**
 * Конструктор персонажа: класс, подкласс, уровень, раса, предыстория и
 * выбранные опции (боевые стили, приёмы, возывания, инфузии и т.п.).
 *
 * Хранится отдельно от профиля LSS (`character_builds`) и не ломает лист:
 * на листе появляется блок «Класс», собранный из этих данных.
 */

import type { PlayerId } from './types';

/** Один класс персонажа: основа мультикласса. */
export interface BuildClass {
  classKey: string;
  subclassKey: string | null;
  level: number;
}

export interface CharacterBuild {
  playerId: PlayerId;
  /** Классы персонажа: первый — основной, остальные добавлены мультиклассом. */
  classes: BuildClass[];
  /** Проекция `classes[0]` — для листа и старых потребителей. */
  classKey: string | null;
  subclassKey: string | null;
  /** Суммарный уровень персонажа по всем классам. */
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
/** Сколько классов можно взять: основной + три мультикласса. */
export const MAX_CLASSES = 4;

export function emptyBuild(playerId: PlayerId): CharacterBuild {
  return {
    playerId,
    classes: [],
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

/** Список классов из произвольного JSON: чистим, дедуп, ограничиваем. */
export function normalizeClasses(raw: unknown): BuildClass[] {
  if (!Array.isArray(raw)) return [];
  const out: BuildClass[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Partial<BuildClass>;
    const classKey = normalizeKey(entry.classKey);
    if (!classKey) continue;
    if (out.some((row) => row.classKey === classKey)) continue;
    out.push({
      classKey,
      subclassKey: normalizeKey(entry.subclassKey),
      level: clampLevel(Number(entry.level ?? MIN_LEVEL)),
    });
    if (out.length >= MAX_CLASSES) break;
  }
  return out;
}

/** Классы из входа API: новый список либо старые плоские поля. */
export function classesFromInput(input: {
  classes?: unknown;
  classKey?: string | null;
  subclassKey?: string | null;
  level?: number;
}): BuildClass[] {
  const list = normalizeClasses(input.classes);
  if (list.length > 0) return list;
  const classKey = normalizeKey(input.classKey);
  if (!classKey) return [];
  return [
    {
      classKey,
      subclassKey: normalizeKey(input.subclassKey),
      level: clampLevel(Number(input.level ?? MIN_LEVEL)),
    },
  ];
}

/** Суммарный уровень персонажа (для бонуса мастерства и листа). */
export function totalLevel(classes: BuildClass[]): number {
  if (classes.length === 0) return MIN_LEVEL;
  const sum = classes.reduce((acc, row) => acc + clampLevel(row.level), 0);
  return Math.max(MIN_LEVEL, Math.min(MAX_LEVEL, sum));
}

/** Собирает билд с новым списком классов и синхронными проекциями. */
export function withClasses(build: CharacterBuild, classes: BuildClass[]): CharacterBuild {
  const next = normalizeClasses(classes);
  return {
    ...build,
    classes: next,
    classKey: next[0]?.classKey ?? null,
    subclassKey: next[0]?.subclassKey ?? null,
    level: totalLevel(next),
  };
}

/** Сколько уровней ещё можно отдать другим классам. */
export function remainingLevels(classes: BuildClass[], exceptIndex: number): number {
  const used = classes.reduce(
    (acc, row, index) => (index === exceptIndex ? acc : acc + clampLevel(row.level)),
    0
  );
  return Math.max(1, MAX_LEVEL - used);
}

/** Человекочитаемая запись классов: «Воин 5 / Плут 2». */
export function describeClasses(
  classes: BuildClass[],
  nameOf: (classKey: string) => string | null
): string {
  return classes
    .map((row) => {
      const name = nameOf(row.classKey) ?? row.classKey;
      return `${name} ${clampLevel(row.level)}`;
    })
    .join(' / ');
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
  // Старые записи хранят один класс в плоских полях — переносим их в список.
  const classes = classesFromInput(source);
  return {
    playerId,
    classes,
    classKey: classes[0]?.classKey ?? null,
    subclassKey: classes[0]?.subclassKey ?? null,
    level: totalLevel(classes),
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
  return Boolean(build.classes.length > 0 || build.raceKey || build.backgroundKey);
}

/** Черновик для сохранения: без служебных полей. */
export interface CharacterBuildInput {
  classes: BuildClass[];
  classKey: string | null;
  subclassKey: string | null;
  level: number;
  raceKey: string | null;
  backgroundKey: string | null;
  choices: Record<string, string[]>;
}

export function toBuildInput(build: CharacterBuild): CharacterBuildInput {
  const classes = normalizeClasses(build.classes);
  return {
    classes,
    classKey: classes[0]?.classKey ?? null,
    subclassKey: classes[0]?.subclassKey ?? null,
    level: totalLevel(classes),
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
