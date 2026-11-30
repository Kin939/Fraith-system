/**
 * Загрузка статических справочников конструктора: артефакты, расы,
 * предыстории и классы (особенности по уровням, подклассы, пулы опций).
 *
 * Данные лежат в `public/data/compendium/*.json` и подтягиваются через
 * `fetchStaticJsonWithFallback` — так же, как остальные справочники dnd.su.
 */

import { fetchStaticJsonWithFallback } from './cdnAssets';
import {
  staticEntryKey,
  type CompendiumEntry,
  type CompendiumKind,
  type CompendiumCustomRow,
  type CompendiumObtainedRow,
} from './compendium';

/** Сырая запись статического JSON. */
export interface CompendiumStaticEntry {
  key: string;
  name: string;
  nameEn?: string;
  source?: string;
  subtitle?: string;
  description?: string;
  traits?: Array<{ name: string; text: string }>;
  details?: Record<string, unknown>;
  image?: string;
}

const FILE_BY_KIND: Record<CompendiumKind, string> = {
  artifact: '/data/compendium/artifacts.json',
  race: '/data/compendium/races.json',
  background: '/data/compendium/backgrounds.json',
};

const ERROR_BY_KIND: Record<CompendiumKind, string> = {
  artifact: 'Не удалось загрузить артефакты',
  race: 'Не удалось загрузить расы',
  background: 'Не удалось загрузить предыстории',
};

const staticCache = new Map<CompendiumKind, Promise<CompendiumEntry[]>>();

function toEntry(kind: CompendiumKind, raw: CompendiumStaticEntry): CompendiumEntry {
  return {
    key: staticEntryKey(raw.key),
    id: null,
    isCustom: false,
    name: raw.name,
    nameEn: raw.nameEn ?? '',
    source: raw.source ?? '',
    subtitle: raw.subtitle ?? '',
    description: raw.description ?? '',
    traits: Array.isArray(raw.traits) ? raw.traits : [],
    image: raw.image ?? '',
    details: raw.details ?? {},
    obtained: false,
    obtainedAt: null,
  };
}

/** Статические записи вида (кэшируются на время сессии). */
export function loadStaticCompendium(kind: CompendiumKind): Promise<CompendiumEntry[]> {
  const cached = staticCache.get(kind);
  if (cached) return cached;
  const promise = fetchStaticJsonWithFallback<CompendiumStaticEntry[]>(
    FILE_BY_KIND[kind],
    ERROR_BY_KIND[kind]
  )
    .then((rows) => rows.map((row) => toEntry(kind, row)))
    .catch((err) => {
      staticCache.delete(kind);
      throw err;
    });
  staticCache.set(kind, promise);
  return promise;
}

/** Записи Мастера + статусы «получено» для одного вида. */
export function filterCompendiumResponse(
  response: { custom: CompendiumCustomRow[]; obtained: CompendiumObtainedRow[] },
  kind: CompendiumKind
): { custom: CompendiumCustomRow[]; obtained: CompendiumObtainedRow[] } {
  return {
    custom: response.custom.filter((row) => row.kind === kind),
    obtained: response.obtained.filter((row) => row.kind === kind),
  };
}

/* ------------------------------------------------------------------ классы */

export interface ClassFeatureChoice {
  /** Идентификатор пула опций в `ClassCompendium.pools`. */
  pool: string;
  /** Сколько опций выбирается. */
  count: number;
  label: string;
}

export interface ClassFeature {
  level: number;
  name: string;
  text: string;
  choice?: ClassFeatureChoice;
}

export interface SubclassData {
  key: string;
  name: string;
  nameEn: string;
  description: string;
  features: ClassFeature[];
}

export interface ClassSkillChoice {
  count: number;
  from: string[];
}

export interface ClassSpellcasting {
  ability: string;
  type: string;
  note: string;
}

export interface ClassData {
  key: string;
  name: string;
  nameEn: string;
  source: string;
  hitDie: number;
  primary: string[];
  saves: string[];
  armor: string;
  weapons: string;
  tools: string;
  skills: ClassSkillChoice;
  spellcasting: ClassSpellcasting | null;
  subclassLevel: number;
  subclassTitle: string;
  resources: Array<{ name: string; text: string }>;
  features: ClassFeature[];
  subclasses: SubclassData[];
}

export interface ClassPoolOption {
  key: string;
  name: string;
  text: string;
}

export interface ClassCompendium {
  version: number;
  pools: Record<string, ClassPoolOption[]>;
  classes: ClassData[];
}

let classCompendiumPromise: Promise<ClassCompendium> | null = null;

/** Полный справочник классов (кэшируется). */
export function loadClassCompendium(): Promise<ClassCompendium> {
  if (!classCompendiumPromise) {
    classCompendiumPromise = fetchStaticJsonWithFallback<ClassCompendium>(
      '/data/compendium/classes.json',
      'Не удалось загрузить классы'
    ).catch((err) => {
      classCompendiumPromise = null;
      throw err;
    });
  }
  return classCompendiumPromise;
}

export function findClass(compendium: ClassCompendium | null, key: string | null): ClassData | null {
  if (!compendium || !key) return null;
  return compendium.classes.find((cls) => cls.key === key) ?? null;
}

export function findSubclass(cls: ClassData | null, key: string | null): SubclassData | null {
  if (!cls || !key) return null;
  return cls.subclasses.find((sc) => sc.key === key) ?? null;
}

export function poolOptions(
  compendium: ClassCompendium | null,
  poolId: string | undefined
): ClassPoolOption[] {
  if (!compendium || !poolId) return [];
  return compendium.pools[poolId] ?? [];
}

/** Особенности класса, доступные на указанном уровне (включая подкласс). */
export function buildFeatures(
  cls: ClassData,
  subclass: SubclassData | null,
  level: number
): Array<ClassFeature & { source: 'class' | 'subclass'; className: string; subclassName?: string }> {
  const own = cls.features
    .filter((feature) => feature.level <= level)
    .map((feature) => ({ ...feature, source: 'class' as const, className: cls.name }));
  const sub = (subclass?.features ?? [])
    .filter((feature) => feature.level <= level)
    .map((feature) => ({
      ...feature,
      source: 'subclass' as const,
      className: cls.name,
      subclassName: subclass?.name,
    }));
  return [...own, ...sub].sort((a, b) => a.level - b.level || a.name.localeCompare(b.name, 'ru'));
}

/** Бонус мастерства по уровню персонажа. */
export function proficiencyBonus(level: number): number {
  const clamped = Math.max(1, Math.min(20, Math.round(level)));
  return 2 + Math.floor((clamped - 1) / 4);
}
