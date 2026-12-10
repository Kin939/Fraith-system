import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AbilityScoreBuilder } from '../src/components/character/AbilityScoreBuilder';
import { AbilityIncreasePanel } from '../src/components/character/AbilityIncreasePanel';
import { OriginChoicesPanel } from '../src/components/character/OriginChoicesPanel';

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

/** Панель владений от класса, расы и предыстории. */
export function renderOriginChoicesPanel(
  props: React.ComponentProps<typeof OriginChoicesPanel>
): string {
  return renderToStaticMarkup(React.createElement(OriginChoicesPanel, props));
}
