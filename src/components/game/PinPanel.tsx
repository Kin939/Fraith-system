import React, { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Интерфейс кодового замка.
 *
 * Сделан по образу панели, которая висит на карте у второго барьера: тёмная
 * металлическая пластина, болты по углам, тонкая рамка, зелёный экранчик и
 * один светодиод. Подсказок о верном коде нет ни одной — только то, сколько
 * чисел уже нажато.
 *
 * Кнопки ведут себя как настоящие: нажатая остаётся вжатой и гаснет, пока
 * нажато десять — одиннадцатое нажатие отпускает все, если код не сошёлся.
 */
interface PinPanelProps {
  /** Числа матрицы: раскладка меняется при каждом открытии. */
  values: number[];
  cols: number;
  /** Что уже нажато по мнению сервера. */
  entry: number[];
  /** Сколько чисел нужно всего. */
  length: number;
  solved: boolean;
  onPress: (value: number) => void;
  onClose: () => void;
}

export const PinPanel: React.FC<PinPanelProps> = ({
  values,
  cols,
  entry,
  length,
  solved,
  onPress,
  onClose,
}) => {
  // Вжатые клавиши помним по номеру в матрице: числа в ней повторяются.
  const [held, setHeld] = useState<number[]>([]);
  const solvedRef = useRef(solved);
  solvedRef.current = solved;

  const press = useCallback(
    (index: number, value: number) => {
      // Десять вжатых — код уже набран. Одиннадцатое нажатие отпускает все:
      // комбинация не сошлась, начинаем заново с этой клавиши.
      setHeld((list) => (list.length >= length ? [index] : [...list, index]));
      onPress(value);
    },
    [length, onPress]
  );

  // Код сошёлся — панель сейчас закроется, клавиши отпускаем вместе с ней.
  useEffect(() => {
    if (solved) setHeld([]);
  }, [solved]);

  const dots = Math.max(0, Math.min(length, held.length));

  return (
    <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/70 px-4 py-6">
      <div
        className="w-[min(560px,92vw)] rounded-[4px] border border-white/15 p-4 shadow-[0_24px_80px_rgba(0,0,0,0.8)]"
        style={{
          background: 'linear-gradient(180deg, #1b2027 0%, #12161b 55%, #0a0d10 100%)',
        }}
      >
        {/* Шапка пластины: название, светодиод и выход. */}
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[9px] uppercase tracking-[0.34em] text-white/35">код доступа</span>
          <div className="flex items-center gap-3">
            <span
              className={`h-2 w-2 rounded-full ${
                solved ? 'bg-emerald-400 shadow-[0_0_12px_rgba(110,255,190,0.9)]' : 'bg-red-500/80 shadow-[0_0_10px_rgba(255,90,90,0.6)]'
              }`}
            />
            <button
              type="button"
              onClick={onClose}
              title="Выйти (Esc)"
              aria-label="Выйти из замка"
              className="flex h-6 w-6 items-center justify-center rounded-[2px] border border-white/15 text-[11px] leading-none text-white/40 transition-colors duration-150 hover:border-white/60 hover:text-white"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Экранчик: точки вместо подсказок — сколько нажато из скольких. */}
        <div className="mb-3 flex items-center justify-between rounded-[2px] border border-emerald-300/20 bg-[#061410] px-3 py-2">
          <div className="flex items-center gap-1.5">
            {Array.from({ length }).map((_, index) => (
              <span
                key={index}
                className={`h-1.5 w-1.5 rounded-full transition-colors duration-150 ${
                  index < dots ? 'bg-emerald-300/90' : 'bg-emerald-300/15'
                }`}
              />
            ))}
          </div>
          <span className="text-[9px] tabular-nums uppercase tracking-[0.2em] text-emerald-200/40">
            {dots} / {length}
          </span>
        </div>

        {/* Матрица клавиш: та же сетка, что на панели у барьера. */}
        <div
          className="grid gap-[2px]"
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        >
          {values.map((value, index) => {
            const down = held.includes(index);
            return (
              <button
                key={index}
                type="button"
                onClick={() => press(index, value)}
                className={`flex aspect-square items-center justify-center rounded-[2px] border text-[10px] tabular-nums transition-all duration-100 ${
                  down
                    ? 'translate-y-[1px] border-white/10 bg-white/[0.02] text-white/20 shadow-[inset_0_1px_3px_rgba(0,0,0,0.9)]'
                    : 'border-white/10 bg-white/[0.04] text-white/55 shadow-[0_1px_0_rgba(255,255,255,0.06)] hover:border-white/40 hover:bg-white/[0.08] hover:text-white'
                }`}
              >
                {value}
              </button>
            );
          })}
        </div>

        {/* Лента нажатых: те же числа, что видит мастер в своём журнале. */}
        <div className="mt-3 flex min-h-[20px] items-center gap-1">
          {entry.map((value, index) => (
            <span
              key={`${index}-${value}`}
              className="border border-white/10 px-1.5 py-0.5 text-[10px] tabular-nums text-white/30"
            >
              {value}
            </span>
          ))}
          {entry.length === 0 && (
            <span className="text-[9px] uppercase tracking-[0.2em] text-white/15">нажмите числа</span>
          )}
        </div>

        <div className="mt-3 flex items-center justify-between">
          <span className="text-[8px] uppercase tracking-[0.26em] text-white/20">Esc — выйти</span>
          <button
            type="button"
            onClick={onClose}
            className="border border-white/15 px-4 py-1.5 text-[9px] uppercase tracking-[0.24em] text-white/40 transition-colors duration-150 hover:border-white/50 hover:text-white"
          >
            выйти
          </button>
        </div>
      </div>
    </div>
  );
};
