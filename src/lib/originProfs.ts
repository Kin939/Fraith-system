/**
 * Выборы происхождения: размер и языки расы, расовая черта и выборочная
 * особенность, навыки/инструменты/языки предыстории, навыки класса.
 *
 * Раньше для этого стояла отдельная панель «Владения и языки» — её убрали:
 * навыки класса теперь выбираются прямо под владениями первого класса, а
 * выборы расы и предыстории живут в их карточках. Никаких «нажми, чтобы
 * применить»: любой выбор сразу пишется в лист, как прибавки характеристик.
 *
 * Куда что попадает:
 *   навыки              → родные флаги `skills.*.isProf` (точка под характеристикой);
 *   доспехи и оружие    → флаги `prof.*`;
 *   инструменты и языки → строки блока «Владения и языки» (`text.prof`);
 *   размер расы         → `info.size`;
 *   выборочная особенность → строка в блоке «Классовые и расовые черты»;
 *   расовая черта       → настоящая запись в блоке «Черты» (делает вызывающий код).
 */

import { SKILL_META, ensureObj, plainTextToLssDoc, setLssField } from './lssSheetParser';

export type ChoiceKind = 'skill' | 'tool' | 'language' | 'size' | 'feat' | 'feature';

export interface ChoiceOption {
  value: string;
  label: string;
}

export interface ChoiceSpec {
  /** Ключ выбора в листе (`race:size`, `bg:tools`, `class:skills`…). */
  id: string;
  label: string;
  kind: ChoiceKind;
  /** Сколько значений выбирается. */
  count: number;
  /** Готовые варианты; `null` — свободный ввод с подсказками. */
  options: ChoiceOption[] | null;
  hint?: string;
}

/** Выборы игрока: `id` → выбранные значения. */
export type ChoiceSelections = Record<string, string[]>;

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
  'Сильван',
  'Подземный',
  'Ауран',
  'Акван',
  'Игнан',
  'Терран',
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
  'Набор для фальсификации',
  'Навигаторские инструменты',
  'Музыкальный инструмент',
  'Набор отравителя',
  'Игровой набор',
  'Ставка на травы',
  'Драконьи шахматы',
];

export const SKILL_OPTIONS: ChoiceOption[] = SKILL_META.map((skill) => ({
  value: skill.key,
  label: skill.labelRu,
}));

const skillLabel = (key: string) =>
  SKILL_META.find((skill) => skill.key === key)?.labelRu ?? key;

/** «два», «три», «один» из текста правила → число. */
export function countFromText(text: string, fallback = 1): number {
  const lower = text.toLowerCase();
  if (/(четыр|четырёх|четырех)/.test(lower)) return 4;
  if (/(три|трёх|трех)/.test(lower)) return 3;
  if (/(два|две|двух|оба|обе)/.test(lower)) return 2;
  if (/(один|одну|одна|одно|одного|любом|любой)/.test(lower)) return 1;
  return fallback;
}

/** Навыки, названия которых встречаются в тексте. */
export function skillsInText(text: string): string[] {
  const out: string[] = [];
  const lower = text.toLowerCase();
  for (const skill of SKILL_META) {
    const label = skill.labelRu.toLowerCase();
    if (label === 'ловкость рук' || label === 'уход за животными') {
      if (lower.includes(label)) out.push(skill.key);
      continue;
    }
    // Короткие названия («Магия», «История») ищем отдельным словом, иначе
    // «Магия» находится внутри «Магический».
    const re = new RegExp(`(?<![а-яё])${label}(?![а-яё])`, 'i');
    if (re.test(text)) out.push(skill.key);
  }
  return out;
}

/** Языки, названия которых встречаются в тексте (в порядке появления). */
export function languagesInText(text: string): string[] {
  const lower = text.toLowerCase();
  const found: Array<{ at: number; name: string }> = [];
  for (const name of LANGUAGE_SUGGESTIONS) {
    // В правилах языки стоят в косвенном падеже («на Общем, Эльфийском»),
    // поэтому ищем по основе слова, а не по точной форме.
    const stem = name
      .toLowerCase()
      .replace(/(ый|ий|ой|ая|ое|ые|ого|ому|ом|ем|ам|ах|ы|а|я|ь)$/u, '')
      .slice(0, 6);
    if (stem.length < 3) continue;
    const at = lower.indexOf(stem);
    if (at >= 0) found.push({ at, name });
  }
  return found
    .sort((a, b) => a.at - b.at)
    .map((item) => item.name)
    .filter((name, index, list) => list.indexOf(name) === index);
}

