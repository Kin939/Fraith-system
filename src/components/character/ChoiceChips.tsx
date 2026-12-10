import React, { useState } from 'react';
import { Check, Plus, Sparkles } from 'lucide-react';
import {
  LANGUAGE_SUGGESTIONS,
  TOOL_SUGGESTIONS,
  type ChoiceOption,
  type ChoiceSpec,
} from '../../lib/originProfs';

interface ChoiceChipsProps {
  spec: ChoiceSpec;
  value: string[];
  canEdit: boolean;
  onChange: (next: string[]) => void;
  /** Для расовой черты: названия черт из справочника. */
  featNames?: string[];
}

const toggleValue = (list: string[], item: string, limit: number): string[] => {
  if (list.includes(item)) return list.filter((entry) => entry !== item);
  if (limit <= 1) return [item];
  if (list.length >= limit) return [...list.slice(0, limit - 1), item];
  return [...list, item];
};

const suggestionsFor = (spec: ChoiceSpec): string[] => {
  if (spec.kind === 'language') return LANGUAGE_SUGGESTIONS;
  if (spec.kind === 'tool') return TOOL_SUGGESTIONS;
  return [];
};

/**
 * Один выбор происхождения: навыки — чипами, языки и инструменты — чипами с
 * подсказками и своим вариантом, расовая черта — списком черт, выборочная
 * особенность — свободным значением, если вариантов в тексте нет.
 *
 * Выбор сразу уходит в лист, кнопки «применить» нет.
 */
export const ChoiceChips: React.FC<ChoiceChipsProps> = ({
  spec,
  value,
  canEdit,
  onChange,
  featNames,
}) => {
  const [custom, setCustom] = useState('');
  const complete = value.length >= spec.count;

  const add = (raw: string) => {
    const item = raw.trim();
    if (!item) return;
    onChange(toggleValue(value, item, spec.count));
    setCustom('');
  };

  const labelOf = (item: string): string =>
    spec.options?.find((option) => option.value === item)?.label ?? item;

  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-secondary">{spec.label}</span>
        <span className="font-mono text-[10px] text-muted">{value.length}/{spec.count}</span>
        {complete ? (
          <Check className="w-3 h-3 text-positive" strokeWidth={2} />
        ) : (
          <span className="text-[10px] text-warning">выберите</span>
        )}
        {spec.hint ? (
          <span className="min-w-0 max-w-full truncate text-[10px] text-muted/70" title={spec.hint}>
            {spec.hint}
          </span>
        ) : null}
      </div>

      {spec.kind === 'feat' && featNames ? (
        <select
          value={value[0] ?? ''}
          disabled={!canEdit}
          onChange={(event) => onChange(event.target.value ? [event.target.value] : [])}
          className="anime-input h-7 py-0 px-1.5 text-xs w-full max-w-[280px]"
        >
          <option value="">— черта из справочника —</option>
          {featNames.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      ) : spec.options && spec.options.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {spec.options.map((option: ChoiceOption) => {
            const active = value.includes(option.value);
            return (
              <button
                key={option.value}
                type="button"
                disabled={!canEdit}
                onClick={() => onChange(toggleValue(value, option.value, spec.count))}
                title={option.value}
                className={`h-6 px-2 text-[11px] border transition-colors ${
                  active
                    ? 'border-primary/60 bg-primary/15 text-text'
                    : 'border-border text-secondary hover:text-text'
                } ${canEdit ? '' : 'opacity-70 cursor-not-allowed'}`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          {suggestionsFor(spec).slice(0, 8).map((option) => (
            <button
              key={option}
              type="button"
              disabled={!canEdit}
              onClick={() => add(option)}
              className="h-6 px-2 text-[11px] border border-border text-secondary hover:text-text"
            >
              {labelOf(option)}
            </button>
          ))}
          <div className="flex items-center gap-1">
            <input
              value={custom}
              disabled={!canEdit}
              onChange={(event) => setCustom(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  add(custom);
                }
              }}
              placeholder={spec.kind === 'feature' ? 'свой вариант' : 'свой вариант'}
              className="anime-input h-6 py-0 px-1.5 text-[11px] w-[150px]"
            />
            <button
              type="button"
              disabled={!canEdit || custom.trim() === ''}
              onClick={() => add(custom)}
              className="h-6 w-6 inline-flex items-center justify-center border border-border text-secondary hover:text-text disabled:opacity-40"
              title="Добавить"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>
        </div>
      )}

      {value.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted">
          <Sparkles className="w-3 h-3 text-amber-300" strokeWidth={1.5} />
          {value.map((item) => (
            <button
              key={item}
              type="button"
              disabled={!canEdit}
              onClick={() => onChange(value.filter((entry) => entry !== item))}
              title="Убрать"
              className="border border-border/70 px-1 text-text/90 hover:border-negative/60 hover:text-negative"
            >
              {labelOf(item)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};
