/**
 * Владения от происхождения и класса: навыки, инструменты, языки.
 *
 * Класс даёт навыки списком (`skills.count`/`skills.from`), доспехи и оружие —
 * готовыми строками. Предыстория — фиксированные навыки в тексте особенности и
 * «два языка на ваш выбор» в `details`. Раса — по тексту умений («…на ваш
 * выбор»). Всё, что выбирается, попадает в лист: навыки — в родные флаги
 * `skills.*.isProf`, доспехи/оружие — в `prof.*`, инструменты и языки —
 * строками в блок «Владения и языки» (`text.prof`).
 */

import { SKILL_META, ensureObj, plainTextToLssDoc, setLssField, type LssParsedSheet } from './lssSheetParser';

export type OriginSource = 'class' | 'race' | 'background';
export type OriginKind = 'skill' | 'tool' | 'language';

export interface OriginChoice {
  id: string;
  source: OriginSource;
  kind: OriginKind;
  label: string;
  /** Сколько значений выбирается. */
  count: number;
  /** Для навыков — готовые варианты (ключи листа); для остального свободный ввод. */
  skills?: Array<{ key: string; label: string }>;
  hint?: string;
}

export type OriginSelections = Record<string, string[]>;

export const LANGUAGE_SUGGESTIONS = [
  'Общий',
  'Дварфийский',
  'Эльфийский',
  'Великаний',
  'Гномий',
  'Гоблинский',
  'Полуросликов',
  'Орочий',
  'Инфернальный',
  'Небесный',
  'Драконий',
  'Бездны',
  'Глубинная речь',
  'Недоступный',
  'Сильван',
  'Подземный',
];

export const TOOL_SUGGESTIONS = [
  'Воровские инструменты',
  'Инструменты ремесленника',
  'Кузнечные инструменты',
  'Инструменты каменщика',
  'Инструменты пивовара',
  'Инструменты плотника',
  'Ювелирные инструменты',
  'Гончарные инструменты',
  'Каллиграфические инструменты',
  'Инструменты картографа',
  'Инструменты сапожника',
  'Набор для грима',
  'Игровой набор',
  'Набор для фальсификации',
  'Навигаторские инструменты',
  'Музыкальный инструмент',
  'Набор отравителя',
  'Ставка на травы',
];

const CLASS_PROF_FLAGS: Array<{ flag: string; match: RegExp }> = [
  { flag: 'armor-light', match: /лёгк|легк/i },
  { flag: 'armor-medium', match: /средн/i },
  { flag: 'armor-heavy', match: /тяжёл|тяжел/i },
  { flag: 'armor-label', match: /щит/i },
  { flag: 'weapon-simple', match: /прост/i },
  { flag: 'weapon-martial', match: /воинск/i },
];

/** Ключи навыков листа с русскими названиями. */
const SKILL_CHOICES = SKILL_META.map((skill) => ({ key: skill.key, label: skill.labelRu }));

/** Флаги доспехов/оружия из строк класса. */
export function classProfFlags(cls: {
  armor?: string;
  weapons?: string;
  tools?: string;
} | null): Record<string, boolean> {
  if (!cls) return {};
  const text = `${cls.armor ?? ''}; ${cls.weapons ?? ''}`.toLowerCase();
  const out: Record<string, boolean> = {};
  for (const { flag, match } of CLASS_PROF_FLAGS) {
    if (match.test(text)) out[flag] = true;
  }
  return out;
}

function fixedSkillsFromBackground(background: {
  traits?: Array<{ name: string; text: string }>;
  details?: Record<string, unknown>;
} | null): string[] {
  if (!background) return [];
  const found = new Set<string>();
  const push = (haystack: string) => {
    const lower = haystack.toLowerCase();
    for (const skill of SKILL_CHOICES) {
      if (lower.includes(skill.label.toLowerCase())) found.add(skill.key);
    }
  };
  for (const trait of background.traits ?? []) {
    if (!/владение навыками|навыки/i.test(trait.name)) continue;
    // Список навыков обычно стоит последним предложением («Обман, Скрытность.»)
    const sentences = trait.text.split(/(?<=\.)\s+/);
    const tail = sentences[sentences.length - 1] ?? '';
    const before = found.size;
    push(tail);
    if (found.size === before) push(trait.text);
  }
  const detailsSkills = background.details?.skills;
  if (typeof detailsSkills === 'string' && detailsSkills.length > 3) push(detailsSkills);
  return [...found];
}

