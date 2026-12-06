import React, { useEffect, useMemo, useState } from 'react';
import { GAME_RADIO_CHANNELS, GAME_RADIO_SIGNAL_MS, radioSignalAt } from '../../lib/morse';

/**
 * Интерфейс радио.
 *
 * Это не пульт, а та же коробка, что стоит в комнате: тёплое дерево, тёмный
 * корпус, зелёный экранчик. Внутри — поиск волны: десять невидимых отрезков
 * шкалы, красная полоса и две стрелки. Раз в десять секунд на случайном
 * отрезке появляется сигнал и показывает случайное число от 1 до 99 — приманка,
 * которая отвлекает от морзянки. Настроился на живой отрезок — белый шум
 * рассеивается и число проявляется; сигнал ушёл на другой канал — число снова
 * тонет в шуме.
 *
 * Морзянку тот, кто сидит в этом интерфейсе, не видит вовсе: карта закрыта
 * панелью. Расшифровать передачу может только второй игрок — за этим и нужны
 * минимум двое.
 */
interface RadioPanelProps {
  /** Опорное время поиска волны — приходит с сервера. */
  epoch: number;
  /** Сдвиг часов клиента относительно сервера. */
  clockOffset: number;
  /** Куда настроена шкала сейчас. */
  channel: number;
  onTune: (channel: number) => void;
  onClose: () => void;
}

