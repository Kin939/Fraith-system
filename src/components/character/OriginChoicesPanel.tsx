import React, { useMemo, useState } from 'react';
import { Backpack, Check } from 'lucide-react';
import {
  LANGUAGE_SUGGESTIONS,
  TOOL_SUGGESTIONS,
  type OriginChoice,
  type OriginSelections,
} from '../../lib/originChoices';

interface OriginChoicesPanelProps {
  choices: OriginChoice[];
  selections: OriginSelections;
  /** Навыки, которые предыстория даёт без выбора. */
  fixedSkills: Array<{ key: string; label: string }>;
  canEdit: boolean;
  onChange: (next: OriginSelections) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  class: 'Класс',
  race: 'Раса',
  background: 'Предыстория',
};

const toggleValue = (list: string[], value: string, limit: number): string[] => {
  if (list.includes(value)) return list.filter((item) => item !== value);
  if (limit <= 1) return [value];
  if (list.length >= limit) return [...list.slice(0, limit - 1), value];
  return [...list, value];
};

/**
 * Владения от происхождения и класса: навыки — чипами, инструменты и языки —
 * списком с подсказками. Всё сразу пишется в лист: навыки в свои флаги,
 * инструменты и языки — строками в блок «Владения и языки».
 */
export const OriginChoicesPanel: React.FC<OriginChoicesPanelProps> = ({
  choices,
  selections,
  fixedSkills,
  canEdit,
  onChange,
}) => {
  const grouped = useMemo(() => {
    const order = ['class', 'race', 'background'] as const;
    return order
      .map((source) => ({ source, items: choices.filter((choice) => choice.source === source) }))
      .filter((group) => group.items.length > 0);
  }, [choices]);

  const setValues = (choice: OriginChoice, values: string[]) => {
    onChange({ ...selections, [choice.id]: values });
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="text-xs uppercase tracking-wide text-muted">Владения и языки</h3>
        <span className="text-[11px] text-muted">
          выборы от класса, расы и предыстории
        </span>
      </div>

      {choices.length === 0 && fixedSkills.length === 0 ? (
        <p className="text-[11px] text-muted">
          Пока нечего выбирать: отметьте класс, расу и предысторию.
        </p>
      ) : null}

      {fixedSkills.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] uppercase tracking-wide text-primary/80">
            Предыстория даёт
          </span>
          {fixedSkills.map((skill) => (
            <span
              key={skill.key}
              className="h-6 px-2 inline-flex items-center gap-1 border border-positive/40 bg-positive/10 text-[11px] text-text"
              title="Записывается в навыки листа автоматически"
            >
              <Check className="w-3 h-3 text-positive" strokeWidth={2} />
              {skill.label}
            </span>
          ))}
        </div>
      ) : null}

      {grouped.map((group) => (
        <div key={group.source} className="space-y-1.5">
          <div className="text-[10px] uppercase tracking-wide text-primary/80">
            {SOURCE_LABELS[group.source]}
          </div>
          {group.items.map((choice) => {
            const picked = selections[choice.id] ?? [];
            const complete = picked.length >= choice.count;
            return (
              <div key={choice.id} className="rim-card px-2.5 py-2 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Backpack className="w-3.5 h-3.5 text-accent" strokeWidth={1.5} />
                  <span className="text-xs text-text">{choice.label}</span>
                  <span className="font-mono text-[11px] text-muted">
                    {picked.length}/{choice.count}
                  </span>
                  {complete ? (
                    <Check className="w-3.5 h-3.5 text-positive" strokeWidth={2} />
                  ) : (
                    <span className="text-[11px] text-warning">выберите</span>
                  )}
                  {choice.hint ? (
                    <span className="text-[10px] text-muted/80">{choice.hint}</span>
                  ) : null}
                </div>

                {choice.skills ? (
                  <div className="flex flex-wrap gap-1">
                    {choice.skills.map((skill) => {
                      const active = picked.includes(skill.key);
                      return (
                        <button
                          key={skill.key}
                          type="button"
                          disabled={!canEdit}
                          onClick={() => setValues(choice, toggleValue(picked, skill.key, choice.count))}
                          title={skill.label}
                          className={`h-6 px-2 text-[11px] border transition-colors ${
                            active
                              ? 'border-primary/60 bg-primary/15 text-text'
                              : 'border-border text-secondary hover:text-text'
                          } ${canEdit ? '' : 'opacity-70 cursor-not-allowed'}`}
                        >
                          {skill.label}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <ToolLanguagePicker
                    choice={choice}
                    picked={picked}
                    canEdit={canEdit}
                    onChange={(values) => setValues(choice, values)}
                  />
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
};

/** Инструменты и языки: готовые подсказки плюс свой вариант. */
const ToolLanguagePicker: React.FC<{
  choice: OriginChoice;
  picked: string[];
  canEdit: boolean;
  onChange: (values: string[]) => void;
}> = ({ choice, picked, canEdit, onChange }) => {
  const [custom, setCustom] = useState('');
  const suggestions = choice.kind === 'language' ? LANGUAGE_SUGGESTIONS : TOOL_SUGGESTIONS;

  const add = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const next = toggleValue(picked, trimmed, choice.count);
    onChange(next);
    setCustom('');
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap gap-1">
        {suggestions.slice(0, 12).map((option) => {
          const active = picked.includes(option);
          return (
            <button
              key={option}
              type="button"
              disabled={!canEdit}
              onClick={() => add(option)}
              className={`h-6 px-2 text-[11px] border transition-colors ${
                active
                  ? 'border-primary/60 bg-primary/15 text-text'
                  : 'border-border text-secondary hover:text-text'
              } ${canEdit ? '' : 'opacity-70 cursor-not-allowed'}`}
            >
              {option}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-1.5">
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
          placeholder={choice.kind === 'language' ? 'свой язык' : 'свой инструмент'}
          className="anime-input h-7 py-0 px-2 text-xs w-full max-w-[220px]"
        />
        <button
          type="button"
          disabled={!canEdit || custom.trim() === ''}
          onClick={() => add(custom)}
          className="h-7 px-2 text-[11px] border border-border text-secondary hover:text-text disabled:opacity-50"
        >
          Добавить
        </button>
      </div>
      {picked.length > 0 ? (
        <div className="text-[11px] text-muted">
          Выбрано: <span className="text-text">{picked.join(', ')}</span>
        </div>
      ) : (
        <div className="text-[11px] text-muted/80">
          {choice.count > 1 ? `нужно выбрать ${choice.count}` : 'нужно выбрать один'} — выбранное
          попадёт в блок «Владения и языки».
        </div>
      )}
    </div>
  );
};