const splitList = (raw: string): string[] =>
  raw
    .split(/[;,]/)
    .map((part) => part.replace(/^[\s—–•·-]+|[\s.]+$/g, '').trim())
    .filter((part) => part.length > 1 && part.length < 60);

const IGNORED_TRAITS =
  /^(увеличение характеристик|возраст|скорость|мировоззрение|размер|языки|вид существа|рост и вес|мужские имена|женские имена|имена|названия кланов|фамилии|прозвища|имена кланов|лидер|штаб-квартира|о .*|.*имена.*)$/i;

/** Варианты выборочной особенности из текста умения. */
function featureOptions(text: string): ChoiceOption[] | null {
  const bullets = text.split(/\s*[•·]\s*/).filter((part) => part.trim().length > 2);
  if (bullets.length >= 3) {
    return bullets.slice(1).map((part) => {
      const value = part.replace(/[\s.;]+$/, '').trim();
      const short = value.length > 60 ? `${value.slice(0, 57)}…` : value;
      return { value, label: short };
    });
  }
  const colon = text.indexOf(':');
  if (colon >= 0) {
    const items = splitList(text.slice(colon + 1));
    if (items.length >= 2) {
      return items.map((item) => ({ value: item, label: item }));
    }
  }
  return null;
}

export interface OriginModel {
  race: ChoiceSpec[];
  background: ChoiceSpec[];
  /** Навыки класса: список класса и сколько выбрать. */
  classSkills: ChoiceSpec | null;
  /** Доспехи и оружие класса — пишутся во флаги `prof.*` без выбора. */
  classProf: Record<string, boolean>;
  /** Языки расы, которые даны без выбора («Общий», «Эльфийский»). */
  raceFixedLanguages: string[];
  /** Инструменты предыстории, которые даны без выбора. */
  backgroundFixedTools: string[];
  /** Навыки, которые предыстория даёт по тексту — подставляем их сразу. */
  backgroundFixedSkills: string[];
  /** Размер расы по тексту — предвыбор в списке размеров. */
  raceDefaultSize: string | null;
  /** Фиксированные языки расы (пишутся строкой). */
}

const CLASS_PROF_FLAGS: Array<{ flag: string; match: RegExp }> = [
  { flag: 'armor-light', match: /лёгк|легк/i },
  { flag: 'armor-medium', match: /средн/i },
  { flag: 'armor-heavy', match: /тяжёл|тяжел/i },
  { flag: 'armor-label', match: /щит/i },
  { flag: 'weapon-simple', match: /прост/i },
  { flag: 'weapon-martial', match: /воинск/i },
];

/** Флаги доспехов и оружия из строк класса. */
export function classProfFlags(cls: { armor?: string; weapons?: string } | null): Record<string, boolean> {
  if (!cls) return {};
  const text = `${cls.armor ?? ''}; ${cls.weapons ?? ''}`.toLowerCase();
  const out: Record<string, boolean> = {};
  for (const { flag, match } of CLASS_PROF_FLAGS) {
    if (match.test(text)) out[flag] = true;
  }
  return out;
}

type Trait = { name: string; text: string };

/** Размер с выбором: «Маленький или Средний». */
export function raceSizeChoice(race: { key?: string; traits?: Trait[]; details?: Record<string, unknown> } | null): ChoiceSpec | null {
  if (!race) return null;
  const key = race.key ?? 'race';
  for (const trait of race.traits ?? []) {
    const hit = trait.text.match(/(Маленький|Средний)\s+или\s+(Маленький|Средний)/i);
    if (hit) {
      const first = hit[1];
      const second = hit[2];
      return {
        id: `race:${key}:size`,
        label: 'Размер',
        kind: 'size',
        count: 1,
        options: [
          { value: first, label: first },
          { value: second, label: second },
        ],
        hint: 'Раса разрешает два размера',
      };
    }
  }
  return null;
}

/** Фиксированный размер расы — для подписи «Средний» рядом с выбором. */
export function raceFixedSize(race: { details?: Record<string, unknown> } | null): string | null {
  const size = race?.details?.size;
  return typeof size === 'string' && size.trim() !== '' ? size.trim() : null;
}

