import React from 'react';

/**
 * Скелетон раздела.
 *
 * Данные вкладок больше не приезжают все сразу на входе: каждая грузит свой
 * срез, когда её открыли. Пока срез едет, на месте раздела стоит его форма —
 * рамки вместо «пустого» списка, который на долю секунды врал бы «ничего нет».
 *
 * Ничего не грузит и ничего не держит: только разметка и `animate-pulse`.
 */
export const SectionSkeleton: React.FC<{ title?: string; rows?: number }> = ({
  title,
  rows = 4,
}) => (
  <div className="space-y-4 animate-pulse" aria-busy="true" aria-live="polite">
    <div className="h-7 w-48 bg-raised/70 hud-cut-sm" />
    {title ? <span className="sr-only">{title}: загрузка</span> : null}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="glass-panel hud-cut p-4 space-y-2 border border-border/60">
          <div className="h-4 w-2/3 bg-raised/70 hud-cut-sm" />
          <div className="h-3 w-full bg-raised/50 hud-cut-sm" />
          <div className="h-3 w-4/5 bg-raised/50 hud-cut-sm" />
        </div>
      ))}
    </div>
  </div>
);
