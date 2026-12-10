import type { FeatEntry } from './feats';

/**
 * Разбор признаков черты для панели фильтров — как на dnd.su, где список
 * сужается по характеристикам, владениям, требованиям, навыкам и «другому».
 *
 * У самих страниц dnd.su теги не в разметке, поэтому признаки считаем по
 * тексту черты: в нём всегда есть «Увеличьте значение Силы или Ловкости»,
 * «владение доспехами», «Использование заклинаний» и т. п. Фильтры показывают
 * только те варианты, которые реально есть в справочнике, — пустых пунктов
 * в списке не бывает.
 */

export const ABILITY_LABELS = [
  'Сила',
  'Ловкость',
  'Телосложение',
  'Интеллект',
  'Мудрость',
  'Харизма',
] as const;

export const PROFICIENCY_LABELS = ['Доспехи', 'Оружие', 'Инструменты', 'Языки', 'Навыки'] as const;

export const SKILL_LABELS = [
  'Акробатика',
  'Атлетика',
  'Анализ',
  'Выживание',
  'Выступление',
  'Запугивание',
  'История',
  'Ловкость рук',
  'Магия',
  'Медицина',
  'Обман',
  'Природа',
  'Проницательность',
  'Религия',
  'Скрытность',
  'Убеждение',
  'Уход за животными',
] as const;

export const OTHER_LABELS = [
  'Заклинание',
  'Сопротивление',
  'Реакция',
  'Бонусное действие',
  'Скорость',
  'Инициатива',
] as const;

export const REQUIREMENT_LABELS = [
  'Уровень 4+',
  'Уровень 8+',
  'Уровень 12+',
  'Использование заклинаний',
  'Характеристика 13+',
  'Владение доспехами',
] as const;

export interface FeatFacets {
  abilities: string[];
  proficiencies: string[];
  requirements: string[];
  skills: string[];
  other: string[];
}

const ABILITY_STEMS: Array<[RegExp, string]> = [
  [/сил/i, 'Сила'],
  [/ловк/i, 'Ловкость'],
  [/телослож/i, 'Телосложение'],
  [/интеллект/i, 'Интеллект'],
  [/мудрост/i, 'Мудрость'],
  [/харизм/i, 'Харизма'],
];

function textOf(feat: FeatEntry): string {
  const parts = [feat.name, feat.nameEn ?? '', feat.prerequisite ?? '', feat.description ?? ''];
  for (const trait of feat.traits ?? []) parts.push(`${trait.name}. ${trait.text}`);
  return parts.join(' ');
}

/** Кусок текста после «Увеличьте значение…»: в нём перечислены характеристики. */
function abilityBoostWindow(text: string): string {
  const hit = text.match(/Увеличьте значение[^.]{0,90}/i);
  return hit ? hit[0] : '';
}

function detectAbilities(text: string): string[] {
  const window = abilityBoostWindow(text);
  if (window) {
    const found = ABILITY_STEMS.filter(([re]) => re.test(window)).map(([, label]) => label);
    // «по вашему выбору» — черта даёт любую характеристику.
    if (found.length === 0 && /по вашему выбору|одной характеристики/i.test(window)) {
      return ['Любая на выбор'];
    }
    return found;
  }
  // Иногда прибавка описана без шаблона: «ваш Интеллект увеличивается на 1».
  const raised = ABILITY_STEMS.filter(([re]) =>
    new RegExp(`(?:увеличива\\w+|повыша\\w+|прибав\\w+)[^.]{0,40}${re.source}`, 'i').test(text)
  ).map(([, label]) => label);
  return raised;
}

function detectProficiencies(text: string): string[] {
  const out: string[] = [];
  if (/доспех/i.test(text)) out.push('Доспехи');
  if (/оруж/i.test(text)) out.push('Оружие');
  if (/инструмент/i.test(text)) out.push('Инструменты');
  if (/язык/i.test(text)) out.push('Языки');
  if (/навык|владение[^.]{0,20}(?:навык)/i.test(text)) out.push('Навыки');
  return out;
}

