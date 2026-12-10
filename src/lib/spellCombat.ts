/**
 * Боевые заклинания для таблицы «Оружие и боевые заговоры».
 *
 * Справочник dnd.su не хранит атаку и урон отдельными полями — они живут
 * в описании («Совершите дальнобойную атаку заклинанием… урон силовым полем
 * 1к10»). Поэтому вытаскиваем их из текста один раз при отрисовке: игроку
 * важно видеть строку атаки рядом с оружием, а не читать абзац на ходу.
 *
 * Всё, что не удалось разобрать уверенно, честно остаётся пустым: строка без
 * урона лучше неверного урона за столом.
 */

import type { AbilityCode } from './lssSheetParser';
import type { Spell } from './types';

export interface SpellCombatProfile {
  /** Как заклинание попадает: броском атаки или спасброском цели. */
  kind: 'attack' | 'save';
  saveAbility: AbilityCode | null;
  /** Урон в записи листа: «1к10» или «2к6». */
  dice: string;
  diceCount: number;
  dieSize: number;
  /** Вид урона в именительном падеже: «силовое поле», «огонь». */
  damageType: string;
  /** Заговор растёт по уровням персонажа (1 → 2 → 3 → 4 кости). */
  scalesWithLevel: boolean;
  /** Заклинание бьёт несколькими лучами (Мистический заряд). */
  multipleBeams: boolean;
}

export interface SpellCombatRow {
  /** Ключ строки: `cat-<id>` для справочника, `manual-<id>` для ручных строк. */
  key: string;
  name: string;
  spell: Spell | null;
  /** Бросок атаки заклинанием или Сл спасброска — что показывать в колонке. */
  attackBonus: number | null;
  saveAbility: AbilityCode | null;
  saveAbilityRu: string | null;
  damage: string;
  damageType: string;
  notes: string;
  /** Ручной флаг из листа: true — показать принудительно, false — скрыть. */
  manualFlag: boolean | null;
  auto: boolean;
}

const ABILITY_RU: Record<AbilityCode, string> = {
  str: 'СИЛ',
  dex: 'ЛОВ',
  con: 'ТЕЛ',
  int: 'ИНТ',
  wis: 'МДР',
  cha: 'ХАР',
};

const ABILITY_BY_GENITIVE: Array<[RegExp, AbilityCode]> = [
  [/силы/, 'str'],
  [/ловкости/, 'dex'],
  [/телосложения/, 'con'],
  [/интеллекта/, 'int'],
  [/мудрости/, 'wis'],
  [/харизмы/, 'cha'],
];

/** Слова из описания → привычный вид урона в листе. */
const DAMAGE_TYPE_PATTERNS: Array<[RegExp, string]> = [
  [/силов\w*/, 'силовое поле'],
  [/огн\w*|пламен\w*/, 'огонь'],
  [/излучен\w*|свет\w*/, 'излучение'],
  [/холод\w*|мороз\w*/, 'холод'],
  [/электричеств\w*|молни\w*/, 'электричество'],
  [/кислот\w*/, 'кислота'],
  [/некротическ\w*/, 'некротическая'],
  [/яд\w*|ядовит\w*/, 'яд'],
  [/психическ\w*/, 'психическая'],
  [/гром\w*|звук\w*/, 'гром'],
  [/дробящ\w*/, 'дробящий'],
  [/колющ\w*/, 'колющий'],
  [/рубящ\w*/, 'рубящий'],
];

/** Заклинания, которые в листе называются иначе, чем в справочнике. */
const ELDRITCH_BLAST_ALIASES = ['мистический заряд', 'мистический взрыв', 'eldritch blast'];

/** Ключ воззвания, добавляющего Харизму к урону Мистического заряда. */
export const AGONIZING_BLAST_KEY = 'agonizing-blast';

export function isEldritchBlast(name: string, slug?: string | null): boolean {
  const clean = name.trim().toLowerCase();
  if (ELDRITCH_BLAST_ALIASES.includes(clean)) return true;
  return Boolean(slug && slug.includes('eldritch-blast'));
}

function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ');
}

/** Описание может прийти и как HTML, и как простой текст. */
function plainDescription(spell: Spell): string {
  const raw = spell.descriptionHtml || spell.description || '';
  return stripHtml(raw).replace(/(\d+)\s*[dдDД]\s*(\d+)/g, '$1к$2').toLowerCase();
}

/** Ищет вид урона в окне вокруг броска костей, а не во всём абзаце. */
function findDamageType(window: string): string {
  for (const [re, label] of DAMAGE_TYPE_PATTERNS) {
    if (re.test(window)) return label;
  }
  return '';
}

