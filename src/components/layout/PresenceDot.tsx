import React, { useEffect, useRef, useState } from 'react';
import { isSecretWindow } from '../../lib/secretWindow';
import { useCampaignStore } from '../../lib/store';

/**
 * Индикатор «В сети» с секретом.
 *
 * Обычно это тихая зелёная точка. В случайный момент — промежуток от 30 до 60
 * секунд — она на пять секунд превращается в белый шум, а подпись рядом на это
 * время рассыпается в случайные символы (как `&k` в Minecraft): в это окно
 * игрок может кликнуть и попасть в секретную комнату. Мастер может открыть её
 * в любой момент.
 */

interface PresenceDotProps {
  showLabel?: boolean;
  /** Размер шума в пикселях (точка чуть больше в шапке десктопа). */
  size?: number;
}

/** Чем подменяются буквы в «зашифрованной» надписи. */
const OBFUSCATED_GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$%&@?<>*+=~';
/** Как часто символы перескакивают: чаще — рябь, реже — просто мигание. */
const OBFUSCATE_MS = 70;

function randomGlyphs(length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += OBFUSCATED_GLYPHS[Math.floor(Math.random() * OBFUSCATED_GLYPHS.length)];
  }
  return out;
}

/**
 * Подпись во время шума: те же габариты, но случайные символы. Моноширинный
 * шрифт держит ширину, чтобы шапка не дёргалась на каждой подмене.
 */
const ObfuscatedLabel: React.FC<{ length: number }> = ({ length }) => {
  const [text, setText] = useState<string>(() => randomGlyphs(length));

  useEffect(() => {
    setText(randomGlyphs(length));
    const timer = setInterval(() => setText(randomGlyphs(length)), OBFUSCATE_MS);
    return () => clearInterval(timer);
  }, [length]);

  return (
    <span className="inline-block font-mono" style={{ width: `${length}ch` }} aria-hidden="true">
      {text}
    </span>
  );
};

const NoiseCircle: React.FC<{ size: number }> = ({ size }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const px = Math.max(8, Math.round(size * dpr));
    canvas.width = px;
    canvas.height = px;
    // Шум всё равно обновляется ~18 раз в секунду, поэтому кадровый цикл здесь
    // не нужен: таймер дешевле и не мешает браузеру отдыхать, когда вкладка
    // скрыта. На скрытой вкладке шум и не видно — значит, не считаем его вовсе.
    const paint = () => {
      const image = ctx.createImageData(px, px);
      const data = image.data;
      for (let i = 0; i < data.length; i += 4) {
        const value = 30 + Math.floor(Math.random() * 225);
        data[i] = value;
        data[i + 1] = value;
        data[i + 2] = value;
        data[i + 3] = 255;
      }
      ctx.putImageData(image, 0, 0);
    };

    paint();
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      paint();
    }, 55);
    return () => clearInterval(timer);
  }, [size]);

  return (
    <span
      className="inline-flex items-center justify-center overflow-hidden rounded-full bg-white ring-1 ring-white/80"
      style={{
        width: size,
        height: size,
        boxShadow: '0 0 10px rgba(255, 255, 255, 0.6), 0 0 22px rgba(255, 255, 255, 0.25)',
      }}
    >
      <canvas
        ref={canvasRef}
        style={{ width: size, height: size, borderRadius: '9999px' }}
        className="block"
      />
    </span>
  );
};

export const PresenceDot: React.FC<PresenceDotProps> = ({ showLabel = false, size = 8 }) => {
  const user = useCampaignStore((s) => s.user);
  const setActiveTab = useCampaignStore((s) => s.setActiveTab);
  const wsConnected = useCampaignStore((s) => s.wsConnected);

  const [noisy, setNoisy] = useState<boolean>(() => isSecretWindow());

  // Окно наступает в случайный момент, поэтому проверяем его несколько раз в
  // секунду: окно живёт 5 секунд, 250 мс — заведомо незаметная задержка.
  // Скрытая вкладка ничего не проверяет: React всё равно не перерисует шапку.
  useEffect(() => {
    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      setNoisy(isSecretWindow());
    };
    const timer = setInterval(tick, 250);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);

  const isDm = user?.role === 'dm';
  const clickable = Boolean(user) && (isDm || noisy);

  const open = (event: React.MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!clickable) return;
    setActiveTab('game');
  };

  return (
    <button
      type="button"
      onClick={open}
      aria-label={noisy ? 'Белый шум' : wsConnected ? 'В сети' : 'Связь восстанавливается'}
      title={
        isDm
          ? 'Комната (открывается всегда)'
          : noisy
            ? '…'
            : wsConnected
              ? 'Соединение со столом активно'
              : 'Переподключение'
      }
      className={`-m-2 inline-flex items-center gap-1.5 p-2 text-xs text-muted select-none transition-colors ${
        clickable ? 'cursor-pointer hover:text-text' : 'cursor-default'
      }`}
    >
      {/* Фиксированный слот: точка не «прыгает», когда превращается в шум. */}
      <span className="inline-flex items-center justify-center" style={{ width: 12, height: 12 }}>
        {noisy ? (
          <NoiseCircle size={12} />
        ) : (
          <span
            className={`rounded-full transition-colors duration-500 ${
              wsConnected ? 'bg-positive' : 'bg-warning'
            }`}
            style={{ width: size, height: size }}
          />
        )}
      </span>
      {showLabel ? (
        noisy ? (
          // В окно шума подпись перестаёт читаться — как обфускация `&k`.
          <span className="text-text">
            <ObfuscatedLabel length={wsConnected ? 'В сети'.length : 'Связь…'.length} />
          </span>
        ) : (
          <span>{wsConnected ? 'В сети' : 'Связь…'}</span>
        )
      ) : null}
    </button>
  );
};
