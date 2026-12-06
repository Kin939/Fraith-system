import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GAME_RADIO_CHANNELS, radioSignalAt, stepRadioScreen } from '../../lib/morse';

/**
 * Белый шум на экранчике: настоящие случайные пиксели, а не полоски.
 * Перерисовывается ~14 раз в секунду — шум живой, но кадр не жрёт.
 */
const NoiseField: React.FC<{ quiet: boolean }> = ({ quiet }) => {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = canvas;
    const image = ctx.createImageData(width, height);
    let frame = 0;
    let last = 0;
    const draw = (now: number) => {
      frame = window.requestAnimationFrame(draw);
      if (now - last < 70) return;
      last = now;
      const data = image.data;
      for (let index = 0; index < data.length; index += 4) {
        const value = 90 + Math.random() * 165;
        data[index] = value;
        data[index + 1] = value;
        data[index + 2] = value;
        data[index + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, []);

  return (
    <canvas
      ref={ref}
      width={120}
      height={48}
      aria-hidden
      className="absolute inset-0 h-full w-full"
      style={{
        imageRendering: 'pixelated',
        opacity: quiet ? 0.06 : 0.95,
        transition: 'opacity 420ms ease-out',
      }}
    />
  );
};

/**
 * Интерфейс радио.
 *
 * Это не пульт, а та же коробка, что стоит в комнате: тёплое дерево, тёмный
 * корпус, зелёный экранчик, наклейка «A1Z26» и процарапанная «IV». Внутри —
 * поиск волны: десять невидимых отрезков шкалы, красная линия настройки и две
 * стрелки. Сигнал перескакивает на случайный отрезок и показывает случайное
 * число от 1 до 99 — приманка, которая отвлекает от морзянки. Таймера до
 * следующего прыжка нет: когда он прыгнет, никто не подсказывает.
 *
 * Морзянку тот, кто сидит в этом интерфейсе, не видит и не слышит: карта
 * закрыта панелью. Расшифровать передачу может только второй игрок.
 */
interface RadioPanelProps {
  /** Опорное время поиска волны — приходит с сервера. */
  epoch: number;
  /** Сдвиг часов клиента относительно сервера. */
  clockOffset: number;
  /** Куда настроена шкала сейчас. */
  channel: number;
  /**
   * Только смотреть: у мастера бывает, что за радио никто не сидит — тогда
   * шкала не крутится, но корпус и текущий канал видно.
   */
  readOnly?: boolean;
  /** Радио работает прямо сейчас: за ним кто-то сидит. Иначе число не ищем. */
  live?: boolean;
  onTune: (channel: number) => void;
  onClose: () => void;
}

export const RadioPanel: React.FC<RadioPanelProps> = ({
  epoch,
  clockOffset,
  channel,
  readOnly = false,
  live = true,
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

  /*
   * Число показываем только на своём канале. Раньше оно перерисовывалось сразу,
   * а гасло плавно — и на смене канала на полсекунды проступало ЧУЖОЕ число,
   * которое игрок ещё не нашёл. Правило живёт в `stepRadioScreen`: найденное
   * значение запоминается и остаётся на экране, пока шум его не затянет.
   */
  const screenRef = useRef<number | null>(null);
  const screen = stepRadioScreen(screenRef.current, signal, channel);
  screenRef.current = screen.shown;
  // Передача не идёт — сигнала нет вовсе: экран только шумит.
  const tuned = live && screen.tuned;
  const shown = tuned ? signal.value : screen.shown;

  const step = (delta: number) => {
    if (readOnly) return;
    onTune((channel + delta + GAME_RADIO_CHANNELS) % GAME_RADIO_CHANNELS);
  };

  return (
    <div className="fixed inset-0 z-[140] flex items-center justify-center bg-black/80 px-4 py-6">
      <div
        className="relative w-[min(440px,92vw)] rounded-[5px] border border-amber-200/20 p-4 shadow-[0_24px_80px_rgba(0,0,0,0.85)]"
        style={{
          background: 'linear-gradient(180deg, #3a2718 0%, #2a1b11 48%, #170f0a 100%)',
        }}
      >
        {/* Шапка корпуса: что это и как выйти. */}
        <div className="mb-2 flex items-center justify-between">
          <span className="text-[9px] uppercase tracking-[0.34em] text-amber-100/35">
            поиск волны
          </span>
          <div className="flex items-center gap-3">
            <span
              className={`h-2 w-2 rounded-full transition-colors duration-300 ${
                tuned ? 'bg-emerald-300 shadow-[0_0_12px_rgba(120,255,200,0.9)]' : 'bg-amber-700/70'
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

        {/* Наклейка сверху по центру — на пустом месте, ничего не закрывает. */}
        <div className="mb-3 flex justify-center">
          <div
            aria-hidden
            className="h-5 w-16 -rotate-6 border border-black/20 bg-[#eee6d0]/80 text-center text-[9px] leading-5 font-bold tracking-[0.08em] text-[#1c1610]/90"
          >
            A1Z26
          </div>
        </div>

        {/* Шкала: стрелки по бокам, внутри — десять отрезков и красная линия. */}
        <div className="flex items-stretch gap-2">
          <button
            type="button"
            onClick={() => step(-1)}
            disabled={readOnly}
            aria-label="Предыдущий канал"
            className={`flex w-9 shrink-0 items-center justify-center rounded-[2px] border border-amber-100/20 text-lg leading-none text-amber-100/55 transition-all duration-150 ${
              readOnly
                ? 'cursor-default opacity-40'
                : 'hover:border-amber-100/60 hover:bg-amber-100/10 hover:text-amber-50 active:translate-y-[1px]'
            }`}
          >
            ‹
          </button>

          <div className="relative h-11 flex-1 overflow-hidden rounded-[2px] border border-emerald-200/20 bg-[#061410]">
            <div className="absolute inset-0 flex">
              {Array.from({ length: GAME_RADIO_CHANNELS }).map((_, index) => (
                <div
                  key={index}
                  className={`h-full flex-1 border-r border-emerald-200/10 last:border-r-0 ${
                    index === channel ? 'bg-emerald-300/[0.06]' : ''
                  }`}
                />
              ))}
            </div>

            {/* Красная линия настройки: не полоса, а тонкая риска на канале. */}
            <div
              className="absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-red-500/90 shadow-[0_0_10px_rgba(255,70,70,0.8)]"
              style={{
                left: `${((channel + 0.5) / GAME_RADIO_CHANNELS) * 100}%`,
                transition: 'left 220ms cubic-bezier(0.22, 0.8, 0.24, 1)',
              }}
            />

            <div className="absolute inset-x-0 bottom-1 flex justify-between px-1">
              {Array.from({ length: GAME_RADIO_CHANNELS + 1 }).map((_, index) => (
                <span key={index} className="h-1 w-px bg-emerald-200/25" />
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => step(1)}
            disabled={readOnly}
            aria-label="Следующий канал"
            className={`flex w-9 shrink-0 items-center justify-center rounded-[2px] border border-amber-100/20 text-lg leading-none text-amber-100/55 transition-all duration-150 ${
              readOnly
                ? 'cursor-default opacity-40'
                : 'hover:border-amber-100/60 hover:bg-amber-100/10 hover:text-amber-50 active:translate-y-[1px]'
            }`}
          >
            ›
          </button>
        </div>

        {/* Экранчик: маленький прямоугольник по центру под шкалой. Белый шум, а
            на живой частоте сквозь него проступает число. */}
        <div className="mt-3 flex justify-center">
          <div className="relative h-12 w-32 overflow-hidden rounded-[2px] border border-emerald-200/20 bg-[#04110c]">
            <NoiseField quiet={tuned} />
            <div
              className="absolute inset-0 flex items-center justify-center"
              style={{
                opacity: tuned ? 1 : 0,
                transform: tuned ? 'scale(1)' : 'scale(0.9)',
                transition: 'opacity 420ms ease-out, transform 420ms ease-out',
              }}
            >
              <span className="text-[22px] leading-none font-bold tabular-nums text-emerald-200 drop-shadow-[0_0_10px_rgba(120,255,200,0.7)]">
                {shown === null ? '--' : String(shown).padStart(2, '0')}
              </span>
            </div>
          </div>
        </div>

        {/* Подвал: канал и выход. */}
        <div className="mt-4 flex items-center justify-between">
          <span className="text-[9px] uppercase tracking-[0.24em] text-amber-100/35">
            канал {String(channel + 1).padStart(2, '0')} / {GAME_RADIO_CHANNELS}
          </span>
          <div className="flex items-center gap-3">
            <span className="text-[8px] uppercase tracking-[0.26em] text-amber-100/20">
              {!live ? 'передача не идёт' : readOnly ? 'никто не у радио' : '← → · Esc'}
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

        {/* «IV» снизу по центру — на пустом месте дерева, как процарапано. */}
        <div className="mt-2 flex justify-center">
          <svg
            aria-hidden
            className="h-6 w-5 text-amber-100/55"
            viewBox="0 0 20 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.1}
            strokeLinecap="round"
          >
            <path d="M4 4 L4.6 20" />
            <path d="M9 4.4 L10.2 18.6 L13.4 4" />
            <path d="M9.6 3.6 L10.9 19.8 L14 5.2" opacity="0.55" />
          </svg>
        </div>
      </div>
    </div>
  );
};
