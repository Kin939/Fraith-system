import React from 'react';
import { Settings2, Shield, Sparkles } from 'lucide-react';
import { ModalPortal } from '../common/ModalPortal';

interface AbilitySettingsModalProps {
  /** Полное название характеристики: «Сила». */
  abilityLabel: string;
  /** Значение, которое стоит в листе (натуральное, без прибавок). */
  baseScore: number;
  /** Итог с прибавками — то, от чего считаются модификаторы. */
  score: number;
  mod: number;
  saveProf: boolean;
  saveBonus: number;
  skills: Array<{ key: string; labelRu: string; profLevel: 0 | 1 | 2; total: number }>;
  canEdit: boolean;
  /** Режим правки числового значения (кнопка «Изменить значение»). */
  editScores: boolean;
  onToggleEditScores: () => void;
  onScoreChange: (next: number) => void;
  onToggleSave: () => void;
  onCycleSkill: (key: string) => void;
  onClose: () => void;
}

const signed = (value: number) => (value >= 0 ? `+${value}` : String(value));
const profMark = (level: 0 | 1 | 2) => (level === 2 ? '◆' : level === 1 ? '●' : '○');
const profTitle = (level: 0 | 1 | 2) =>
  level === 2 ? 'Компетентность' : level === 1 ? 'Владение' : 'Нет владения';

/**
 * Настройка одной характеристики из её плашки в листе.
 *
 * Раньше шестерёнка только переключала правку числа, а владение навыками
 * приходилось искать в списке под характеристикой. Теперь здесь собрано всё
 * сразу: значение, владение спасброском и навыки этой характеристики — их можно
 * добавить вручную, кликом по ромбику (○ → ● → ◆).
 */
export const AbilitySettingsModal: React.FC<AbilitySettingsModalProps> = ({
  abilityLabel,
  baseScore,
  score,
  mod,
  saveProf,
  saveBonus,
  skills,
  canEdit,
  editScores,
  onToggleEditScores,
  onScoreChange,
  onToggleSave,
  onCycleSkill,
  onClose,
}) => (
  <ModalPortal
    open
    onClose={onClose}
    label={`Настройка характеристики: ${abilityLabel}`}
    className="glass-panel neon-border hud-cut w-full max-w-md p-5 space-y-4 max-h-[88vh] overflow-y-auto"
  >
    <div className="flex items-start justify-between gap-2">
      <div>
        <h3 className="font-anime font-semibold text-base text-primary flex items-center gap-2">
          <Settings2 className="w-4 h-4" strokeWidth={1.75} />
          {abilityLabel}
        </h3>
        <p className="text-[11px] text-muted mt-0.5">
          Значение, владение спасброском и навыки — всё в одном месте
        </p>
      </div>
      <button
        type="button"
        onClick={onClose}
        className="h-7 px-2.5 border border-border text-[11px] text-secondary hover:text-text"
      >
        Готово
      </button>
    </div>

    <div className="sheet-frame p-3 space-y-2">
      <div className="flex items-center justify-between text-[11px] text-muted">
        <span>Значение</span>
        <span className="font-mono">
          натуральное <span className="text-text">{baseScore}</span> · текущее{' '}
          <span className="text-accent">{score}</span> · мод{' '}
          <span className="text-text">{signed(mod)}</span>
        </span>
      </div>
      {canEdit ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onScoreChange(baseScore - 1)}
            className="w-7 h-7 bg-surface border border-border text-sm font-bold hover:border-primary"
          >
            −
          </button>
          <input
            type="number"
            min={1}
            max={30}
            value={baseScore}
            onChange={(event) => {
              const parsed = Number(event.target.value);
              if (Number.isFinite(parsed)) onScoreChange(parsed);
            }}
            className="anime-input w-16 py-0.5 px-1 text-center font-anime font-semibold text-sm"
          />
          <button
            type="button"
            onClick={() => onScoreChange(baseScore + 1)}
            className="w-7 h-7 bg-surface border border-border text-sm font-bold hover:border-primary"
          >
            +
          </button>
          <button
            type="button"
            onClick={onToggleEditScores}
            className={`h-7 px-2.5 text-[11px] border transition-colors ${
              editScores
                ? 'border-accent/60 bg-accent/15 text-accent'
                : 'border-border text-secondary hover:text-text'
            }`}
            title="Показывать поля правки прямо в плашке"
          >
            {editScores ? 'Правка в плашке вкл.' : 'Правка в плашке'}
          </button>
        </div>
      ) : (
        <div className="text-[11px] text-muted">Только просмотр — правьте лист в режиме игрока.</div>
      )}
    </div>

    <div className="space-y-1.5">
      <div className="text-[10px] uppercase tracking-wide text-primary/80">Владения</div>

      <button
        type="button"
        disabled={!canEdit}
        onClick={onToggleSave}
        className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 text-xs border transition-colors ${
          saveProf
            ? 'border-accent/50 bg-accent/12 text-accent'
            : 'border-border text-secondary hover:text-text'
        }`}
        title="Владение спасброском"
      >
        <span className="flex items-center gap-2">
          <Shield className="w-3.5 h-3.5" strokeWidth={1.5} />
          Спасбросок {abilityLabel.toLowerCase()}
          <span className="font-mono text-[11px]">{saveProf ? '●' : '○'}</span>
        </span>
        <span className="font-mono text-[11px]">{signed(saveBonus)}</span>
      </button>

      {skills.length === 0 ? (
        <div className="text-[11px] text-muted">За этой характеристикой навыков нет.</div>
      ) : (
        skills.map((skill) => (
          <button
            key={skill.key}
            type="button"
            disabled={!canEdit}
            onClick={() => onCycleSkill(skill.key)}
            className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 text-xs border transition-colors ${
              skill.profLevel > 0
                ? 'border-primary/50 bg-primary/12 text-text'
                : 'border-border text-muted hover:text-text'
            }`}
            title={`${profTitle(skill.profLevel)} — клик переключает ○ → ● → ◆`}
          >
            <span className="flex items-center gap-2">
              <span
                className={
                  skill.profLevel === 2
                    ? 'text-amber-300'
                    : skill.profLevel === 1
                      ? 'text-primary'
                      : 'text-muted/60'
                }
              >
                {profMark(skill.profLevel)}
              </span>
              {skill.labelRu}
              <span className="text-[10px] text-muted">{profTitle(skill.profLevel)}</span>
            </span>
            <span className="font-mono text-[11px]">{signed(skill.total)}</span>
          </button>
        ))
      )}

      <p className="flex items-start gap-1.5 text-[11px] text-muted leading-snug pt-1">
        <Sparkles className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-px" />
        <span>
          Навыки от класса, расы и предыстории приходят сюда сами — точка владения встаёт
          автоматически. Этой кнопкой их можно поправить руками.
        </span>
      </p>
    </div>
  </ModalPortal>
);
