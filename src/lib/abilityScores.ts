/**
 * Набор характеристик на старте: очки или кубы.
 *
 * Наш стол кидает характеристики в реале (4к6, меньший куб в отброс), а
 * «обычные условия» проверяют по очкам. Поэтому в листе живут два независимых
 * набора, а в `stats.*.score` попадает тот, который выбран режимом: переключение
 * не затирает второй набор, и можно вернуться к любому.
 */

import type { AbilityCode } from './lssSheetParser';

export const ABILITY_CODES: AbilityCode[] = ['str', 'dex', 'con', 'int', 'wis', 'cha'];

export type AbilitySetMode = 'pointbuy' | 'rolled';

export interface AbilitySetMeta {
  mode: AbilitySetMode;
  /** Бюджет очков; по умолчанию 27 (правила 2014). */
  budget: number;
  pointBuy: Record<AbilityCode, number>;
  rolled: Record<AbilityCode, number>;
}

export const POINT_BUY_MIN = 8;
export const POINT_BUY_MAX = 15;
export const DEFAULT_BUDGET = 27;

/** Стоимость значения по правилам: 8–13 по одному очку, 14 и 15 по два. */
export const POINT_BUY_COST: Record<number, number> = {
  8: 0,
  9: 1,
  10: 2,
  11: 3,
  12: 4,
  13: 5,
  14: 7,
  15: 9,
};

export function isPointBuyValue(value: number): boolean {
  return Number.isFinite(value) && value >= POINT_BUY_MIN && value <= POINT_BUY_MAX;
}

/** Сколько очков уже потрачено; значения вне 8–15 считаются по краю шкалы. */
export function pointBuySpent(scores: Record<AbilityCode, number>): number {
  return ABILITY_CODES.reduce((sum, code) => {
    const clamped = Math.min(POINT_BUY_MAX, Math.max(POINT_BUY_MIN, scores[code]));
    return sum + (POINT_BUY_COST[clamped] ?? 0);
  }, 0);
}

export function pointBuyRemaining(
  scores: Record<AbilityCode, number>,
  budget = DEFAULT_BUDGET
): number {
  return budget - pointBuySpent(scores);
}

export function emptyPointBuyScores(): Record<AbilityCode, number> {
  return ABILITY_CODES.reduce(
    (acc, code) => {
      acc[code] = POINT_BUY_MIN;
      return acc;
    },
    {} as Record<AbilityCode, number>
  );
}

/** 4к6, меньший в отброс — наш стол кидает именно так. */
export function roll4d6DropLowest(random: () => number = Math.random): number {
  const rolls = [0, 0, 0, 0].map(() => 1 + Math.floor(random() * 6));
  const lowest = Math.min(...rolls);
  const sum = rolls.reduce((a, b) => a + b, 0);
  return sum - lowest;
}

export function rollAbilitySet(
  random: () => number = Math.random
): Record<AbilityCode, number> {
  return ABILITY_CODES.reduce(
    (acc, code) => {
      acc[code] = roll4d6DropLowest(random);
      return acc;
    },
    {} as Record<AbilityCode, number>
  );
}

export function sumScores(scores: Record<AbilityCode, number>): number {
  return ABILITY_CODES.reduce((sum, code) => sum + (scores[code] ?? 0), 0);
}

/** Приводит что угодно из JSON листа к валидному набору 8–15 / 3–20. */
export function normalizeAbilitySet(
  raw: unknown,
  fallback: Record<AbilityCode, number>,
  mode: AbilitySetMode
): Record<AbilityCode, number> {
  const min = mode === 'pointbuy' ? POINT_BUY_MIN : 3;
  const max = mode === 'pointbuy' ? POINT_BUY_MAX : 20;
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return ABILITY_CODES.reduce(
    (acc, code) => {
      const value = Number(src[code]);
      acc[code] = Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback[code];
      return acc;
    },
    {} as Record<AbilityCode, number>
  );
}
