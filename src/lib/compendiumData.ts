/**
 * Загрузка статических справочников конструктора: артефакты, расы,
 * предыстории и классы (особенности по уровням, подклассы, пулы опций).
 *
 * Данные лежат в `public/data/compendium/*.json` и подтягиваются через
 * `fetchStaticJsonWithFallback` — так же, как остальные справочники dnd.su.
 */

import { fetchStaticJsonWithFallback } from './cdnAssets';
import { DND_HOMEBREW_CLASSES_META } from './lss';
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
  /** Опциональное умение (Tasha): берётся по желанию игрока. */
  optional?: boolean;
  /** Названия умений, которые эта опция заменяет. */
  replaces?: string[];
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
  /** Опциональные умения класса (даются Мастером, берутся по желанию). */
  optionals?: ClassFeature[];
  subclasses: SubclassData[];
  /** Класс с dnd.su из раздела Homebrew (не из официальных книг). */
  homebrew?: boolean;
  /** Ссылка на страницу класса на dnd.su. */
  url?: string;
  /** Идентификатор страницы dnd.su — по нему подтягиваются названия архетипов. */
  dndsuId?: number;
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

const SUBCLASS_TITLE_RE = /орден|традици|архетип|специализац|путь|домен|круг|школ|течени|тайное|братств|коллег|культ|мастерств|трин|созвезд|астеризм|тотем|дисциплин|академи/i;

/**
 * Дополняем homebrew-класс списком архетипов.
 *
 * Краулер вытаскивает из разметки dnd.su особенности класса и часть архетипов,
 * но вёрстка у разных авторов разная — поэтому недостающие названия архетипов
 * берём из проверенного справочника LSS (`DND_HOMEBREW_CLASSES_META`).
 */
function enrichHomebrewClasses(classes: ClassData[]): ClassData[] {
  const metaById = new Map(DND_HOMEBREW_CLASSES_META.map((meta) => [meta.id, meta]));
  return classes.map((cls) => {
    const meta = cls.dndsuId ? metaById.get(Number(cls.dndsuId)) : undefined;
    if (!meta) return { ...cls, homebrew: true };
    const crawled = cls.subclasses ?? [];
    const known = new Set(crawled.map((item) => item.name.toLowerCase()));
    const extra = meta.archetypes
      .filter((name) => !known.has(name.toLowerCase()))
      .map((name, index) => ({
        key: `${cls.key}-arch-${index + 1}`,
        name,
        nameEn: '',
        description: '',
        features: [],
      }));
    const subclassTitle = SUBCLASS_TITLE_RE.test(cls.subclassTitle ?? '')
      ? cls.subclassTitle
      : 'Архетип';
    return {
      ...cls,
      homebrew: true,
      source: cls.source && cls.source !== 'Homebrew' ? cls.source : meta.source,
      url: cls.url || meta.url,
      subclassTitle,
      subclasses: [...crawled, ...extra],
    };
  });
}

/** Homebrew-классы с dnd.su (файл может отсутствовать — тогда пусто). */
async function loadHomebrewClasses(): Promise<ClassData[]> {
  try {
    const data = await fetchStaticJsonWithFallback<{ version: number; classes: ClassData[] }>(
      '/data/compendium/homebrew-classes.json',
      'Не удалось загрузить homebrew-классы'
    );
    return enrichHomebrewClasses(data.classes ?? []);
  } catch {
    return [];
  }
}

/** Полный справочник классов: официальные книги + homebrew с dnd.su. */
/** Опциональные умения классов: { класс: [особенности] }. */
export interface ClassOptionalsFile {
  version: number;
  classes: Record<string, ClassFeature[]>;
}

export async function loadClassOptionals(): Promise<Record<string, ClassFeature[]>> {
  try {
    const payload = await fetchStaticJsonWithFallback<ClassOptionalsFile>(
      '/data/compendium/class-optionals.json',
      'Не удалось загрузить опциональные умения'
    );
    return payload?.classes ?? {};
  } catch {
    // Файла может ещё не быть — это не ошибка: опциональные умения необязательны.
    return {};
  }
}

function withOptionals(classes: ClassData[], optionals: Record<string, ClassFeature[]>): ClassData[] {
  return classes.map((cls) => {
    const extra = optionals[cls.key];
    if (!extra || extra.length === 0) return cls;
    const known = new Set((cls.features ?? []).map((feature) => feature.name.toLowerCase()));
    const list = extra
      .filter((feature) => !known.has(feature.name.toLowerCase()))
      .map((feature) => ({ ...feature, optional: true }));
    return list.length > 0 ? { ...cls, optionals: list } : cls;
  });
}

export function loadClassCompendium(): Promise<ClassCompendium> {
  if (!classCompendiumPromise) {
    classCompendiumPromise = Promise.all([
      fetchStaticJsonWithFallback<ClassCompendium>(
        '/data/compendium/classes.json',
        'Не удалось загрузить классы'
      ),
      loadHomebrewClasses(),
      loadClassOptionals(),
    ])
      .then(([official, homebrew, optionals]) => ({
        ...official,
        classes: withOptionals([...official.classes, ...homebrew], optionals),
      }))
      .catch((err) => {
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
