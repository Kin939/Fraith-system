import React, { useEffect, useRef, useState } from 'react';
import { Check, Palette } from 'lucide-react';
import { BOARD_THEMES, resolveBoardTheme, type BoardThemeId } from '../../lib/boardTheme';

interface BoardThemePickerProps {
  theme: BoardThemeId;
  /** Цвет, заданный Мастером в настройках доски — показываем его в превью «Как у доски» */
  boardColor?: string;
  onChange: (theme: BoardThemeId) => void;
}

/**
 * Выбор темы поля доски. Тема — личная настройка смотрящего: меняет холст
 * (фон + сетку), не трогая вид доски у остальных участников.
 */
export const BoardThemePicker: React.FC<BoardThemePickerProps> = ({ theme, boardColor, onChange }) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const current = resolveBoardTheme(theme);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={wrapRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className={`w-8 h-8 flex items-center justify-center border border-border text-muted hover:text-text hover:border-primary/50 transition-colors ${
          open ? 'text-primary border-primary/60 bg-primary/10' : ''
        }`}
        title={`Тема поля: ${current.label}`}
        aria-haspopup="true"
        aria-expanded={open}
      >
        <Palette className="w-4 h-4" strokeWidth={1.5} />
      </button>

      {open && (
        <div className="absolute right-0 top-9 z-[400] w-56 border border-border bg-deep/98 backdrop-blur-sm shadow-xl p-2 space-y-1">
          <div className="text-[10px] font-mono uppercase tracking-wide text-muted px-1 pb-1">
            Тема поля
          </div>
          {BOARD_THEMES.map((item) => {
            const swatch = item.background || boardColor || '#08090f';
            const active = item.id === theme;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onChange(item.id);
                  setOpen(false);
                }}
                className={`w-full flex items-center gap-2 px-2 py-1.5 border text-left transition-colors ${
                  active
                    ? 'border-primary/60 bg-primary/10 text-text'
                    : 'border-transparent text-muted hover:text-text hover:border-border'
                }`}
              >
                <span
                  className="w-4 h-4 shrink-0 border border-black/40"
                  style={{
                    backgroundColor: swatch,
                    backgroundImage:
                      item.id === 'board'
                        ? undefined
                        : `radial-gradient(circle, ${item.grid} 1px, transparent 1.4px)`,
                    backgroundSize: '6px 6px',
                  }}
                />
                <span className="text-xs flex-1 truncate">{item.label}</span>
                {active && <Check className="w-3.5 h-3.5 text-primary" strokeWidth={2} />}
              </button>
            );
          })}
          <div className="text-[10px] text-muted/80 px-1 pt-1 leading-snug">
            Видно только вам — вид доски у остальных не меняется.
          </div>
        </div>
      )}
    </div>
  );
};
