import React, { useEffect, useMemo, useState } from 'react';
import { Dices, RotateCcw, Save, Sparkles } from 'lucide-react';
import {
  ABILITY_CODES,
  DEFAULT_BUDGET,
  POINT_BUY_COST,
  POINT_BUY_MAX,
  POINT_BUY_MIN,
  type AbilitySetMeta,
  type AbilitySetMode,
  emptyPointBuyScores,
  pointBuyRemaining,
  pointBuySpent,
  sumScores,
} from '../../lib/abilityScores';
import { ABILITY_META, type AbilityCode } from '../../lib/lssSheetParser';

interface AbilityScoreBuilderProps {
  /** Что лежит в листе; null — лист ещё не знает про набор. */
  meta: AbilitySetMeta | null;
  /** Текущая база характеристик из `stats.*.score`. */
  baseScores: Record<AbilityCode, number>;
  canEdit: boolean;
  /**
   * Текущие значения из листа (натуральное + прибавки расы, черт и класса).
   * Панель показывает их рядом с натуральными, чтобы было видно, что даёт
   * каждая прибавка.
   */
  currentScores?: Record<AbilityCode, number>;
  /** Пишет набор в лист: режим, оба набора и итоговые значения. */
  onCommit: (next: AbilitySetMeta) => void;
}

const costOfDelta = (from: number, to: number): number =>
  (POINT_BUY_COST[to] ?? 0) - (POINT_BUY_COST[from] ?? 0);

/**
 * Набор характеристик: очки по правилам или наши броски 4к6.
 *
 * Панель ничего не решает сама — она собирает набор и отдаёт его в лист.
 * В `stats.*.score` попадает только выбранный режим, поэтому переключение
 * «Обычные / Наши броски» не уничтожает второй набор: вернуться можно в любой
 * момент.
 */
