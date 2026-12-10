/**
 * Компендиум кампании: артефакты, расы и предыстории.
 *
 * Две части:
 *  1) статический контент из `public/data/compendium/*.json` (материалы dnd.su,
 *     подтягиваются с CDN-зеркала как и остальные справочники);
 *  2) записи, созданные Мастером в приложении (таблица compendium_entries).
 *
 * Статус «получено / не получено» хранится отдельно (compendium_obtained) и
 * меняется только Мастером. Ключ записи: `static:<key>` либо `custom:<id>`.
 */

import type { CharacterBuildSelection } from './characterBuild';

export type CompendiumKind = 'artifact' | 'race' | 'background';

export const COMPENDIUM_KINDS: CompendiumKind[] = ['artifact', 'race', 'background'];

export function isCompendiumKind(value: string): value is CompendiumKind {
  return (COMPENDIUM_KINDS as string[]).includes(value);
}

/** Общая форма записи: поля, которые есть у любого вида. */
export interface CompendiumEntry {
  /** Уникальный ключ: `static:elf` или `custom:12`. */
  key: string;
  id: number | null;
  isCustom: boolean;
  name: string;
  nameEn: string;
  source: string;
  /** Короткая строка-подпись: редкость артефакта, размер расы, навыки предыстории. */
  subtitle: string;
  /** Основной текст (markdown-подобный, с абзацами через пустую строку). */
  description: string;
  /** Список особенностей/свойств: имя + текст. */
  traits: Array<{ name: string; text: string }>;
  /** Путь к картинке на dnd.su (`/gallery/articles/…`) или пустая строка. */
  image?: string;
  /** Дополнительные поля вида (JSON), отображаются в карточке. */
  details: Record<string, unknown>;
  obtained: boolean;
  obtainedAt: string | null;
}

export interface CompendiumCustomRow {
  id: number;
  kind: CompendiumKind;
  name: string;
  nameEn: string;
  source: string;
  subtitle: string;
  description: string;
  traits: Array<{ name: string; text: string }>;
  details: Record<string, unknown>;
  createdBy: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CompendiumObtainedRow {
  kind: CompendiumKind;
  entryKey: string;
  obtained: boolean;
  updatedAt: string;
}

export interface CompendiumResponse {
  custom: CompendiumCustomRow[];
  obtained: CompendiumObtainedRow[];
  /** Кто выбрал расу/предысторию в конструкторе персонажа (рассы и предыстории). */
  builds?: CharacterBuildSelection[];
}

/** Метаданные вида: подписи и оформление (без иконок — их выбирает компонент). */
export const COMPENDIUM_META: Record<
  CompendiumKind,
  {
    title: string;
    plural: string;
    newLabel: string;
    searchPlaceholder: string;
    emptyText: string;
    /** Поле подписи у записи: «редкость», «размер», «навыки». */
    subtitleLabel: string;
    wikiBase: string;
  }
> = {
  artifact: {
    title: 'Магические предметы',
    plural: 'предметов',
    newLabel: 'Новый предмет',
    searchPlaceholder: 'Поиск предмета…',
    emptyText: 'Предметов пока нет — Мастер может добавить свои.',
    subtitleLabel: 'Редкость',
    wikiBase: 'https://dnd.su/items/',
  },
  race: {
    title: 'Рассы',
    plural: 'расс',
    newLabel: 'Новая раса',
    searchPlaceholder: 'Поиск расы…',
    emptyText: 'Расс пока нет — Мастер может добавить свои.',
    subtitleLabel: 'Размер',
    wikiBase: 'https://dnd.su/races/',
  },
  background: {
    title: 'Предыстории',
    plural: 'предысторий',
    newLabel: 'Новая предыстория',
    searchPlaceholder: 'Поиск предыстории…',
    emptyText: 'Предысторий пока нет — Мастер может добавить свои.',
    subtitleLabel: 'Навыки',
    wikiBase: 'https://dnd.su/backgrounds/',
  },
};

/** Цветовое оформление редкости: текст, рамка, фон и точка-маркер. */
export interface RarityTone {
  /** Каноническая подпись редкости. */
  label: string;
  color: string;
  borderColor: string;
  backgroundColor: string;
}

const RARITY_TONES: Array<{ match: RegExp; tone: Omit<RarityTone, 'label'>; label: string }> = [
  {
    match: /артефакт|artifact/i,
    label: 'Артефакт',
    tone: { color: '#f5c451', borderColor: 'rgba(245, 196, 81, 0.55)', backgroundColor: 'rgba(245, 196, 81, 0.14)' },
  },
  {
    match: /легендарн|legendary/i,
    label: 'Легендарный',
    tone: { color: '#f08f4a', borderColor: 'rgba(240, 143, 74, 0.55)', backgroundColor: 'rgba(240, 143, 74, 0.14)' },
  },
  {
    match: /очень редк|very rare/i,
    label: 'Очень редкий',
    tone: { color: '#b57bf0', borderColor: 'rgba(181, 123, 240, 0.55)', backgroundColor: 'rgba(181, 123, 240, 0.14)' },
  },
  {
    match: /редк|rare/i,
    label: 'Редкий',
    tone: { color: '#5c9df5', borderColor: 'rgba(92, 157, 245, 0.55)', backgroundColor: 'rgba(92, 157, 245, 0.14)' },
  },
  {
    match: /необычн|uncommon/i,
    label: 'Необычный',
    tone: { color: '#4cc38a', borderColor: 'rgba(76, 195, 138, 0.55)', backgroundColor: 'rgba(76, 195, 138, 0.14)' },
  },
  {
    match: /обычн|common/i,
    label: 'Обычный',
    tone: { color: '#9aa4b2', borderColor: 'rgba(154, 164, 178, 0.45)', backgroundColor: 'rgba(154, 164, 178, 0.12)' },
  },
  {
    match: /варьиру|varies/i,
    label: 'Варьируется',
    tone: { color: '#8b95a5', borderColor: 'rgba(139, 149, 165, 0.45)', backgroundColor: 'rgba(139, 149, 165, 0.12)' },
  },
];

/** Редкость артефакта → цвет. `null`, если редкость неизвестна. */
export function rarityTone(value: string | undefined | null): RarityTone | null {
  const haystack = String(value ?? '').trim();
  if (!haystack) return null;
  for (const item of RARITY_TONES) {
    if (item.match.test(haystack)) return { label: item.label, ...item.tone };
  }
  return null;
}

/** URL картинки: путь dnd.su идёт через same-origin прокси Worker'а. */
export function compendiumImageUrl(image: string | undefined | null): string {
  const value = String(image ?? '').trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith('/api/media/dndsu/')) return value;
  return `/api/media/dndsu${value.startsWith('/') ? '' : '/'}${value}`;
}

