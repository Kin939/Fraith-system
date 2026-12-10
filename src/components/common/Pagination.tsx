import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

/**
 * Разбивка на страницы: «‹ 1 2 3 … 7 ›» как на обычных каталогах.
 *
 * Справочник dnd.su большой (артефактов 171, рас 150, черт ~150), и
 * «показать ещё» заставляло листать бесконечную простыню. Номера страниц
 * дают прыжок в конец списка одним кликом, а не сотней нажатий.
 */

interface PaginationProps {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  /** Всего записей и размер страницы — для подписи «1–24 из 171». */
  total: number;
  pageSize: number;
  className?: string;
}

/** Номера страниц с многоточиями: 1 … 4 5 [6] 7 8 … 12. */
export function pageWindow(page: number, pageCount: number): Array<number | '…'> {
  if (pageCount <= 7) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }
  const pages = new Set<number>([1, pageCount, page, page - 1, page + 1]);
  if (page <= 3) [2, 3, 4].forEach((value) => pages.add(value));
  if (page >= pageCount - 2) [pageCount - 1, pageCount - 2, pageCount - 3].forEach((value) => pages.add(value));
  const sorted = [...pages].filter((value) => value >= 1 && value <= pageCount).sort((a, b) => a - b);
  const out: Array<number | '…'> = [];
  sorted.forEach((value, index) => {
    if (index > 0 && value - sorted[index - 1] > 1) out.push('…');
    out.push(value);
  });
  return out;
}

export const Pagination: React.FC<PaginationProps> = ({
  page,
  pageCount,
  onChange,
  total,
  pageSize,
  className = '',
}) => {
  if (pageCount <= 1) {
    return (
      <div className={`flex items-center justify-between text-xs text-muted ${className}`}>
        <span className="tabular-nums">Всего {total}</span>
        <span className="font-mono text-[11px]">стр. 1 из 1</span>
      </div>
    );
  }
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const button = 'h-8 min-w-8 px-2 flex items-center justify-center border text-xs tabular-nums transition-colors';

  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 ${className}`}>
      <span className="text-xs text-muted tabular-nums">
        {from}–{to} из {total}
      </span>
      <nav className="flex items-center gap-1" aria-label="Страницы">
        <button
          type="button"
          onClick={() => onChange(page - 1)}
          disabled={page <= 1}
          aria-label="Предыдущая страница"
          className={`${button} border-border text-secondary enabled:hover:text-text disabled:opacity-40`}
        >
          <ChevronLeft className="w-4 h-4" strokeWidth={1.5} />
        </button>
        {pageWindow(page, pageCount).map((item, index) =>
          item === '…' ? (
            <span key={`gap-${index}`} className="px-1 text-xs text-muted">
              …
            </span>
          ) : (
            <button
              key={item}
              type="button"
              onClick={() => onChange(item)}
              aria-current={item === page ? 'page' : undefined}
              className={`${button} ${
                item === page
                  ? 'border-primary/60 bg-primary/15 text-text'
                  : 'border-border text-secondary hover:text-text'
              }`}
            >
              {item}
            </button>
          )
        )}
        <button
          type="button"
          onClick={() => onChange(page + 1)}
          disabled={page >= pageCount}
          aria-label="Следующая страница"
          className={`${button} border-border text-secondary enabled:hover:text-text disabled:opacity-40`}
        >
          <ChevronRight className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </nav>
    </div>
  );
};
