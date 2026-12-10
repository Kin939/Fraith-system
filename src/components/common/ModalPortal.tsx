import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { usePageScrollLock } from '../../hooks/usePageScrollLock';

interface ModalPortalProps {
  open: boolean;
  onClose: () => void;
  /** Подпись окна — для скринридеров. */
  label?: string;
  /** Слой: 120 — обычные модалки, 130 — чтение литературы. */
  zIndex?: number;
  /** Клик по фону закрывает окно (по умолчанию да). */
  closeOnBackdrop?: boolean;
  /** Esc закрывает окно (по умолчанию да). */
  closeOnEscape?: boolean;
  className?: string;
  children: React.ReactNode;
}

/**
 * Полноэкранный слой поверх всего приложения: рендерится через портал в
 * `document.body` и блокирует прокрутку страницы.
 *
 * Портал здесь не для красоты. Модалки листа живут внутри `LssNativeSheet`, а
 * разделы страницы персонажа («Класс и происхождение», изученные заклинания)
 * идут в DOM после него — без портала они поднимались над окном, как только
 * страницу пролистывали. Портал выносит слой из чужого контекста наложения.
 */
export const ModalPortal: React.FC<ModalPortalProps> = ({
  open,
  onClose,
  label,
  zIndex = 120,
  closeOnBackdrop = true,
  closeOnEscape = true,
  className = '',
  children,
}) => {
  usePageScrollLock(open);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || !closeOnEscape) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [closeOnEscape, onClose, open]);

  useEffect(() => {
    if (!open) return;
    // Фокус уходит в окно, чтобы Tab не гулял по странице под ним.
    const timer = window.setTimeout(() => {
      const target = panelRef.current?.querySelector<HTMLElement>(
        'input, textarea, button, [tabindex]:not([tabindex="-1"])'
      );
      target?.focus({ preventScroll: true });
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      onClick={closeOnBackdrop ? onClose : undefined}
      style={{ zIndex }}
      className="fixed inset-0 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
    >
      <div ref={panelRef} onClick={(event) => event.stopPropagation()} className={className}>
        {children}
      </div>
    </div>,
    document.body
  );
};
