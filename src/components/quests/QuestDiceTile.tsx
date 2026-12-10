import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Dices, RotateCcw } from 'lucide-react';
import { questTileCssVars } from '../../lib/questStyle';
import type { Quest } from '../../lib/types';

interface QuestDiceTileProps {
  /** Акцент берём у выбранного квеста — плитка живёт в его палитре. */
  quest?: Quest | null;
}

interface RollRecord {
  id: number;
  die: number;
  rolls: number[];
  modifier: number;
  total: number;
  at: string;
}

const DICE = [4, 6, 8, 10, 12, 20, 100] as const;
const HISTORY_LIMIT = 6;
const STORAGE_KEY = 'fraith.quests.dice-modifier';

function readModifier(): number {
  if (typeof window === 'undefined') return 0;
  const raw = Number(window.localStorage.getItem(STORAGE_KEY));
  return Number.isFinite(raw) ? Math.max(-20, Math.min(20, Math.trunc(raw))) : 0;
}

function rollDie(sides: number): number {
  return 1 + Math.floor(Math.random() * sides);
}

function formatTime(date: Date): string {
  return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Плитка «Броски» — та же геометрия и палитра, что у плиток квестов, но без
 * содержимого квеста: только кости, модификатор и последние результаты.
 * Живёт справа от списка, чтобы бросок был под рукой, пока читаешь квест.
 */
export const QuestDiceTile: React.FC<QuestDiceTileProps> = ({ quest }) => {
  const [modifier, setModifier] = useState(readModifier);
  const [history, setHistory] = useState<RollRecord[]>([]);
  const [pulse, setPulse] = useState(0);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, String(modifier));
    } catch {
      // приватный режим — модификатор просто не переживёт перезагрузку
    }
  }, [modifier]);

  // Без выбранного квеста плитка берёт нейтральный «стальной» акцент.
  const style = useMemo(
    () =>
      quest
        ? questTileCssVars(quest)
        : questTileCssVars({
            status: 'available',
            tileStyle: { accent: '#94a3b8', emblem: null, pattern: 'none', isImportant: false },
          }),
    [quest]
  );

  const roll = useCallback(
    (sides: number) => {
      const value = rollDie(sides);
      const record: RollRecord = {
        id: Date.now() + Math.random(),
        die: sides,
        rolls: [value],
        modifier,
        total: value + modifier,
        at: formatTime(new Date()),
      };
      setHistory((prev) => [record, ...prev].slice(0, HISTORY_LIMIT));
      setPulse((prev) => prev + 1);
    },
    [modifier]
  );

  const last = history[0] ?? null;

  return (
    <div
      className="quest-tile flex flex-col text-left overflow-hidden"
      style={{ ...style, '--q-media': '0px' } as React.CSSProperties}
    >
      <span aria-hidden className="quest-tile__rail" />

      <div className="relative z-10 flex items-center justify-between gap-2 px-3 pt-3">
        <span className="inline-flex items-center gap-2 text-[11px] uppercase tracking-wide text-[var(--q-text-soft)]">
          <Dices className="w-3.5 h-3.5 text-[var(--q-accent)]" strokeWidth={1.6} />
          Броски
        </span>
        {history.length > 0 && (
          <button
            type="button"
            onClick={() => setHistory([])}
            className="text-[var(--q-text-muted)] hover:text-[var(--q-text)] transition-colors"
            title="Очистить историю"
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.6} />
          </button>
        )}
      </div>

      {/* Результат последнего броска */}
      <div className="relative z-10 px-3 pt-2 pb-3">
        <div
          key={pulse}
          className="font-medium tabular-nums leading-none text-[var(--q-text)] text-3xl"
          aria-live="polite"
        >
          {last ? last.total : '—'}
        </div>
        <div className="mt-1 text-[11px] text-[var(--q-text-muted)] font-mono tabular-nums">
          {last
            ? `d${last.die}: ${last.rolls.join(' + ')}${last.modifier ? ` ${last.modifier > 0 ? '+' : '−'} ${Math.abs(last.modifier)}` : ''}`
            : 'Выберите кость ниже'}
        </div>
      </div>

      {/* Сами кости */}
      <div className="relative z-10 px-3 grid grid-cols-4 gap-1.5">
        {DICE.map((sides) => (
          <button
            key={sides}
            type="button"
            onClick={() => roll(sides)}
            className="h-9 border border-[var(--q-border)] bg-[var(--q-surface-raised)] text-xs text-[var(--q-text-soft)] hover:text-[var(--q-text)] hover:border-[var(--q-accent)] transition-colors font-mono"
            title={`Бросить d${sides}`}
          >
            d{sides}
          </button>
        ))}
      </div>

      {/* Модификатор */}
      <div className="relative z-10 px-3 py-3 flex items-center gap-2">
        <span className="text-[11px] text-[var(--q-text-muted)]">Модификатор</span>
        <div className="ml-auto inline-flex items-center border border-[var(--q-border)]">
          <button
            type="button"
            onClick={() => setModifier((prev) => Math.max(-20, prev - 1))}
            className="w-7 h-7 text-[var(--q-text-soft)] hover:text-[var(--q-text)] transition-colors"
            title="Минус один"
          >
            −
          </button>
          <span className="w-10 text-center font-mono text-xs tabular-nums text-[var(--q-text)]">
            {modifier > 0 ? `+${modifier}` : modifier}
          </span>
          <button
            type="button"
            onClick={() => setModifier((prev) => Math.min(20, prev + 1))}
            className="w-7 h-7 text-[var(--q-text-soft)] hover:text-[var(--q-text)] transition-colors"
            title="Плюс один"
          >
            +
          </button>
        </div>
      </div>

      {/* История */}
      {history.length > 1 && (
        <div className="relative z-10 px-3 pb-3 space-y-1">
          <div className="text-[10px] uppercase tracking-wide text-[var(--q-text-muted)]">Ранее</div>
          {history.slice(1).map((record) => (
            <div
              key={record.id}
              className="flex items-center justify-between gap-2 text-[11px] text-[var(--q-text-soft)] font-mono tabular-nums"
            >
              <span>
                d{record.die} → {record.rolls.join('+')}
                {record.modifier
                  ? ` ${record.modifier > 0 ? '+' : '−'}${Math.abs(record.modifier)}`
                  : ''}
              </span>
              <span className="text-[var(--q-text-muted)]">{record.at}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