export function extractSpellCombat(spell: Spell, characterLevel = 1): SpellCombatProfile | null {
  const text = plainDescription(spell);
  if (!text) return null;

  const isAttack = /атаку заклинанием|атака заклинанием|совершите [^.]{0,40}атаку/.test(text);
  let saveAbility: AbilityCode | null = null;
  for (const [re, code] of ABILITY_BY_GENITIVE) {
    // В текстах встречается и «спасбросок», и «спасброске» — берём основу.
    if (new RegExp(`спасброс[а-яё]*[^.]{0,30}${re.source}`).test(text)) {
      saveAbility = code;
      break;
    }
  }
  if (!isAttack && !saveAbility) return null;

  const diceMatch = text.match(/(\d*)к(\d+)/);
  if (!diceMatch) return null;

  const diceCount = Math.max(1, Number(diceMatch[1] || 1));
  const dieSize = Number(diceMatch[2]);
  if (!Number.isFinite(dieSize) || dieSize < 2 || dieSize > 100) return null;

  const at = diceMatch.index ?? 0;
  const window = text.slice(Math.max(0, at - 90), Math.min(text.length, at + 90));
  const damageType = findDamageType(window);

  const isCantrip = spell.level === 0;
  // Заговоры растут ровно на 5/11/17 уровнях; описание это подтверждает словами
  // «5-го уровня» / «на 5-м уровне», поэтому не масштабируем чужие заклинания.
  const scalesWithLevel = isCantrip && /(?:^|\D)(5|11|17)\s*(?:-?го|-?м|-?му)?\s*уровн/.test(text);
  // «Луч» ищем как слово: иначе «излучает» из описания Священного пламени
  // тоже считалось бы лучом.
  const multipleBeams = isCantrip && /(?:^|[^а-яё])луч(?:а|ей|и|ов)?(?:[^а-яё]|$)/.test(text);

  return {
    kind: isAttack ? 'attack' : 'save',
    saveAbility: isAttack ? null : saveAbility,
    dice: `${diceCount}к${dieSize}`,
    diceCount,
    dieSize,
    damageType,
    scalesWithLevel,
    multipleBeams,
  };
}

/** Уровни персонажа, на которых заговор добавляет кость урона. */
export function cantripTier(characterLevel: number): number {
  if (characterLevel >= 17) return 4;
  if (characterLevel >= 11) return 3;
  if (characterLevel >= 5) return 2;
  return 1;
}

export interface CombatDamage {
  formula: string;
  diceLabel: string;
  bonus: number;
}

/**
 * Урон строки: кости заговора по уровню персонажа плюс бонус воззвания.
 *
 * «Мучительный взрыв» даёт +Харизма к урону каждого луча, а не к сумме, —
 * за столом лучи кидают отдельно, поэтому считаем бонус на луч и пишем это
 * в заметке, чтобы никто не складывал лучи в один бросок.
 */
export function buildCombatDamage(
  profile: SpellCombatProfile,
  characterLevel: number,
  options: { charismaMod?: number; agonizing?: boolean } = {}
): CombatDamage {
  const tier = profile.scalesWithLevel ? cantripTier(characterLevel) : 1;
  const count = profile.diceCount * tier;
  const agonizing =
    options.agonizing && options.charismaMod !== undefined && options.charismaMod !== 0;
  const bonus = agonizing ? options.charismaMod ?? 0 : 0;
  const diceLabel = `${count}к${profile.dieSize}`;
  const formula = bonus === 0 ? diceLabel : `${diceLabel}${bonus > 0 ? '+' : ''}${bonus}`;
  return { formula, diceLabel, bonus };
}

export interface CollectSpellRowsParams {
  spells: Array<{ key: string; spell: Spell }>;
  characterLevel: number;
  attackBonus: number | null;
  saveDc: number | null;
  abilityMods: Record<AbilityCode, number>;
  /** Взятые опциональные умения (`choices` конструктора) — только их ключи. */
  invocationKeys: string[];
  /** Ручные флаги из листа: ключ строки → показывать (true) / скрыть (false). */
  manualFlags: Record<string, boolean>;
}

/**
 * Строки атакующих заклинаний для таблицы оружия.
 *
 * По умолчанию в таблицу попадает всё, где есть бросок атаки или спасбросок
 * с уроном; ручной флаг из листа может как скрыть такую строку, так и добавить
 * заклинание без атаки (например, «Волшебную стрелу» с автонаведением).
 */
export function collectSpellCombatRows(params: CollectSpellRowsParams): SpellCombatRow[] {
  const rows: SpellCombatRow[] = [];
  const agonizing = params.invocationKeys.includes(AGONIZING_BLAST_KEY);
  const charismaMod = params.abilityMods.cha ?? 0;

  for (const entry of params.spells) {
    const profile = extractSpellCombat(entry.spell, params.characterLevel);
    const flag = params.manualFlags[entry.key];
    const flagged = flag === undefined ? null : flag;
    const forceShow = flagged === true;
    if (!profile && !forceShow) continue;
    if (flagged === false) continue;

    if (!profile) {
      rows.push({
        key: entry.key,
        name: entry.spell.name,
        spell: entry.spell,
        attackBonus: null,
        saveAbility: null,
        saveAbilityRu: null,
        damage: '',
        damageType: '',
        notes: forceShow ? 'добавлено вручную' : '',
        manualFlag: flagged,
        auto: false,
      });
      continue;
    }

    const damage = buildCombatDamage(profile, params.characterLevel, {
      charismaMod,
      agonizing: agonizing && isEldritchBlast(entry.spell.name, entry.spell.slug),
    });

    const notes: string[] = [];
    if (entry.spell.level === 0) notes.push('заговор');
    if (profile.multipleBeams) {
      const tier = profile.scalesWithLevel ? cantripTier(params.characterLevel) : 1;
      notes.push(`${tier} луч${tier === 1 ? '' : tier < 5 ? 'а' : 'ей'}`);
    }
    if (damage.bonus !== 0) notes.push('Мучительный взрыв: +ХАР к каждому лучу');

    rows.push({
      key: entry.key,
      name: entry.spell.name,
      spell: entry.spell,
      attackBonus: profile.kind === 'attack' ? params.attackBonus : null,
      saveAbility: profile.kind === 'save' ? profile.saveAbility : null,
      saveAbilityRu: profile.saveAbility ? ABILITY_RU[profile.saveAbility] : null,
      damage: damage.formula,
      damageType: profile.damageType,
      notes: notes.join(' · '),
      manualFlag: flagged,
      auto: true,
    });
  }

  return rows;
}
