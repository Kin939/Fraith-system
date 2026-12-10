/**
 * Прибавки к характеристикам от расы, черт и класса.
 *
 * В листе живут два числа: «натуральное» значение (`stats.*.score` — то, что
 * игрок распределил очками или выкинул на кубах) и «текущее» — после всех
 * прибавок. Прибавки пишутся в родной механизм LSS `bonuses` с целью
 * `stat.<код>.score`, поэтому лист сам считает модификаторы, спасброски и
 * навыки от итогового значения, а натуральное остаётся неизменным.
 *
 * Тексты dnd.su написаны по-разному («Значение вашей Силы увеличивается на 2,
 * а значение Телосложения — на 1», «Увеличьте две характеристики по вашему
 * выбору на 1», «Значения ваших Силы, Ловкости и Телосложения увеличиваются
 * на 1», варианты «(а) … (б) …»), поэтому парсер разбирает их по частям:
 * упоминания характеристик, союзы между ними и величина прибавки.
 */

import type { AbilityCode } from './lssSheetParser';

export const ABILITY_ORDER: AbilityCode[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

/**
 * Границы слов пишем лоокбихайндами по кириллице: `\b` в JS считается только
 * по ASCII, поэтому на русском тексте он не срабатывает вовсе.
 */
const ABILITY_RE: Array<{ code: AbilityCode; re: RegExp }> = [
  { code: 'str', re: /(?<![а-яё])сил(?:а|ы|е|у|ой)(?![а-яё])/gi },
  { code: 'dex', re: /(?<![а-яё])ловкост(?:ь|и|ью|ей)(?![а-яё])/gi },
  { code: 'con', re: /(?<![а-яё])телосложени(?:е|я|ю|ем|и|й)(?![а-яё])/gi },
  { code: 'int', re: /(?<![а-яё])интеллект(?:а|у|ом|е)?(?![а-яё])/gi },
  { code: 'wis', re: /(?<![а-яё])мудрост(?:ь|и|ью|ей)(?![а-яё])/gi },
  { code: 'cha', re: /(?<![а-яё])харизм(?:а|ы|е|у|ой)(?![а-яё])/gi },
];

export type IncreaseSource = 'race' | 'background' | 'feat' | 'class' | 'manual';

/** Одна прибавка: +2 к фиксированной характеристике или выбор из списка. */
export interface IncreasePart {
  amount: number;
  /** Один код — прибавка фиксированная; несколько — игрок выбирает одну. */
  allowed: AbilityCode[];
}

/** Вариант на выбор, когда правило предлагает «(а) … или (б) …». */
export interface IncreaseVariant {
  key: string;
  label: string;
  parts: IncreasePart[];
  /** Вариант «взять черту вместо прибавки» — своих прибавок не несёт. */
  featSlot?: boolean;
}

export interface AbilityIncrease {
  /** Стабильный ключ источника: `race:dwarf:0`, `feat:athlete`, `class:fighter:4`. */
  id: string;
  source: IncreaseSource;
  label: string;
  /** Исходный текст правила — показываем под прибавкой. */
  detail?: string;
  parts: IncreasePart[];
  variants?: IncreaseVariant[];
}

/** Выбор игрока: id прибавки → выбранные способности по частям. */
export type IncreaseSelections = Record<string, string[]>;

export interface AbilityBonusEntry {
  id: string;
  target: string;
  mode: 'add';
  value: number;
  label: string;
  source: { kind: 'manual' };
}

export const BONUS_PREFIX = 'auto:abil:';

function normalize(text: string): string {
  return text
    .replace(/ё/gi, 'е')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ');
}

function abilityMentions(text: string): Array<{ code: AbilityCode; start: number; end: number }> {
  const out: Array<{ code: AbilityCode; start: number; end: number }> = [];
  for (const { code, re } of ABILITY_RE) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      out.push({ code, start: match.index, end: match.index + match[0].length });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * Союзы, которыми перечисляются характеристики в одном правиле. `\b` тут не
 * годится: в JS он считается по ASCII и на кириллице не срабатывает.
 */
const CONJ_ONLY = /^[\s,;.:—-]*(?:(?:или|и|а|либо|также|затем)(?![а-яё])[\s,]*)*(?:значени[еяю]|значения|значение)?[\s,]*$/i;
const CHOICE_HINT = /(по вашему выбору|на ваш выбор|любой другой|любой из|одной из|или)/i;
const PENALTY = /(уменьша|снижа|понижа|штраф)/i;
const AMOUNT = /(?:на|—|–|-|\+)\s*(\d{1,2})/;

/** Сумма прибавки в окне текста; минус — если рядом «уменьшается». */
function amountIn(window: string): number | null {
  const hit = AMOUNT.exec(window);
  if (!hit) return null;
  const before = window.slice(0, hit.index);
  const value = Number(hit[1]);
  if (!Number.isFinite(value) || value === 0) return null;
  return PENALTY.test(before) ? -value : value;
}

/** «(а) … (б) …» и «либо … либо …» — правило предлагает готовые наборы. */
function splitVariants(text: string): Array<{ key: string; label: string }> | null {
  const marks = Array.from(text.matchAll(/\(\s*([абв])\s*\)/gi));
  if (marks.length >= 2) {
    const out: Array<{ key: string; label: string }> = [];
    marks.forEach((mark, index) => {
      const start = (mark.index ?? 0) + mark[0].length;
      const end = index + 1 < marks.length ? marks[index + 1].index ?? text.length : text.length;
      out.push({ key: mark[1].toLowerCase(), label: text.slice(start, end).trim() });
    });
    return out;
  }
  const alternatives = text
    .split(/\s+либо\s+/i)
    .map((part) => part.replace(/^либо\s+/i, '').trim())
    .filter(Boolean);
  if (alternatives.length >= 2) {
    return alternatives.map((label, index) => ({ key: String(index + 1), label }));
  }
  return null;
}

/** Сколько прибавок даёт правило: «одной», «двух», «трёх», «всех». */
function countFromWord(word: string | undefined): number | null {
  if (!word) return 1;
  const value = word.toLowerCase();
  if (/^одн/.test(value)) return 1;
  if (/^дв/.test(value)) return 2;
  if (/^тр/.test(value)) return 3;
  if (/^четыр/.test(value)) return 4;
  if (/^пят/.test(value)) return 5;
  if (/^(всех|шест)/.test(value)) return 6;
  return null;
}

const GENERIC_RE =
  /(?:увеличьте|выберите|значение|либо)?[\s,]*(?:(одн[а-яё]*|одну|две|двух|три|трех|четыр[а-яё]*|пят[а-яё]*|всех|шести)\s+)?(?:[а-яё]+\s+){0,2}характеристик[а-яё]*[^.;:]{0,60}?(?:на|—|-)\s*(\d{1,2})/gi;

/**
 * Разбирает текст правила на прибавки.
 *
 * Возвращает `null`, если в тексте нет ничего про увеличение характеристик.
 */
export function parseAbilityText(
  raw: string
): { parts: IncreasePart[]; variants?: IncreaseVariant[] } | null {
  if (!raw) return null;
  const text = normalize(raw);
  if (!/(увеличива|увеличено|увеличьте|повыша|возраста|увеличени)/i.test(text)) return null;

  const variants = splitVariants(text);
  if (variants) {
    const parsedVariants: IncreaseVariant[] = variants
      .map((variant) => {
        const parsed = parseAbilityText(variant.label);
        return {
          key: variant.key,
          label: variant.label,
          parts: parsed?.parts ?? [],
        } satisfies IncreaseVariant;
      })
      .filter((variant) => variant.parts.length > 0);
    if (parsedVariants.length > 0) return { parts: [], variants: parsedVariants };
  }

  const parts: IncreasePart[] = [];

  // «Значение всех ваших характеристик увеличивается на 1»
  const allMatch = /всех\s+(?:ваших\s+)?характеристик[^.;:]{0,40}?(?:на|—|-)\s*(\d{1,2})/i.exec(text);
  if (allMatch) {
    const amount = Number(allMatch[1]);
    if (amount > 0) {
      for (const code of ABILITY_ORDER) parts.push({ amount, allowed: [code] });
      return { parts };
    }
  }

  // «Увеличьте две характеристики по вашему выбору на 1»,
  // «Значение одной характеристики … на 2, а другой — на 1».
  const genericSpans: Array<[number, number]> = [];
  GENERIC_RE.lastIndex = 0;
  let genericMatch: RegExpExecArray | null;
  while ((genericMatch = GENERIC_RE.exec(text)) !== null) {
    const amount = Number(genericMatch[2]);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const count = countFromWord(genericMatch[1]);
    if (count === null) continue;
    for (let index = 0; index < count; index += 1) {
      parts.push({ amount, allowed: [...ABILITY_ORDER] });
    }
    const matchEnd = genericMatch.index + genericMatch[0].length;
    genericSpans.push([genericMatch.index, matchEnd]);

    // «… а другой — на 1»: ещё одна прибавка того же правила.
    const tailEnd = (() => {
      const stop = text.slice(matchEnd).search(/[.;]/);
      return stop === -1 ? text.length : matchEnd + stop;
    })();
    const tail = text.slice(matchEnd, tailEnd);
    for (const extra of tail.matchAll(/(?:друг[а-яё]+|остальн[а-яё]+|втор[а-яё]+|ещ[её])\s*(?:—|–|-)?\s*(?:на\s*)?(\d{1,2})/gi)) {
      const value = Number(extra[1]);
      if (Number.isFinite(value) && value > 0) parts.push({ amount: value, allowed: [...ABILITY_ORDER] });
    }
    if (parts.length >= 6) break;
  }

  // «Любой другой характеристики … на 1» без слова «характеристик» в начале.
  if (parts.length === 0 && /любой\s+(?:другой\s+)?характеристик/i.test(text)) {
    const amount = amountIn(text);
    if (amount !== null) parts.push({ amount, allowed: [...ABILITY_ORDER] });
  }

  // Упоминания характеристик вне уже разобранных «характеристик по выбору».
  const mentions = abilityMentions(text).filter(
    (mention) => !genericSpans.some(([start, end]) => mention.start >= start && mention.start < end)
  );

  // Группируем упоминания, разделённые только союзами («Силы и Ловкости»).
  const groups: Array<{ mentions: typeof mentions; from: number; to: number }> = [];
  for (const mention of mentions) {
    const last = groups[groups.length - 1];
    if (last) {
      const gap = text.slice(last.to, mention.start);
      if (CONJ_ONLY.test(gap) && amountIn(gap) === null) {
        last.mentions.push(mention);
        last.to = mention.end;
        continue;
      }
    }
    groups.push({ mentions: [mention], from: mention.start, to: mention.end });
  }

  for (const group of groups) {
    const windowEnd = Math.min(text.length, group.to + 90);
    const window = text.slice(group.from, windowEnd);
    // Прибавка ищется сразу после группы: «… увеличивается на 2».
    const head = text.slice(group.to, windowEnd);
    const amount = amountIn(head) ?? amountIn(window);
    const isChoice = CHOICE_HINT.test(window) && group.mentions.length > 1;
    if (amount === null) {
      if (isChoice) parts.push({ amount: 1, allowed: group.mentions.map((m) => m.code) });
      continue;
    }
    if (isChoice) {
      parts.push({ amount, allowed: group.mentions.map((m) => m.code) });
    } else {
      for (const mention of group.mentions) parts.push({ amount, allowed: [mention.code] });
    }
  }

  return parts.length > 0 ? { parts } : null;
}

export interface TraitLike {
  name: string;
  text: string;
}

const INCREASE_TRAIT_RE = /увеличение характеристик|повышение характеристик|увеличение значений характеристик/i;

function traitsToIncreases(
  traits: TraitLike[] | undefined,
  source: IncreaseSource,
  idPrefix: string,
  labelPrefix: string
): AbilityIncrease[] {
  const out: AbilityIncrease[] = [];
  (traits ?? []).forEach((trait, index) => {
    if (!INCREASE_TRAIT_RE.test(trait.name)) return;
    const parsed = parseAbilityText(trait.text);
    if (!parsed) return;
    out.push({
      id: `${idPrefix}:${index}`,
      source,
      label: labelPrefix,
      detail: trait.text.trim(),
      parts: parsed.parts,
      variants: parsed.variants,
    });
  });
  return out;
}

export function raceIncreases(race: { key: string; name: string; traits?: TraitLike[] } | null): AbilityIncrease[] {
  if (!race) return [];
  return traitsToIncreases(race.traits, 'race', `race:${race.key}`, `Раса · ${race.name}`);
}

export function backgroundIncreases(
  background: { key: string; name: string; traits?: TraitLike[] } | null
): AbilityIncrease[] {
  if (!background) return [];
  return traitsToIncreases(background.traits, 'background', `background:${background.key}`, `Предыстория · ${background.name}`);
}

/** Прибавки из текста черты: «Увеличение характеристик» или «Увеличьте …». */
export function featIncreases(feat: {
  key: string;
  name: string;
  description?: string;
  traits?: TraitLike[];
}): AbilityIncrease[] {
  const texts: string[] = [];
  if (feat.description) {
    for (const line of feat.description.split(/\n{2,}|\n/)) {
      if (/увеличение характеристик|увеличьте значение/i.test(line)) texts.push(line.replace(/^\s*Увеличение характеристик\.?\s*/i, ''));
    }
  }
  for (const trait of feat.traits ?? []) {
    if (INCREASE_TRAIT_RE.test(trait.name) || /увеличьте значение/i.test(trait.text)) {
      texts.push(trait.text);
    }
  }
  const seen = new Set<string>();
  for (const text of texts) {
    const normalized = normalize(text).trim();
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    const parsed = parseAbilityText(text);
    // Черта даёт прибавку один раз: берём первое найденное правило.
    if (!parsed) continue;
    return [
      {
        id: `feat:${feat.key}`,
        source: 'feat',
        label: `Черта · ${feat.name}`,
        detail: text.trim().slice(0, 400),
        parts: parsed.parts,
        variants: parsed.variants,
      },
    ];
  }
  return [];
}

/**
 * Повышения характеристик класса: «+2 к одной» либо «+1 к двум», либо черта
 * вместо прибавки. Уровни берём из текста особенности («также на 8, 12, …»),
 * поэтому у воина и плута их больше, чем у остальных.
 */
export function classIncreases(
  cls: {
    key: string;
    name: string;
    features?: Array<{ level: number; name: string; text?: string }>;
  } | null,
  level: number
): AbilityIncrease[] {
  if (!cls) return [];
  const out: AbilityIncrease[] = [];
  for (const feature of cls.features ?? []) {
    if (!/повышение характеристик|увеличение характеристик/i.test(feature.name)) continue;
    const levels = new Set<number>([feature.level]);
    const extra = /также на ([\d,\sи]+)ур/i.exec(feature.text ?? '');
    if (extra) {
      for (const raw of extra[1].match(/\d+/g) ?? []) {
        const value = Number(raw);
        if (Number.isFinite(value)) levels.add(value);
      }
    }
    for (const asiLevel of [...levels].sort((a, b) => a - b)) {
      if (asiLevel > level) continue;
      out.push({
        id: `class:${cls.key}:${asiLevel}`,
        source: 'class',
        label: `${cls.name} · повышение характеристик (${asiLevel} ур.)`,
        detail: feature.text,
        parts: [],
        variants: [
          {
            key: 'plus2',
            label: '+2 к одной характеристике',
            parts: [{ amount: 2, allowed: [...ABILITY_ORDER] }],
          },
          {
            key: 'plus1x2',
            label: '+1 к двум характеристикам',
            parts: [
              { amount: 1, allowed: [...ABILITY_ORDER] },
              { amount: 1, allowed: [...ABILITY_ORDER] },
            ],
          },
          { key: 'feat', label: 'взять черту вместо прибавки', parts: [], featSlot: true },
        ],
      });
    }
  }
  return out;
}

/** Вариант, выбранный для прибавки (для правил «(а)/(б)» и повышений класса). */
export function selectedVariant(
  increase: AbilityIncrease,
  selection: string[] | undefined
): IncreaseVariant | null {
  if (!increase.variants || increase.variants.length === 0) return null;
  const key = (selection ?? []).find((item) => item.startsWith('variant:'))?.slice('variant:'.length);
  return increase.variants.find((variant) => variant.key === key) ?? null;
}

/** Части прибавки с учётом выбранного варианта. */
export function partsOf(increase: AbilityIncrease, selection: string[] | undefined): IncreasePart[] {
  if (!increase.variants || increase.variants.length === 0) return increase.parts;
  return selectedVariant(increase, selection)?.parts ?? [];
}

/**
 * Разложенный выбор: для каждой части — код характеристики или `null`.
 * Формат значения в `selections[id]`: `['variant:plus2', 'str']`.
 */
export function chosenCodes(
  increase: AbilityIncrease,
  selection: string[] | undefined
): Array<AbilityCode | null> {
  const parts = partsOf(increase, selection);
  const codes = (selection ?? []).filter((item) => !item.startsWith('variant:'));
  return parts.map((_part, index) => {
    const raw = codes[index];
    return raw && (ABILITY_ORDER as string[]).includes(raw) ? (raw as AbilityCode) : null;
  });
}

/** Записывает выбор одной части, сохраняя выбор варианта. */
export function withChoice(
  increase: AbilityIncrease,
  selection: string[] | undefined,
  partIndex: number,
  code: AbilityCode | null
): string[] {
  const variant = (selection ?? []).find((item) => item.startsWith('variant:'));
  if (code === null && !variant) return [];
  const parts = partsOf(increase, selection);
  const codes = chosenCodes(increase, selection).map((value) => value ?? '');
  codes[partIndex] = code ?? '';
  const trimmed = codes.slice(0, Math.max(parts.length, 1));
  return [...(variant ? [variant] : []), ...trimmed];
}

export function withVariant(
  increase: AbilityIncrease,
  variantKey: string | null
): string[] {
  if (!variantKey) return [];
  return [`variant:${variantKey}`];
}

/** Прибавки → записи `bonuses` листа (минус — штраф, тоже `add`). */
export function bonusesFromSelections(
  increases: AbilityIncrease[],
  selections: IncreaseSelections
): AbilityBonusEntry[] {
  const out: AbilityBonusEntry[] = [];
  for (const increase of increases) {
    const selection = selections[increase.id];
    const parts = partsOf(increase, selection);
    const codes = chosenCodes(increase, selection);
    parts.forEach((part, index) => {
      const code = codes[index];
      if (!code) return;
      out.push({
        id: `${BONUS_PREFIX}${increase.id}:${index}`,
        target: `stat.${code}.score`,
        mode: 'add',
        value: part.amount,
        label: `${increase.label} · ${part.amount > 0 ? '+' : ''}${part.amount}`,
        source: { kind: 'manual' },
      });
    });
  }
  return out;
}

/** Итоговые прибавки по характеристикам из выбора игрока. */
export function bonusTotals(
  increases: AbilityIncrease[],
  selections: IncreaseSelections
): Record<AbilityCode, number> {
  const totals = ABILITY_ORDER.reduce(
    (acc, code) => {
      acc[code] = 0;
      return acc;
    },
    {} as Record<AbilityCode, number>
  );
  for (const entry of bonusesFromSelections(increases, selections)) {
    const code = entry.target.replace('stat.', '').replace('.score', '') as AbilityCode;
    if (code in totals) totals[code] += entry.value;
  }
  return totals;
}

/** Читает выбор игрока из листа (`abilityIncreases`). */
export function readSelections(sheet: Record<string, unknown> | null | undefined): IncreaseSelections {
  const raw = sheet && typeof sheet === 'object' ? sheet.abilityIncreases : null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: IncreaseSelections = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue;
    const codes = value.filter((item): item is string => typeof item === 'string');
    if (codes.length > 0) out[key] = codes;
  }
  return out;
}

/**
 * Пишет выбор в лист: наши записи `bonuses` заменяются целиком, чужие
 * (эффекты, предметы, ручные правки) остаются как есть.
 */
export function applyIncreasesToSheet(
  sheet: Record<string, unknown>,
  increases: AbilityIncrease[],
  selections: IncreaseSelections
): void {
  sheet.abilityIncreases = selections;
  const raw = Array.isArray(sheet.bonuses) ? sheet.bonuses : [];
  const foreign = raw.filter((entry) => {
    if (!entry || typeof entry !== 'object') return false;
    const id = (entry as Record<string, unknown>).id;
    return !(typeof id === 'string' && id.startsWith(BONUS_PREFIX));
  });
  sheet.bonuses = [...foreign, ...bonusesFromSelections(increases, selections)];
}

/** Заполняет фиксированные прибавки (там, где правило не оставляет выбора). */
export function autoFillSelections(
  increases: AbilityIncrease[],
  selections: IncreaseSelections,
  natural?: Record<AbilityCode, number>
): IncreaseSelections {
  const next: IncreaseSelections = { ...selections };
  // Черта с «+1 на выбор» без явного выбора ставит прибавку в самую высокую
  // характеристику: бонус применяется сразу, а игрок может его переставить.
  const bestOf = (allowed: AbilityCode[]): AbilityCode =>
    allowed.reduce((best, code) => {
      if (!natural) return best;
      return (natural[code] ?? 10) > (natural[best] ?? 10) ? code : best;
    }, allowed[0]);

  for (const increase of increases) {
    if (increase.variants && increase.variants.length > 0) continue;
    const parts = increase.parts;
    parts.forEach((part, index) => {
      const current = chosenCodes(increase, next[increase.id])[index] ?? null;
      if (current) return;
      if (part.allowed.length === 1) {
        next[increase.id] = withChoice(increase, next[increase.id], index, part.allowed[0]);
        return;
      }
      if (increase.source === 'feat' && natural) {
        next[increase.id] = withChoice(increase, next[increase.id], index, bestOf(part.allowed));
      }
    });
  }
  return next;
}

/** Есть ли в прибавках незаполненные выборы. */
export function hasPendingChoices(
  increases: AbilityIncrease[],
  selections: IncreaseSelections
): boolean {
  for (const increase of increases) {
    if (increase.variants && increase.variants.length > 0) {
      const variant = selectedVariant(increase, selections[increase.id]);
      if (!variant) return true;
      if (variant.featSlot) continue;
    }
    const parts = partsOf(increase, selections[increase.id]);
    const codes = chosenCodes(increase, selections[increase.id]);
    if (parts.some((_part, index) => !codes[index])) return true;
  }
  return false;
}
