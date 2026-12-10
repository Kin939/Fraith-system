import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AbilityScoreBuilder } from '../src/components/character/AbilityScoreBuilder';

/**
 * Проба для `scripts/test-sheet-combat.mjs`: рендерит панель набора
 * характеристик в строку, чтобы проверка ловила падение компонента, а не
 * только арифметику очков. В самом приложении не используется.
 */
export function renderAbilityBuilder(
  props: React.ComponentProps<typeof AbilityScoreBuilder>
): string {
  return renderToStaticMarkup(React.createElement(AbilityScoreBuilder, props));
}