function detectRequirements(feat: FeatEntry, text: string): string[] {
  const out: string[] = [];
  const levels: number[] = [];
  // «4 уровень», «4-го уровня», «уровень 4» — все варианты, которыми dnd.su
  // пишет требование по уровню.
  const levelSources = `${feat.prerequisite ?? ''} ${text.slice(0, 600)}`;
  for (const hit of levelSources.matchAll(
    /(\d{1,2})\s*(?:-?(?:й|го|ый|ой))?\s*уров(?:ень|ня|не)|уров(?:ень|ня)\s*(\d{1,2})/gi
  )) {
    const value = Number(hit[1] ?? hit[2]);
    if (value >= 2 && value <= 20) levels.push(value);
  }
  const minLevel = levels.length > 0 ? Math.min(...levels) : 0;
  if (minLevel >= 12) out.push('Уровень 12+');
  else if (minLevel >= 8) out.push('Уровень 8+');
  else if (minLevel >= 4) out.push('Уровень 4+');
  if (/Использование заклинаний|накладывать заклинания|колдовать/i.test(text)) {
    out.push('Использование заклинаний');
  }
  if (
    /(?:сил|ловк|телослож|интеллект|мудрост|харизм)\w*\s+(?:13|15|17)\b/i.test(
      `${feat.prerequisite ?? ''} ${text.slice(0, 400)}`
    )
  ) {
    out.push('Характеристика 13+');
  }
  if (/владение[^.]{0,20}доспех/i.test(text)) out.push('Владение доспехами');
  return [...new Set(out)];
}

function detectSkills(text: string): string[] {
  return SKILL_LABELS.filter((skill) => new RegExp(skill, 'i').test(text));
}

function detectOther(text: string): string[] {
  const out: string[] = [];
  if (/накладыва\w+ заклинани|заклинани[ея] .{0,20}(?:раз|использ)|произноси\w+ заклинани/i.test(text)) {
    out.push('Заклинание');
  }
  if (/сопротивлени\w+ (?:урону|типу урона)|иммунитет/i.test(text)) out.push('Сопротивление');
  if (/реакци/i.test(text)) out.push('Реакция');
  if (/бонусн\w*\s+действи/i.test(text)) out.push('Бонусное действие');
  if (/скорост\w+ (?:ходьбы|передвижения|полёта|плавания)|ваша скорость/i.test(text)) {
    out.push('Скорость');
  }
  if (/инициатив/i.test(text)) out.push('Инициатива');
  return out;
}

const cache = new WeakMap<FeatEntry, FeatFacets>();

export function featFacets(feat: FeatEntry): FeatFacets {
  const cached = cache.get(feat);
  if (cached) return cached;
  const text = textOf(feat);
  const facets: FeatFacets = {
    abilities: detectAbilities(text),
    proficiencies: detectProficiencies(text),
    requirements: detectRequirements(feat, text),
    skills: detectSkills(text),
    other: detectOther(text),
  };
  cache.set(feat, facets);
  return facets;
}

export type FacetKey = keyof FeatFacets;

/** Варианты для выпадающего списка — только те, что встречаются в данных. */
export function facetOptions(feats: FeatEntry[], key: FacetKey, order: readonly string[]): string[] {
  const present = new Set<string>();
  for (const feat of feats) {
    for (const value of featFacets(feat)[key]) present.add(value);
  }
  const ordered = order.filter((value) => present.has(value));
  // «Любая на выбор» и прочие значения вне фиксированного списка — в конец.
  const extras = [...present].filter((value) => !order.includes(value)).sort((a, b) => a.localeCompare(b, 'ru'));
  return [...ordered, ...extras];
}

export function matchesFacets(
  feat: FeatEntry,
  filters: Partial<Record<FacetKey, string>>
): boolean {
  const facets = featFacets(feat);
  return (Object.keys(filters) as FacetKey[]).every((key) => {
    const wanted = filters[key];
    if (!wanted) return true;
    return facets[key].includes(wanted);
  });
}
