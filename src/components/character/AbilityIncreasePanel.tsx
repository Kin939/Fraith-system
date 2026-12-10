import React, { useMemo } from 'react';
import { AlertTriangle, Sparkles } from 'lucide-react';
import { ABILITY_META, type AbilityCode } from '../../lib/lssSheetParser';
import {
  ABILITY_ORDER,
  chosenCodes,
  partsOf,
  hasPendingChoices,
  selectedVariant,
  withChoice,
  withVariant,
  type AbilityIncrease,
  type IncreaseSelections,
} from '../../lib/abilityIncreases';

interface AbilityIncreasePanelProps {
  increases: AbilityIncrease[];
  selections: IncreaseSelections;
  /** Натуральные значения из листа (`stats.*.score`). */
  natural: Record<AbilityCode, number>;
  /** Сколько уже прибавлено по выбору игрока. */
  totals: Record<AbilityCode, number>;
  canEdit: boolean;
  onChange: (next: IncreaseSelections) => void;
  /** Заголовок рисует вызывающая сторона (кнопка-раскрывашка). */
  hideHeader?: boolean;
}

const mod = (score: number) => Math.floor((score - 10) / 2);
const signed = (value: number) => (value > 0 ? `+${value}` : String(value));

const selectorClass =
  'anime-input h-7 py-0 px-1.5 text-xs w-full max-w-[168px] disabled:opacity-60';

/**
 * «Увеличение характеристик»: одно место, где видно все прибавки к
 * характеристикам — от расы, черт и повышений класса.
 *
 * Игрок вводит только натуральные значения (очки или кубы), а здесь выбирает,
 * куда идёт каждая прибавка. Итог сразу уходит в лист и складывается с
 * натуральным значением; само натуральное значение не меняется.
 */