export const AbilityScoreBuilder: React.FC<AbilityScoreBuilderProps> = ({
  meta,
  baseScores,
  canEdit,
  currentScores,
  onCommit,
}) => {
  const initial = useMemo<AbilitySetMeta>(() => {
    const fallback: Record<AbilityCode, number> = { ...baseScores };
    return (
      meta ?? {
        mode: 'pointbuy',
        budget: DEFAULT_BUDGET,
        pointBuy: { ...fallback },
        rolled: { ...fallback },
      }
    );
  }, [meta, baseScores]);

  const [mode, setMode] = useState<AbilitySetMode>(initial.mode);
  const [budget, setBudget] = useState(initial.budget);
  const [pointBuy, setPointBuy] = useState(initial.pointBuy);
  const [rolled, setRolled] = useState(initial.rolled);
  const [lastRoll, setLastRoll] = useState<Record<AbilityCode, number[]> | null>(null);

  // Подпись набора вместо самого объекта: родитель присылает новый объект на
  // каждый рендер, и синхронизация по ссылке стирала бы то, что игрок только
  // что вписал в поля «наших бросков» (лист перерисовывается на каждое
  // сохранение и тост).
  const signature = [
    initial.mode,
    initial.budget,
    ...ABILITY_CODES.map((code) => initial.pointBuy[code]),
    ...ABILITY_CODES.map((code) => initial.rolled[code]),
  ].join('|');

  useEffect(() => {
    setMode(initial.mode);
    setBudget(initial.budget);
    setPointBuy(initial.pointBuy);
    setRolled(initial.rolled);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const spent = pointBuySpent(pointBuy);
  const remaining = pointBuyRemaining(pointBuy, budget);
  const rolledSum = sumScores(rolled);

  const commit = (next: Partial<AbilitySetMeta> = {}) => {
    onCommit({
      mode: next.mode ?? mode,
      budget: next.budget ?? budget,
      pointBuy: next.pointBuy ?? pointBuy,
      rolled: next.rolled ?? rolled,
    });
  };

  const adjustPointBuy = (code: AbilityCode, delta: number) => {
    const current = pointBuy[code];
    const target = Math.min(POINT_BUY_MAX, Math.max(POINT_BUY_MIN, current + delta));
    if (target === current) return;
    if (costOfDelta(current, target) > remaining) return;
    setPointBuy({ ...pointBuy, [code]: target });
  };

  /** Бросок для одной характеристики: тот же 4к6↓, что и за столом. */
  const rollOne = (code: AbilityCode) => {
    const dice = [0, 0, 0, 0].map(() => 1 + Math.floor(Math.random() * 6));
    const value = dice.reduce((a, b) => a + b, 0) - Math.min(...dice);
    setRolled((prev) => ({ ...prev, [code]: value }));
    setLastRoll((prev) => ({ ...(prev ?? ({} as Record<AbilityCode, number[]>)), [code]: dice }));
  };

  const rollAll = () => {
    const nextRolled = { ...rolled };
    const nextLast = { ...(lastRoll ?? ({} as Record<AbilityCode, number[]>)) };
    for (const code of ABILITY_CODES) {
      const dice = [0, 0, 0, 0].map(() => 1 + Math.floor(Math.random() * 6));
      nextRolled[code] = dice.reduce((a, b) => a + b, 0) - Math.min(...dice);
      nextLast[code] = dice;
    }
    setRolled(nextRolled);
    setLastRoll(nextLast);
  };

  const activeScores = mode === 'pointbuy' ? pointBuy : rolled;
  const previewMod = (score: number) => Math.floor((score - 10) / 2);
  const currentOf = (code: AbilityCode, natural: number) =>
    currentScores?.[code] ?? natural;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex items-center border border-border bg-bg p-0.5">
          {(
            [
              { id: 'pointbuy' as const, label: 'Обычные условия (очки)' },
              { id: 'rolled' as const, label: 'Наши броски (4к6)' },
            ] satisfies Array<{ id: AbilitySetMode; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setMode(tab.id);
                // Переключение сразу пишет набор в лист: иначе в характеристиках
                // останутся старые числа, и непонятно, какой режим действует.
                commit({ mode: tab.id });
              }}
              className={`h-7 px-2.5 text-xs transition-colors ${
                mode === tab.id ? 'bg-raised text-text font-medium' : 'text-muted hover:text-text'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {mode === 'pointbuy' ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted">Бюджет</span>
            <input
              type="number"
              min={6}
              max={60}
              value={budget}
              disabled={!canEdit}
              onChange={(e) => {
                const next = Math.max(6, Math.min(60, Number(e.target.value) || DEFAULT_BUDGET));
                setBudget(next);
                commit({ budget: next });
              }}
              className="anime-input w-14 py-0.5 px-1.5 text-center font-mono"
            />
            <span className="text-muted">очков</span>
            <span
              className={`font-mono font-bold ${
                remaining < 0 ? 'text-rose-300' : remaining === 0 ? 'text-emerald-300' : 'text-accent'
              }`}
            >
              {spent} / {budget}
            </span>
            {remaining > 0 && (
              <span className="text-muted">осталось {remaining}</span>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={rollAll}
              disabled={!canEdit}
              className="h-7 px-2.5 inline-flex items-center gap-1.5 border border-accent/40 bg-accent/15 text-accent text-xs hover:bg-accent/25 disabled:opacity-50"
              title="Бросить 4к6 для всех шести характеристик, меньший куб в отброс"
            >
              <Dices className="w-3.5 h-3.5" />
              <span>Бросить все</span>
            </button>
            <span className="text-muted">
              сумма <span className="font-mono font-bold text-text">{rolledSum}</span>
            </span>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {ABILITY_CODES.map((code) => {
          const value = activeScores[code];
          const cost = POINT_BUY_COST[value];
          const canUp =
            mode === 'pointbuy' && value < POINT_BUY_MAX && costOfDelta(value, value + 1) <= remaining;
          const dice = lastRoll?.[code];
          return (
            <div key={code} className="sheet-frame p-2 text-center space-y-1">
              <div className="text-[11px] font-semibold text-muted" title={ABILITY_META[code].fullRu}>
                {ABILITY_META[code].shortRu}
              </div>

              {mode === 'pointbuy' ? (
                <div className="flex items-center justify-center gap-1">
                  <button
                    type="button"
                    disabled={!canEdit || value <= POINT_BUY_MIN}
                    onClick={() => adjustPointBuy(code, -1)}
                    className="w-5 h-6 border border-border bg-surface text-xs font-bold hover:border-primary disabled:opacity-40"
                  >
                    −
                  </button>
                  <span className="font-anime font-semibold text-lg leading-none text-text w-7">
                    {value}
                  </span>
                  <button
                    type="button"
                    disabled={!canEdit || !canUp}
                    onClick={() => adjustPointBuy(code, 1)}
                    className="w-5 h-6 border border-border bg-surface text-xs font-bold hover:border-primary disabled:opacity-40"
                  >
                    +
                  </button>
                </div>
              ) : (
                <div className="space-y-1">
                  <input
                    type="number"
                    min={3}
                    max={20}
                    value={value}
                    disabled={!canEdit}
                    onChange={(e) => {
                      const next = Math.max(3, Math.min(20, Number(e.target.value) || 10));
                      setRolled({ ...rolled, [code]: next });
                    }}
                    className="anime-input w-full py-0.5 px-1 text-center font-anime font-semibold text-sm"
                  />
                  <button
                    type="button"
                    disabled={!canEdit}
                    onClick={() => rollOne(code)}
                    className="w-full py-0.5 inline-flex items-center justify-center gap-1 border border-accent/40 bg-accent/10 text-accent text-[11px] hover:bg-accent/20 disabled:opacity-50"
                    title="4к6, меньший куб в отброс"
                  >
                    <Dices className="w-3 h-3" />
                    <span>4к6↓</span>
                  </button>
                  {dice && (
                    <div className="text-[11px] text-muted font-mono">
                      {dice.join('·')}
                      <span className="text-muted/60"> → {value}</span>
                    </div>
                  )}
                </div>
              )}

              <div className="text-[10px] uppercase tracking-wide text-muted/70">натуральное</div>
              <div className="text-[11px] text-muted">
                мод{' '}
                <span className="font-mono text-text">{previewMod(value) >= 0 ? '+' : ''}{previewMod(value)}</span>
                {mode === 'pointbuy' && cost !== undefined && (
                  <span className="text-muted/60"> · {cost} очк.</span>
                )}
              </div>
              {(() => {
                const current = currentOf(code, value);
                const delta = current - value;
                if (!currentScores || delta === 0) return null;
                return (
                  <div className="text-[11px] text-accent leading-tight">
                    текущее <span className="font-mono font-semibold">{current}</span>
                    <span className="text-muted/70"> ({delta > 0 ? `+${delta}` : delta})</span>
                    <div className="text-[10px] text-muted/70 font-mono">
                      мод {previewMod(current) >= 0 ? '+' : ''}{previewMod(current)}
                    </div>
                  </div>
                );
              })()}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
        <Sparkles className="w-3.5 h-3.5 text-amber-300" />
        <span>
          Здесь только натуральные значения — то, что вы распределили очками или выкинули на
          кубах. Прибавки от расы, черт и класса выбираются в разделе «Класс и происхождение»
          и считаются поверх базы.
        </span>
        {canEdit && (
          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (mode === 'pointbuy') setPointBuy(emptyPointBuyScores());
                else setRolled({ ...emptyPointBuyScores() });
              }}
              className="h-7 px-2.5 inline-flex items-center gap-1.5 border border-border text-xs text-secondary hover:text-text"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Сброс</span>
            </button>
            <button
              type="button"
              onClick={() => commit()}
              className="anime-btn-primary h-7 px-3 inline-flex items-center gap-1.5 text-xs"
              title="Записать набор в характеристики листа"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Вписать в лист</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
