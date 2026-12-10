import { useEffect } from 'react';

/**
 * Блокирует прокрутку страницы, пока открыт полноэкранный слой (редактор
 * текста, выбор черты, шапка персонажа).
 *
 * Зачем: без этого фон продолжал листаться под панелью, и разделы листа —
 * портрет, «Класс и происхождение», прибавки к характеристикам, изученные
 * заклинания — выезжали поверх открытого окна. Прокрутку держим и на `html`,
 * и на `body`: в разных браузерах скроллером выступает один из них.
 *
 * Возвращает предыдущие значения — при закрытии слоя они восстанавливаются.
 */
export function lockPageScroll(): () => void {
  if (typeof document === 'undefined') return () => {};
  const { body, documentElement } = document;
  const previous = {
    bodyOverflow: body.style.overflow,
    htmlOverflow: documentElement.style.overflow,
    bodyPaddingRight: body.style.paddingRight,
  };
  const scrollbar = window.innerWidth - documentElement.clientWidth;
  body.style.overflow = 'hidden';
  documentElement.style.overflow = 'hidden';
  // Компенсируем исчезнувший скроллбар, иначе вёрстка прыгает вправо.
  if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;

  return () => {
    body.style.overflow = previous.bodyOverflow;
    documentElement.style.overflow = previous.htmlOverflow;
    body.style.paddingRight = previous.bodyPaddingRight;
  };
}

/** Хук-обёртка: держит прокрутку заблокированной, пока `active`. */
export function usePageScrollLock(active: boolean): void {
  useEffect(() => {
    if (!active) return;
    return lockPageScroll();
  }, [active]);
}
