import React, { useEffect, useRef, useState } from 'react';
import { isSecretWindow } from '../../lib/secretWindow';
import { useCampaignStore } from '../../lib/store';

/**
 * Индикатор «В сети» с секретом.
 *
 * Обычно это тихая зелёная точка. Раз в минуту на пять секунд она превращается
 * в белый шум — в это окно игрок может кликнуть и попасть в секретную комнату.
 * Мастер может открыть её в любой момент.
 */

interface PresenceDotProps {
  showLabel?: boolean;
  /** Размер шума в пикселях (точка чуть больше в шапке десктопа). */
  size?: number;
}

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
    let image = ctx.createImageData(px, px);
    let raf = 0;
    let last = 0;

    const draw = (time: number) => {
      if (time - last >= 55) {
        last = time;
        image = ctx.createImageData(px, px);
        const data = image.data;
        for (let i = 0; i < data.length; i += 4) {
          const value = 30 + Math.floor(Math.random() * 225);
          data[i] = value;
          data[i + 1] = value;
          data[i + 2] = value;
          data[i + 3] = 255;
        }
        ctx.putImageData(image, 0, 0);
      }
      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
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

  // Окно привязано к началу минуты: проверяем фазу несколько раз в секунду.
  useEffect(() => {
    const timer = setInterval(() => setNoisy(isSecretWindow()), 200);
    return () => clearInterval(timer);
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
      {showLabel ? <span>{wsConnected ? 'В сети' : 'Связь…'}</span> : null}
    </button>
  );
};