export function raceLanguages(race: { key?: string; traits?: Trait[] } | null): {
  fixed: string[];
  choice: ChoiceSpec | null;
} {
  const key = race?.key ?? 'race';
  const trait = (race?.traits ?? []).find((item) => /^языки$/i.test(item.name.trim()));
  if (!trait) return { fixed: [], choice: null };
  const fixed = languagesInText(trait.text);
  const wantsChoice = /на ваш выбор|по вашему выбору|ещё одном|еще одном|любом по вашему/i.test(trait.text);
  if (!wantsChoice) return { fixed, choice: null };
  const count = /ещё одном|еще одном|любом по вашему/i.test(trait.text)
    ? 1
    : countFromText(trait.text, 1);
  return {
    fixed,
    choice: {
      id: `race:${key}:languages`,
      label: 'Языки расы',
      kind: 'language',
      count,
      options: null,
      hint: trait.text.trim(),
    },
  };
}

/** Все выборы расы: размер, черта, выборочные особенности, языки. */
export function raceChoices(race: { key: string; name: string; traits?: Trait[]; details?: Record<string, unknown> } | null): ChoiceSpec[] {
  if (!race) return [];
  const out: ChoiceSpec[] = [];
  const raceKey = race.key;
  const size = raceSizeChoice(race);
  if (size) out.push(size);

  const languages = raceLanguages(race);
  if (languages.choice) out.push(languages.choice);

  (race.traits ?? []).forEach((trait, index) => {
    const name = trait.name.trim();
    // «Черта» — раса даёт черту на выбор; сама запись делается в блоке «Черты».
    if (/^черта/i.test(name) && /черту|черта/i.test(trait.text)) {
      out.push({
        id: `race:${raceKey}:feat`,
        label: 'Раса даёт черту',
        kind: 'feat',
        count: 1,
        options: null,
        hint: trait.text.trim(),
      });
      return;
    }
    if (IGNORED_TRAITS.test(name)) return;
    if (!/выбер|на ваш выбор|один из|один вариант/i.test(trait.text)) return;

    if (/навык/i.test(name) || /навык/i.test(trait.text)) {
      const count = countFromText(trait.text, 2);
      out.push({
        id: `race:${raceKey}:feature:${index}`,
        label: name,
        kind: 'skill',
        count: Math.min(4, Math.max(1, count)),
        options: SKILL_OPTIONS,
        hint: trait.text.trim(),
      });
      return;
    }
    if (/инструмент/i.test(name)) {
      out.push({
        id: `race:${raceKey}:feature:${index}`,
        label: name,
        kind: 'tool',
        count: 1,
        options: TOOL_SUGGESTIONS.map((tool) => ({ value: tool, label: tool })),
        hint: trait.text.trim(),
      });
      return;
    }
    const options = featureOptions(trait.text);
    out.push({
      id: `race:${raceKey}:feature:${index}`,
      label: name,
      kind: 'feature',
      count: 1,
      options,
      hint: trait.text.trim(),
    });
  });

  return out;
}

/** Навыки предыстории: списком в конце текста особенности. */
export function backgroundSkillKeys(background: {
  traits?: Trait[];
  details?: Record<string, unknown>;
} | null): string[] {
  if (!background) return [];
  const found = new Set<string>();
  for (const trait of background.traits ?? []) {
    if (!/навык/i.test(trait.name)) continue;
    const sentences = trait.text.split(/(?<=\.)\s+/);
    // Список навыков стоит в хвосте описания: «… Обман, Скрытность.»
    for (const sentence of [...sentences].reverse()) {
      const skills = skillsInText(sentence);
      if (skills.length === 0) continue;
      skills.forEach((key) => found.add(key));
      if (found.size >= 2) break;
    }
    if (found.size === 0) skillsInText(trait.text).forEach((key) => found.add(key));
  }
  return [...found];
}

const TOOL_HINT_RE =
  /(набор|инструмент|навигатор|транспорт|ремесл|игров|грим|алхимик|отравит|картограф|плотник|кузнец|воровск|каллиграф|ювелир|гончар|сапож|пивовар|каменщик|травы|шахмат)/i;

