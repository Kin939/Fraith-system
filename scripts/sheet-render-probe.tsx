import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AbilityScoreBuilder } from '../src/components/character/AbilityScoreBuilder';
import { AbilityIncreasePanel } from '../src/components/character/AbilityIncreasePanel';
import { ChoiceChips } from '../src/components/character/ChoiceChips';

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

/** Панель прибавок к характеристикам — тоже рендерим строкой. */
export function renderAbilityIncreasePanel(
  props: React.ComponentProps<typeof AbilityIncreasePanel>
): string {
  return renderToStaticMarkup(React.createElement(AbilityIncreasePanel, props));
}

/** Один выбор происхождения (навыки класса, языки расы и т.д.). */
export function renderChoiceChips(props: React.ComponentProps<typeof ChoiceChips>): string {
  return renderToStaticMarkup(React.createElement(ChoiceChips, props));
}