export const RadioPanel: React.FC<RadioPanelProps> = ({
  epoch,
  clockOffset,
  channel,
  onTune,
  onClose,
}) => {
  // Часы тикают часто: сигнал должен «проявляться» ровно в тот момент, когда
  // сервер переставил его на другой канал.
  const [now, setNow] = useState(() => Date.now() + clockOffset);
  useEffect(() => {
    setNow(Date.now() + clockOffset);
    const timer = window.setInterval(() => setNow(Date.now() + clockOffset), 200);
    return () => window.clearInterval(timer);
  }, [clockOffset]);

  const signal = useMemo(() => radioSignalAt(epoch, now), [epoch, now]);
  const tuned = signal.channel === channel;
  const leftSeconds = Math.max(0, Math.ceil((signal.untilAt - now) / 1000));
  const step = (delta: number) =>
    onTune((channel + delta + GAME_RADIO_CHANNELS) % GAME_RADIO_CHANNELS);

  return (
    <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/70 px-4 py-6">
      <div
        className="w-[min(560px,92vw)] rounded-[5px] border border-amber-200/20 p-4 shadow-[0_24px_80px_rgba(0,0,0,0.85)]"
        style={{
          background:
            'linear-gradient(180deg, #3a2718 0%, #2a1b11 48%, #170f0a 100%)',
        }}
      >
        {/* Шапка корпуса: что это и как выйти. */}
        <div className="mb-3 flex items-center justify-between">
          <span className="text-[9px] uppercase tracking-[0.34em] text-amber-100/35">
            поиск волны
          </span>
          <div className="flex items-center gap-3">
            <span
              className={`h-2 w-2 rounded-full transition-colors duration-300 ${
                tuned
                  ? 'bg-emerald-300 shadow-[0_0_12px_rgba(120,255,200,0.9)]'
                  : 'bg-amber-700/70'
              }`}
            />
            <button
              type="button"
              onClick={onClose}
              title="Выйти (Esc)"
              aria-label="Выйти из радио"
              className="flex h-6 w-6 items-center justify-center rounded-[2px] border border-amber-100/20 text-[11px] leading-none text-amber-100/45 transition-colors duration-150 hover:border-amber-100/60 hover:text-amber-50"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Шкала: стрелки по бокам, внутри — десять невидимых отрезков. */}
        <div className="flex items-stretch gap-2">
          <button
            type="button"
            onClick={() => step(-1)}
            aria-label="Предыдущий канал"
            className="flex w-9 shrink-0 items-center justify-center rounded-[2px] border border-amber-100/20 text-lg leading-none text-amber-100/55 transition-all duration-150 hover:border-amber-100/60 hover:bg-amber-100/10 hover:text-amber-50 active:translate-y-[1px]"
          >
            ‹
          </button>

          <div className="relative h-14 flex-1 overflow-hidden rounded-[2px] border border-emerald-200/20 bg-[#061410]">
            {/* Деления: сами отрезки не подписаны, их не видно. */}
            <div className="absolute inset-0 flex">
              {Array.from({ length: GAME_RADIO_CHANNELS }).map((_, index) => (
                <div
                  key={index}
                  className={`h-full flex-1 border-r border-emerald-200/10 last:border-r-0 ${
                    index === channel ? 'bg-emerald-300/[0.04]' : ''
                  }`}
                />
              ))}
            </div>

            {/* Красная полоса настройки: едет плавно на соседний отрезок. */}
            <div
              className="absolute top-1 bottom-1 w-[8%] rounded-[1px] bg-red-500/80 shadow-[0_0_14px_rgba(255,70,70,0.75)]"
              style={{
                left: `calc(${(channel / GAME_RADIO_CHANNELS) * 100}% + 1%)`,
                transition: 'left 220ms cubic-bezier(0.22, 0.8, 0.24, 1)',
              }}
            />

            {/* Тонкая шкала частот под полосой. */}
            <div className="absolute inset-x-0 bottom-1 flex justify-between px-1">
              {Array.from({ length: GAME_RADIO_CHANNELS + 1 }).map((_, index) => (
                <span key={index} className="h-1 w-px bg-emerald-200/25" />
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => step(1)}
            aria-label="Следующий канал"
            className="flex w-9 shrink-0 items-center justify-center rounded-[2px] border border-amber-100/20 text-lg leading-none text-amber-100/55 transition-all duration-150 hover:border-amber-100/60 hover:bg-amber-100/10 hover:text-amber-50 active:translate-y-[1px]"
          >
            ›
          </button>
        </div>

        {/* Экранчик: белый шум, а на живой частоте сквозь него проступает число. */}
        <div className="relative mt-3 h-[92px] overflow-hidden rounded-[2px] border border-emerald-200/20 bg-[#04110c]">
          <div
            className="absolute inset-0 animate-pulse"
            style={{
              backgroundImage:
                'repeating-linear-gradient(0deg, rgba(180,255,225,0.22) 0px, rgba(180,255,225,0.22) 1px, transparent 1px, transparent 3px), repeating-linear-gradient(90deg, rgba(120,220,190,0.10) 0px, rgba(120,220,190,0.10) 2px, transparent 2px, transparent 5px)',
              opacity: tuned ? 0.12 : 0.85,
              transition: 'opacity 420ms ease-out',
            }}
          />
          <div
            className="absolute inset-0 flex items-center justify-center"
            style={{
              opacity: tuned ? 1 : 0,
              transform: tuned ? 'scale(1)' : 'scale(0.9)',
              transition: 'opacity 420ms ease-out, transform 420ms ease-out',
            }}
          >
            <span className="text-[44px] leading-none font-bold tabular-nums text-emerald-200 drop-shadow-[0_0_16px_rgba(120,255,200,0.65)]">
              {String(signal.value).padStart(2, '0')}
            </span>
          </div>
          {!tuned && (
            <span className="absolute inset-x-0 bottom-1.5 text-center text-[8px] uppercase tracking-[0.3em] text-emerald-200/25">
              помехи
            </span>
          )}
        </div>

        {/* Подвал: канал, отсчёт до прыжка сигнала и выход. */}
        <div className="mt-3 flex items-center justify-between">
          <span className="text-[9px] uppercase tracking-[0.24em] text-amber-100/35">
            канал {String(channel + 1).padStart(2, '0')} / {GAME_RADIO_CHANNELS}
            <span className="ml-3 text-amber-100/20">
              {leftSeconds} с до прыжка
            </span>
          </span>
          <div className="flex items-center gap-3">
            <span className="text-[8px] uppercase tracking-[0.26em] text-amber-100/20">
              ← → · Esc
            </span>
            <button
              type="button"
              onClick={onClose}
              className="border border-amber-100/20 px-4 py-1.5 text-[9px] uppercase tracking-[0.24em] text-amber-100/45 transition-colors duration-150 hover:border-amber-100/60 hover:text-amber-50"
            >
              выйти
            </button>
          </div>
        </div>
        {/* Период сигнала вынесен в подсказку — он же подпись шкалы. */}
        <div className="mt-2 text-center text-[8px] uppercase tracking-[0.22em] text-amber-100/15">
          волна держится {Math.round(GAME_RADIO_SIGNAL_MS / 1000)} секунд
        </div>
      </div>
    </div>
  );
};