/** Похоже ли значение `details.tools` на инструменты, а не на обрывок описания. */
const looksLikeTools = (hint: string): boolean =>
  TOOL_HINT_RE.test(hint) || hint.length <= 24;

/** «Один на выбор», «Два на ваш выбор», «Игровой набор(на выбор)». */
const isChoiceHint = (hint: string): boolean =>
  /выбор|один из|любой/i.test(hint) ||
  /^(один|одну|одна|одно|два|две|три)(?![а-яё])/i.test(hint.trim());

/** «Выберите один из Великаньего, Эльфийского или языка Краулов» → список. */
export function parseLanguageList(text: string): string[] {
  const tail = text.replace(/^.*?(из|:|—|-)\s*/i, '').replace(/\(.*?\)/g, '');
  const parts = tail
    .split(/,|\sили\s|\sи\s/gi)
    .map((part) => part.replace(/^(языка?|любой|любого)\s+/gi, '').trim())
    .filter((part) => part.length > 2 && !/выбор|язык/i.test(part));
  return parts.filter((part) => languagesInText(part).length > 0);
}

/** Все выборы предыстории: навыки, инструменты, языки. */
export function backgroundChoices(background: {
  key: string;
  name: string;
  traits?: Trait[];
  details?: Record<string, unknown>;
} | null): ChoiceSpec[] {
  if (!background) return [];
  const out: ChoiceSpec[] = [];

  const skills = backgroundSkillKeys(background);
  const skillsTrait = (background.traits ?? []).find((trait) => /навык/i.test(trait.name));
  const freeChoice = Boolean(skillsTrait && /на выбор|по вашему выбору|выбер/i.test(skillsTrait.text));
  out.push({
    id: `bg:${background.key}:skills`,
    label: 'Владения навыками',
    kind: 'skill',
    count: freeChoice
      ? Math.min(4, countFromText(skillsTrait?.text ?? '', 2))
      : Math.max(2, skills.length),
    options: SKILL_OPTIONS,
    hint: skills.length > 0 ? `По правилам: ${skills.map(skillLabel).join(', ')}` : skillsTrait?.text.trim(),
  });

  const toolsHint =
    typeof background.details?.tools === 'string' ? background.details.tools.trim() : '';
  const toolsTrait = (background.traits ?? []).find((trait) => /инструмент/i.test(trait.name));
  // В `details.tools` попадаются обрывки описаний — берём только похожее на
  // инструменты, иначе в панели появляется «в сторону и не начинают карьеру».
  const toolSource = toolsHint && looksLikeTools(toolsHint) ? toolsHint : toolsTrait?.text.trim() ?? '';
  if (toolSource && looksLikeTools(toolSource) && isChoiceHint(toolSource)) {
    out.push({
      id: `bg:${background.key}:tools`,
      label: 'Владения инструментами',
      kind: 'tool',
      count: countFromText(toolSource, 1),
      options: TOOL_SUGGESTIONS.map((tool) => ({ value: tool, label: tool })),
      hint: toolSource,
    });
  }

  const languagesHint =
    typeof background.details?.languages === 'string' ? background.details.languages.trim() : '';
  const languagesTrait = (background.traits ?? []).find((trait) => /язык/i.test(trait.name));
  const languageSource = languagesHint || (languagesTrait ? languagesTrait.text.trim() : '');
  if (languageSource) {
    const enumerated = parseLanguageList(languageSource);
    out.push({
      id: `bg:${background.key}:languages`,
      label: 'Владения языками',
      kind: 'language',
      count: enumerated.length >= 2 ? 1 : countFromText(languageSource, 1),
      options:
        enumerated.length >= 2
          ? enumerated.map((language) => ({ value: language, label: language }))
          : null,
      hint: languageSource,
    });
  }

  return out;
}

/** Инструменты предыстории, которые даются без выбора. */
export function backgroundFixedTools(background: {
  traits?: Trait[];
  details?: Record<string, unknown>;
} | null): string[] {
  const hint = typeof background?.details?.tools === 'string' ? background.details.tools.trim() : '';
  if (!hint || isChoiceHint(hint) || !looksLikeTools(hint)) return [];
  return splitList(hint);
}

