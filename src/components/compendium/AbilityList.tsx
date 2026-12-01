import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';

/**
 * Список способностей класса/расы в виде «гармошки»: по умолчанию текст
 * спрятан, показывается одна строка-превью, а полное описание раскрывается
 * по клику на название. Длинные описания больше не растягивают страницу.
 */
export interface AbilityItem {
  /** Уникальный ключ в пределах списка. */
  id: string;
  title: string;
  text: string;
  /** «3 ур.», «4-й уровень, умение воина». */
  subtitle?: string;
  /** Короткая метка справа от названия («заменено», «опция»). */
  badge?: string;
  /** Приглушённый вид: умение заменено другим. */
  muted?: boolean;
  /** Управляющий элемент в заголовке (например, переключатель «взять»). */
  action?: React.ReactNode;
  /** Раскрыть сразу. */
  defaultOpen?: boolean;
}

interface AbilityListProps {
  items: AbilityItem[];
  className?: string;
  /** Показывать превью текста в свёрнутом виде. */
  preview?: boolean;
}

const PREVIEW_LENGTH = 96;

function previewOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= PREVIEW_LENGTH) return flat;
  const cut = flat.slice(0, PREVIEW_LENGTH);
  const space = cut.lastIndexOf(' ');
  return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const AbilityRow: React.FC<{ item: AbilityItem; preview: boolean }> = ({ item, preview }) => {
  const [open, setOpen] = useState(Boolean(item.defaultOpen));

  return (
    <li
      className={`border border-border/60 transition-colors ${
        item.muted ? 'opacity-60' : ''
      } ${open ? 'bg-surface/40' : 'hover:border-border'}`}
    >
      <div className="flex items-start gap-2 px-2.5 py-2">
        <button
          type="button"
          onClick={() => setOpen((prev) => !prev)}
          aria-expanded={open}
          className="min-w-0 flex-1 text-left"
        >
          <span className="flex items-center gap-2 flex-wrap">
            <span className={`text-sm font-medium ${item.muted ? 'line-through text-muted' : 'text-text'}`}>
              {item.title}
            </span>
            {item.subtitle ? (
              <span className="hud-keycap h-5 text-[10px]">{item.subtitle}</span>
            ) : null}
            {item.badge ? (
              <span className="text-[10px] uppercase tracking-wide text-primary/80">{item.badge}</span>
            ) : null}
            <ChevronDown
              className={`w-3.5 h-3.5 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
              strokeWidth={1.5}
            />
          </span>
          {!open && preview ? (
            <span className="mt-0.5 block truncate text-xs text-secondary/80">{previewOf(item.text)}</span>
          ) : null}
        </button>
        {item.action ? <div className="shrink-0 self-center">{item.action}</div> : null}
      </div>
      {open ? (
        <p className="px-2.5 pb-2.5 text-sm text-secondary leading-relaxed whitespace-pre-line">
          {item.text}
        </p>
      ) : null}
    </li>
  );
};

export const AbilityList: React.FC<AbilityListProps> = ({ items, className, preview = true }) => {
  if (items.length === 0) return null;
  return (
    <ul className={`space-y-1.5 ${className ?? ''}`}>
      {items.map((item) => (
        <AbilityRow key={item.id} item={item} preview={preview} />
      ))}
    </ul>
  );
};