function countFromHint(hint: string | undefined, fallback = 1): number {
  if (!hint) return fallback;
  const lower = hint.toLowerCase();
  if (/(два|две|двух)/.test(lower)) return 2;
  if (/(три|трёх|трех)/.test(lower)) return 3;
  if (/(четыре|четырёх)/.test(lower)) return 4;
  if (/(один|одну|одна|одно)/.test(lower)) return 1;
  return fallback;
}

/** Все выборы, которые игрок делает у класса, расы и предыстории. */
export function buildOriginChoices(
  cls: { key: string; name: string; skills?: { count: number; from: string[] }; tools?: string } | null,
  background: { key: string; name: string; traits?: Array<{ name: string; text: string }>; details?: Record<string, unknown> } | null,
  race: { key: string; name: string; traits?: Array<{ name: string; text: string }> } | null
): OriginChoice[] {
  const out: OriginChoice[] = [];

  if (cls?.skills && cls.skills.count > 0 && cls.skills.from.length > 0) {
    const allowed = new Set(cls.skills.from.map((name) => name.toLowerCase()));
    const options = SKILL_CHOICES.filter((skill) => allowed.has(skill.label.toLowerCase()));
    out.push({
      id: `class:${cls.key}:skills`,
      source: 'class',
      kind: 'skill',
      label: `Навыки класса (${cls.skills.count})`,
      count: cls.skills.count,
      skills: options.length > 0 ? options : SKILL_CHOICES,
      hint: cls.name,
    });
  }

  if (cls?.tools && /на выбор|по выбору|люб/i.test(cls.tools)) {
    out.push({
      id: `class:${cls.key}:tools`,
      source: 'class',
      kind: 'tool',
      label: 'Инструменты класса',
      count: 1,
      hint: cls.tools,
    });
  }

  if (background) {
    const toolsHint = typeof background.details?.tools === 'string' ? background.details.tools : '';
    if (toolsHint) {
      out.push({
        id: `background:${background.key}:tools`,
        source: 'background',
        kind: 'tool',
        label: 'Инструменты предыстории',
        count: countFromHint(toolsHint, 1),
        hint: toolsHint,
      });
    }
    const languagesHint =
      typeof background.details?.languages === 'string' ? background.details.languages : '';
    if (languagesHint) {
      out.push({
        id: `background:${background.key}:languages`,
        source: 'background',
        kind: 'language',
        label: 'Языки предыстории',
        count: countFromHint(languagesHint, 2),
        hint: languagesHint,
      });
    }
  }

  (race?.traits ?? []).forEach((trait, index) => {
    if (!/язык|инструмент|владение навыками|универсальность навыков/i.test(trait.name)) return;
    const text = trait.text;
    if (!/на ваш выбор|по вашему выбору/i.test(text)) return;
    const kind: OriginKind = /язык/i.test(trait.name)
      ? 'language'
      : /инструмент/i.test(trait.name)
        ? 'tool'
        : 'skill';
    if (kind === 'skill') {
      out.push({
        id: `race:${race?.key}:skills:${index}`,
        source: 'race',
        kind,
        label: `Навыки ${race?.name ?? ''}`.trim(),
        count: countFromHint(text, 2),
        skills: SKILL_CHOICES,
        hint: trait.name,
      });
      return;
    }
    out.push({
      id: `race:${race?.key}:${kind}:${index}`,
      source: 'race',
      kind,
      label: kind === 'language' ? `Языки ${race?.name ?? ''}`.trim() : `Инструменты ${race?.name ?? ''}`.trim(),
      count: countFromHint(text, 1),
      hint: trait.name,
    });
  });

  return out;
}