/** Индекс принадлежности к категории для сортировки: официальное → homebrew. */
export function isHomebrewSource(source: string): boolean {
  const value = (source ?? '').toLowerCase();
  return (
    value.includes('homebrew') ||
    value.includes('хоумбрю') ||
    value.includes('valda') ||
    value.includes('kobold') ||
    value.includes('grim') ||
    value.includes('tome')
  );
}

export const STATIC_KEY_PREFIX = 'static:';
export const CUSTOM_KEY_PREFIX = 'custom:';

export function staticEntryKey(key: string): string {
  return `${STATIC_KEY_PREFIX}${key}`;
}

export function customEntryKey(id: number): string {
  return `${CUSTOM_KEY_PREFIX}${id}`;
}

export function parseEntryKey(key: string): { isCustom: boolean; raw: string } {
  if (key.startsWith(CUSTOM_KEY_PREFIX)) {
    return { isCustom: true, raw: key.slice(CUSTOM_KEY_PREFIX.length) };
  }
  return { isCustom: false, raw: key.replace(STATIC_KEY_PREFIX, '') };
}

/** Сравнение для поиска: имя, английское имя и источник. */
export function compendiumMatches(entry: CompendiumEntry, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    entry.name.toLowerCase().includes(needle) ||
    entry.nameEn.toLowerCase().includes(needle) ||
    entry.source.toLowerCase().includes(needle) ||
    entry.subtitle.toLowerCase().includes(needle) ||
    entry.description.toLowerCase().includes(needle)
  );
}

/** Собирает единый список: статический контент + записи Мастера + статусы. */
export function mergeCompendium(
  staticEntries: CompendiumEntry[],
  custom: CompendiumCustomRow[],
  obtained: CompendiumObtainedRow[]
): CompendiumEntry[] {
  const obtainedMap = new Map(obtained.map((row) => [row.entryKey, row]));
  const withStatus = (entry: CompendiumEntry): CompendiumEntry => {
    const row = obtainedMap.get(entry.key);
    return {
      ...entry,
      obtained: Boolean(row?.obtained),
      obtainedAt: row?.updatedAt ?? null,
    };
  };
  const customEntries: CompendiumEntry[] = custom.map((row) =>
    withStatus({
      key: customEntryKey(row.id),
      id: row.id,
      isCustom: true,
      name: row.name,
      nameEn: row.nameEn,
      source: row.source || 'Homebrew',
      subtitle: row.subtitle,
      description: row.description,
      traits: row.traits ?? [],
      image: '',
      details: row.details ?? {},
      obtained: false,
      obtainedAt: null,
    })
  );
  return [...customEntries, ...staticEntries.map(withStatus)];
}