/** Навыки класса — выбор под владениями первого класса. */
export function classSkillChoice(cls: { key: string; name: string; skills?: { count: number; from: string[] } } | null): ChoiceSpec | null {
  if (!cls?.skills || cls.skills.count <= 0 || cls.skills.from.length === 0) return null;
  const allowed = new Set(cls.skills.from.map((name) => name.toLowerCase()));
  const options = SKILL_OPTIONS.filter((option) => allowed.has(option.label.toLowerCase()));
  return {
    id: `class:${cls.key}:skills`,
    label: `Навыки класса (${cls.skills.count})`,
    kind: 'skill',
    count: cls.skills.count,
    options: options.length > 0 ? options : SKILL_OPTIONS,
    hint: cls.name,
  };
}

/** Полная модель выборов для конкретной расы, предыстории и класса. */
export function buildOriginModel(
  cls: { key: string; name: string; armor?: string; weapons?: string; skills?: { count: number; from: string[] } } | null,
  background: { key: string; name: string; traits?: Trait[]; details?: Record<string, unknown> } | null,
  race: { key: string; name: string; traits?: Trait[]; details?: Record<string, unknown> } | null
): OriginModel {
  const languages = raceLanguages(race);
  return {
    race: raceChoices(race),
    background: backgroundChoices(background),
    classSkills: classSkillChoice(cls),
    classProf: classProfFlags(cls),
    raceFixedLanguages: languages.fixed,
    backgroundFixedTools: backgroundFixedTools(background),
    backgroundFixedSkills: backgroundSkillKeys(background),
    raceDefaultSize: raceFixedSize(race),
  };
}

/**
 * Начальные выборы: то, что происхождение даёт без выбора. Подставляются при
 * первом открытии листа, чтобы навыки предыстории и размер расы сразу стояли на
 * своих местах — как фиксированные прибавки характеристик.
 */
export function defaultSelections(model: OriginModel): ChoiceSelections {
  const out: ChoiceSelections = {};
  const bgSkills = model.background.find((spec) => spec.kind === 'skill');
  if (bgSkills && model.backgroundFixedSkills.length > 0) {
    out[bgSkills.id] = model.backgroundFixedSkills.slice(0, bgSkills.count);
  }
  const size = model.race.find((spec) => spec.kind === 'size');
  if (size?.options && model.raceDefaultSize) {
    const hit = size.options.find(
      (option) => option.value.toLowerCase() === model.raceDefaultSize!.toLowerCase()
    );
    if (hit) out['race:size'] = [hit.value];
  }
  return out;
}

/** Выборы, сохранённые в листе (`originChoices`). */
export function readChoices(sheet: Record<string, unknown> | null): ChoiceSelections {
  const raw = sheet && typeof sheet === 'object' ? sheet.originChoices : null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: ChoiceSelections = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue;
    const list = value.filter((item): item is string => typeof item === 'string' && item !== '');
    if (list.length > 0) out[key] = list;
  }
  return out;
}

/** Значение поля листа: LSS часто хранит его обёрткой `{ value: X }`. */
const unwrap = (value: unknown): unknown => {
  if (value && typeof value === 'object' && 'value' in (value as Record<string, unknown>)) {
    return unwrap((value as Record<string, unknown>).value);
  }
  return value;
};

const numOf = (value: unknown): number => {
  const raw = Number(unwrap(value));
  return Number.isFinite(raw) ? raw : 0;
};

const plainTextOf = (node: unknown): string => {
  if (!node || typeof node !== 'object') return '';
  const raw = node as { content?: unknown; text?: unknown; value?: unknown };
  if (raw.value && typeof raw.value === 'object') return plainTextOf(raw.value);
  if (typeof raw.text === 'string') return raw.text;
  if (!Array.isArray(raw.content)) return '';
  return raw.content.map((child) => plainTextOf(child)).filter(Boolean).join('\n');
};

/** Строки блока: сохраняем чужие, свои (с префиксом) переписываем. */
function rewriteBlock(
  parent: Record<string, unknown>,
  key: string,
  ownPrefix: RegExp,
  lines: string[]
): void {
  const block = ensureObj(parent, key);
  const existing = block.value ? plainTextOf(block.value) : '';
  const kept = existing
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  const foreign = kept.filter((line) => !ownPrefix.test(line));
  const next = [...foreign, ...lines].join('\n').trim();
  if (next !== kept.join('\n').trim()) setLssField(parent, key, plainTextToLssDoc(next));
}