/** Читает выборы из листа (`originChoices`). */
export function readOriginSelections(sheet: Record<string, unknown> | null): OriginSelections {
  const raw = sheet && typeof sheet === 'object' ? sheet.originChoices : null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: OriginSelections = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue;
    const list = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
    if (list.length > 0) out[key] = list;
  }
  return out;
}

/** Навыки, полученные от предыстории (фиксированные, не выбор). */
export function backgroundFixedSkills(background: {
  traits?: Array<{ name: string; text: string }>;
  details?: Record<string, unknown>;
} | null): string[] {
  return fixedSkillsFromBackground(background);
}

/** Пишет выборы в лист: навыки, доспехи/оружие, инструменты и языки. */
export function applyOriginSelections(
  sheet: Record<string, unknown>,
  choices: OriginChoice[],
  selections: OriginSelections,
  profile: {
    cls: { armor?: string; weapons?: string } | null;
    background: Parameters<typeof fixedSkillsFromBackground>[0];
  }
): void {
  sheet.originChoices = selections;

  // Навыки: выбранные + фиксированные от предыстории.
  const skillsObj = ensureObj(sheet, 'skills');
  const fromBackground = fixedSkillsFromBackground(profile.background);
  const wanted = new Set<string>(fromBackground);
  for (const choice of choices) {
    if (choice.kind !== 'skill') continue;
    for (const key of selections[choice.id] ?? []) wanted.add(key);
  }
  for (const skill of SKILL_CHOICES) {
    const entry = ensureObj(skillsObj, skill.key);
    if (entry.baseStat === undefined) {
      const meta = SKILL_META.find((item) => item.key === skill.key);
      entry.baseStat = meta?.defaultStat ?? 'dex';
      entry.name = skill.key;
    }
    const managed = entry.originProf === true;
    if (wanted.has(skill.key)) {
      const current = Number(entry.isProf ?? 0);
      if (current === 0) {
        entry.isProf = 1;
        entry.originProf = true;
      }
    } else if (managed) {
      entry.isProf = 0;
      delete entry.originProf;
    }
  }

  // Доспехи и оружие от класса.
  const profObj = ensureObj(sheet, 'prof');
  for (const [flag, value] of Object.entries(classProfFlags(profile.cls as never))) {
    setLssField(profObj, flag, value);
  }

  // Инструменты и языки — строками в блок «Владения и языки».
  const lines: string[] = [];
  for (const choice of choices) {
    if (choice.kind === 'skill') continue;
    const picked = (selections[choice.id] ?? []).filter(Boolean);
    if (picked.length === 0) continue;
    lines.push(`${choice.kind === 'language' ? 'Языки' : 'Инструменты'} · ${choice.label}: ${picked.join(', ')}`);
  }
  const textBlock = ensureObj(sheet, 'text');
  const existingDoc = textBlock.prof;
  const existingText = existingDoc ? plainTextOf(existingDoc) : '';
  const kept = existingText
    .split('\n')
    .filter((line) => line.trim() !== '' && !/^(Инструменты|Языки) · /.test(line.trim()));
  const nextText = [...kept, ...lines].join('\n').trim();
  if (nextText !== existingText.trim()) {
    setLssField(textBlock, 'prof', plainTextToLssDoc(nextText));
  }
}

/** Простой текст из документа ProseMirror-подобного блока листа. */
function plainTextOf(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const raw = node as { content?: unknown; text?: unknown; value?: unknown };
  if (raw.value && typeof raw.value === 'object') return plainTextOf(raw.value);
  if (typeof raw.text === 'string') return raw.text;
  if (!Array.isArray(raw.content)) return '';
  return raw.content
    .map((child) => plainTextOf(child))
    .filter(Boolean)
    .join('\n');
}

/** Итог для листа: сколько навыков уже профильно. */
export function proficientSkillKeys(sheet: LssParsedSheet | null): string[] {
  return (sheet?.skills ?? []).filter((skill) => skill.profLevel > 0).map((skill) => skill.key);
}