export const AbilityIncreasePanel: React.FC<AbilityIncreasePanelProps> = ({
  increases,
  selections,
  natural,
  totals,
  canEdit,
  onChange,
  hideHeader = false,
}) => {
  const pending = useMemo(() => hasPendingChoices(increases, selections), [increases, selections]);
  const bySource = useMemo(() => {
    const order = ['race', 'background', 'feat', 'class', 'manual'] as const;
    const labels: Record<string, string> = {
      race: 'Раса',
      background: 'Предыстория',
      feat: 'Черты',
      class: 'Класс',
      manual: 'Другое',
    };
    return order
      .map((source) => ({
        source,
        label: labels[source],
        items: increases.filter((increase) => increase.source === source),
      }))
      .filter((group) => group.items.length > 0);
  }, [increases]);

  const patch = (increase: AbilityIncrease, partIndex: number, code: AbilityCode | null) => {
    onChange({
      ...selections,
      [increase.id]: withChoice(increase, selections[increase.id], partIndex, code),
    });
  };

  const chooseVariant = (increase: AbilityIncrease, variantKey: string) => {
    const next = withVariant(increase, variantKey);
    const variant = increase.variants?.find((item) => item.key === variantKey);
    if (variant && variant.parts.length > 0) {
      // Фиксированные части нового варианта сразу заполняем.
      let filled = next;
      variant.parts.forEach((part, index) => {
        if (part.allowed.length === 1) {
          filled = withChoice(increase, filled, index, part.allowed[0]);
        }
      });
      onChange({ ...selections, [increase.id]: filled });
      return;
    }
    onChange({ ...selections, [increase.id]: next });
  };

  return (
    <div className="space-y-3">
      <div className={`flex flex-wrap items-baseline gap-2 ${hideHeader ? 'justify-end' : ''}`}>
        {hideHeader ? null : (
          <h3 className="text-xs uppercase tracking-wide text-muted">Увеличение характеристик</h3>
        )}
        <span className="text-[11px] text-muted">
          натуральное значение + прибавки = текущее
        </span>
        {pending ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-warning">
            <AlertTriangle className="w-3 h-3" /> есть невыбранные прибавки
          </span>
        ) : null}
      </div>

      {increases.length === 0 ? (
        <p className="text-[11px] text-muted">
          Прибавок пока нет: выберите расу, черту или поднимите уровень класса.
        </p>
      ) : (
        <div className="space-y-2">
          {bySource.map((group) => (
            <div key={group.source} className="space-y-1.5">
              <div className="text-[10px] uppercase tracking-wide text-primary/80">{group.label}</div>
              {group.items.map((increase) => {
                const variant = selectedVariant(increase, selections[increase.id]);
                const parts = partsOf(increase, selections[increase.id]);
                const codes = chosenCodes(increase, selections[increase.id]);
                return (
                  <div
                    key={increase.id}
                    className="rim-card px-2.5 py-2 space-y-1.5"
                    title={increase.detail}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-text">{increase.label}</span>
                      {!increase.variants?.length && increase.parts.length === 0 ? (
                        <span className="text-[11px] text-warning">нет данных</span>
                      ) : null}
                    </div>

                    {increase.variants && increase.variants.length > 0 ? (
                      <div className="flex flex-wrap gap-1">
                        {increase.variants.map((option) => (
                          <button
                            key={option.key}
                            type="button"
                            disabled={!canEdit}
                            onClick={() => chooseVariant(increase, option.key)}
                            className={`h-6 px-2 text-[11px] border transition-colors ${
                              variant?.key === option.key
                                ? 'border-primary/60 bg-primary/15 text-text'
                                : 'border-border text-secondary hover:text-text'
                            }`}
                          >
                            {option.label}
                          </button>
                        ))}
                      </div>
                    ) : null}

                    {parts.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {parts.map((part, index) => {
                          const selected = codes[index] ?? null;
                          const fixed = part.allowed.length === 1;
                          return (
                            <div key={`${increase.id}-${index}`} className="flex items-center gap-1.5">
                              <span
                                className={`hud-keycap text-[11px] ${
                                  part.amount < 0 ? 'text-negative' : 'text-accent'
                                }`}
                              >
                                {signed(part.amount)}
                              </span>
                              {fixed ? (
                                <span className="text-[11px] text-secondary">
                                  {ABILITY_META[part.allowed[0]].shortRu}
                                </span>
                              ) : (
                                <select
                                  value={selected ?? ''}
                                  disabled={!canEdit}
                                  onChange={(event) =>
                                    patch(
                                      increase,
                                      index,
                                      (event.target.value || null) as AbilityCode | null
                                    )
                                  }
                                  className={selectorClass}
                                >
                                  <option value="">— характеристика —</option>
                                  {part.allowed.map((code) => (
                                    <option key={code} value={code}>
                                      {ABILITY_META[code].fullRu}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}

                    {variant?.featSlot ? (
                      <div className="text-[11px] text-muted">
                        Прибавки нет — вместо неё берите черту (черта добавит своё «+1»).
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}

      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
        {ABILITY_ORDER.map((code) => {
          const bonus = totals[code] ?? 0;
          const base = natural[code] ?? 10;
          const current = base + bonus;
          return (
            <div key={code} className="sheet-frame px-2 py-1.5 text-center">
              <div className="text-[10px] font-semibold text-muted">
                {ABILITY_META[code].shortRu}
              </div>
              <div className="font-anime text-sm text-text leading-tight">
                {base}
                {bonus !== 0 ? <span className="text-[11px] text-accent"> {signed(bonus)}</span> : null}
                <span className="text-muted/70"> → </span>
                <span className="font-semibold">{current}</span>
              </div>
              <div className="text-[10px] text-muted font-mono">
                {signed(mod(current))}
              </div>
            </div>
          );
        })}
      </div>

      <p className="flex items-start gap-1.5 text-[11px] text-muted leading-snug">
        <Sparkles className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-px" />
        <span>
          Натуральное значение — то, что вы распределили очками или выкинули на кубах; здесь
          оно не меняется. Текущее значение (с прибавками) лист использует для модификаторов,
          спасбросков и навыков. Если у черты «+1 на выбор», прибавка сразу падает в вашу самую
          высокую характеристику — переставьте, если нужно.
        </span>
      </p>
    </div>
  );
};