/** Пишет выборы происхождения в лист. */
export function applyOriginChoices(
  sheet: Record<string, unknown>,
  model: OriginModel,
  selections: ChoiceSelections
): void {
  // Ключи содержат расу/предысторию/класс: после их смены старые выборы в
  // листе не должны применяться — оставляем только известные модели.
  const knownIds = new Set<string>();
  for (const spec of model.race) knownIds.add(spec.id);
  for (const spec of model.background) knownIds.add(spec.id);
  if (model.classSkills) knownIds.add(model.classSkills.id);
  const pruned: ChoiceSelections = {};
  for (const [key, value] of Object.entries(selections)) {
    if (!knownIds.has(key) || value.length === 0) continue;
    pruned[key] = value;
  }
  sheet.originChoices = pruned;

  // --- навыки: класс, предыстория, расовые особенности
  const skillSpecs = [...model.race, ...model.background];
  if (model.classSkills) skillSpecs.push(model.classSkills);
  const wanted = new Set<string>();
  for (const spec of skillSpecs) {
    if (spec.kind !== 'skill') continue;
    for (const value of selections[spec.id] ?? []) wanted.add(value);
  }

  const skillsObj = ensureObj(sheet, 'skills');
  for (const skill of SKILL_META) {
    const entry = ensureObj(skillsObj, skill.key);
    if (unwrap(entry.baseStat) === undefined) {
      entry.baseStat = skill.defaultStat;
      entry.name = skill.key;
    }
    const ours = unwrap(entry.originProf) === true;
    if (wanted.has(skill.key)) {
      if (numOf(entry.isProf) === 0) {
        entry.isProf = 1;
        entry.originProf = true;
      }
    } else if (ours) {
      entry.isProf = 0;
      delete entry.originProf;
    }
  }

  // --- доспехи и оружие класса
  const profObj = ensureObj(sheet, 'prof');
  for (const [flag, value] of Object.entries(model.classProf)) {
    setLssField(profObj, flag, value);
  }

  // --- инструменты и языки
  const profLines: string[] = [];
  if (model.backgroundFixedTools.length > 0) {
    profLines.push(`Инструменты · Предыстория: ${model.backgroundFixedTools.join(', ')}`);
  }
  if (model.raceFixedLanguages.length > 0) {
    profLines.push(`Языки · Раса: ${model.raceFixedLanguages.join(', ')}`);
  }
  for (const spec of [...model.background, ...model.race]) {
    const picked = selections[spec.id] ?? [];
    if (spec.kind !== 'tool' && spec.kind !== 'language') continue;
    if (picked.length === 0) continue;
    const head = spec.kind === 'tool' ? 'Инструменты' : 'Языки';
    profLines.push(`${head} · ${spec.label}: ${picked.join(', ')}`);
  }
  const textObj = ensureObj(sheet, 'text');
  rewriteBlock(textObj, 'prof', /^(Инструменты|Языки) · /, profLines);

  // --- размер расы
  // Размер пишем всегда: если раса даёт его без выбора, лист не должен
  // оставаться со «Средним» по умолчанию.
  const sizeSpec = model.race.find((spec) => spec.kind === 'size');
  const pickedSize = sizeSpec ? selections[sizeSpec.id]?.[0] : undefined;
  const validPick =
    pickedSize && sizeSpec?.options?.some((option) => option.value === pickedSize)
      ? pickedSize
      : undefined;
  const size = validPick ?? model.raceDefaultSize;
  if (size) {
    const info = ensureObj(sheet, 'info');
    setLssField(info, 'size', size);
  }

  // --- выборочные особенности — строкой в «Классовые и расовые черты»
  const featureLines = model.race
    .filter((spec) => spec.kind === 'feature')
    .flatMap((spec) =>
      (selections[spec.id] ?? []).map((value) => `Раса · ${spec.label}: ${value}`)
    );
  rewriteBlock(textObj, 'features', /^Раса · /, featureLines);
}

/** Навыки, которыми персонаж владеет по листу (для подписи выбора). */
export function selectionsForSkills(skills: Array<{ key: string; profLevel: number }>): string[] {
  return skills.filter((skill) => skill.profLevel > 0).map((skill) => skill.key);
}

export { skillLabel };
