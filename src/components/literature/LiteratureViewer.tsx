import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Loader2,
  X,
} from 'lucide-react';
import { literatureFileUrl } from '../../lib/api';
import type { LiteratureFile } from '../../lib/types';

interface LiteratureViewerProps {
  file: LiteratureFile;
  onClose: () => void;
}

/** Оставляем только безопасную разметку из DOCX (никаких скриптов и on*). */
function sanitizeDocxHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script, iframe, object, embed, link, style, base, meta').forEach((node) => {
    node.remove();
  });
  doc.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim().toLowerCase();
      if (name.startsWith('on') || ((name === 'href' || name === 'src') && value.startsWith('javascript:'))) {
        el.removeAttribute(attr.name);
      }
    }
  });
  return doc.body.innerHTML;
}

/**
 * Полноэкранное чтение файла литературы.
 * PDF и картинки открываются как есть, DOCX конвертируется mammoth прямо в браузере,
 * TXT/MD читается текстом — без скачивания файла на компьютер.
 */
export const LiteratureViewer: React.FC<LiteratureViewerProps> = ({ file, onClose }) => {
  const [docxHtml, setDocxHtml] = useState<string | null>(null);
  const [docxError, setDocxError] = useState<string | null>(null);
  const [textBody, setTextBody] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);
  /** Цвет свечения вокруг картинки — берём у самой картинки, а не голубой. */
  const [glow, setGlow] = useState<[number, number, number] | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  const url = useMemo(() => literatureFileUrl(file.id), [file.id]);
  const downloadUrl = useMemo(() => literatureFileUrl(file.id, true), [file.id]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    },
    [onClose]
  );

  useEffect(() => {
    document.addEventListener('keydown', handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [handleKeyDown]);

  useEffect(() => {
    setDocxHtml(null);
    setDocxError(null);
    setTextBody(null);
    setTextError(null);
    setImgFailed(false);
    setGlow(null);

    if (file.kind !== 'docx' && file.kind !== 'text') return;
    let cancelled = false;
    setLoading(true);

    const run = async () => {
      try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`Не удалось открыть файл (${res.status})`);

        if (file.kind === 'text') {
          const raw = await res.text();
          if (!cancelled) setTextBody(raw);
          return;
        }

        const buffer = await res.arrayBuffer();
        // mammoth грузим лениво: он нужен только для Word и весит много.
        const mammothModule = await import('mammoth/mammoth.browser.js');
        const mammoth = (mammothModule as unknown as { default?: unknown }).default ?? mammothModule;
        const convert = (mammoth as { convertToHtml: (input: { arrayBuffer: ArrayBuffer }) => Promise<{ value: string }> })
          .convertToHtml;
        const result = await convert({ arrayBuffer: buffer });
        if (!cancelled) setDocxHtml(sanitizeDocxHtml(result.value));
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Не удалось прочитать файл';
        if (!cancelled) {
          if (file.kind === 'text') setTextError(message);
          else setDocxError(message);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [file.id, file.kind, url]);

  /**
   * Средний цвет картинки — из него делаем свечение. Рисуем превью 24×24 на
   * canvas и усредняем заметные пиксели: тёмный фон и прозрачность не
   * участвуют, иначе у картинки с чёрными полями свечение было бы чёрным.
   */
  const pickGlowFromImage = (img: HTMLImageElement) => {
    try {
      const size = 24;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, size, size);
      const { data } = ctx.getImageData(0, 0, size, size);
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 32) continue;
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        if (lum < 16 || lum > 248) continue;
        r += data[i];
        g += data[i + 1];
        b += data[i + 2];
        count += 1;
      }
      if (count === 0) return;
      const avg: [number, number, number] = [r / count, g / count, b / count];
      // Средний цвет часто серый — подтягиваем насыщенность, чтобы свечение читалось.
      const max = Math.max(...avg);
      const min = Math.min(...avg);
      const boost = max > 0 ? Math.min(1.9, Math.max(1, 190 / Math.max(1, max))) : 1;
      const saturate = (value: number) => Math.min(255, Math.round(value * boost));
      setGlow([saturate(avg[0]), saturate(avg[1]), saturate(avg[2])]);
    } catch {
      // Канвас может быть недоступен (CORS) — тогда просто без свечения.
    }
  };

  const glowShadow = glow
    ? `0 0 48px -4px rgba(${glow[0]}, ${glow[1]}, ${glow[2]}, 0.55), 0 0 140px -30px rgba(${glow[0]}, ${glow[1]}, ${glow[2]}, 0.45)`
    : '0 12px 40px -18px rgba(0, 0, 0, 0.8)';

  const kindLabel =
    file.kind === 'pdf'
      ? 'PDF'
      : file.kind === 'docx' || file.kind === 'doc'
        ? 'Word'
        : file.kind === 'image'
          ? 'Изображение'
          : file.kind === 'text'
            ? 'Текст'
            : file.fileExt.toUpperCase() || 'Файл';

  return (
    <div className="fixed inset-0 z-[130] flex flex-col bg-[#05070b]/97 backdrop-blur-sm">
      {/* Компактная полоска: тип, название, иконки. Раньше блок с описанием
          занимал четверть экрана — теперь он ужат в одну строку, а подпись
          ушла в подсказку. */}
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border bg-deep/95 px-2 sm:px-3">
        <span className="shrink-0 border border-primary/40 bg-primary/10 px-1.5 py-0.5 text-[10px] font-mono uppercase tracking-wide text-primary">
          {kindLabel}
        </span>
        <h3
          className="min-w-0 flex-1 truncate text-[13px] font-medium text-text"
          title={`${file.title}${file.description ? ` · ${file.description}` : ''}\n${file.fileName}`}
        >
          {file.title}
        </h3>
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="h-8 w-8 inline-flex shrink-0 items-center justify-center border border-border text-secondary hover:text-text hover:border-primary/50 transition-colors"
          title="Открыть в новой вкладке"
        >
          <ExternalLink className="w-4 h-4" strokeWidth={1.5} />
        </a>
        <a
          href={downloadUrl}
          className="h-8 w-8 inline-flex shrink-0 items-center justify-center border border-border text-secondary hover:text-text hover:border-primary/50 transition-colors"
          title="Скачать файл"
        >
          <Download className="w-4 h-4" strokeWidth={1.5} />
        </a>
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          className="h-8 w-8 inline-flex shrink-0 items-center justify-center border border-border text-secondary hover:text-text hover:border-negative/60 transition-colors"
          title="Закрыть (Esc)"
        >
          <X className="w-4 h-4" strokeWidth={1.75} />
        </button>
      </header>

      <div className="relative flex-1 min-h-0 overflow-auto">
        {file.kind === 'pdf' && (
          <iframe
            src={`${url}#view=FitH`}
            title={file.title}
            className="h-full w-full border-0 bg-white"
          />
        )}

        {file.kind === 'image' && (
          /* Клик по пустому пространству вокруг картинки закрывает просмотр —
             как крестик в углу (плюс Esc). Клик по самой картинке не закрывает. */
          <div
            className="flex h-full w-full items-center justify-center p-3 sm:p-6 cursor-zoom-out"
            onClick={onClose}
            title="Нажмите на пустое место, чтобы закрыть"
          >
            {imgFailed ? (
              <div className="cursor-default" onClick={(event) => event.stopPropagation()}>
                <ViewerFallback
                  message="Браузер не смог показать это изображение — скачайте файл."
                  downloadUrl={downloadUrl}
                  openUrl={url}
                />
              </div>
            ) : (
              <img
                src={url}
                alt={file.title}
                onError={() => setImgFailed(true)}
                onLoad={(event) => pickGlowFromImage(event.currentTarget)}
                onClick={(event) => event.stopPropagation()}
                style={{ boxShadow: glowShadow }}
                className="max-h-full max-w-full object-contain cursor-default transition-shadow duration-500"
              />
            )}
          </div>
        )}

        {file.kind === 'docx' && (
          /* Лист А4: 210 мм шириной, поля как у страницы, а не «на весь экран». */
          <div className="mx-auto w-full max-w-[210mm] px-2 py-3 sm:px-4 sm:py-6">
            <div className="literature-a4 literature-docx">
              {loading && <ViewerStatus icon="loading" text="Читаем документ Word…" light />}
              {docxError && (
                <ViewerFallback message={docxError} downloadUrl={downloadUrl} openUrl={url} dark />
              )}
              {docxHtml && <div dangerouslySetInnerHTML={{ __html: docxHtml }} />}
              {!loading && !docxError && !docxHtml && (
                <ViewerStatus icon="file" text="Документ пуст" light />
              )}
            </div>
          </div>
        )}

        {file.kind === 'doc' && (
          <div className="flex h-full items-center justify-center p-6">
            <ViewerFallback
              message="Старый формат .doc нельзя прочитать в браузере. Скачайте файл или пересохраните его как .docx."
              downloadUrl={downloadUrl}
              openUrl={url}
            />
          </div>
        )}

        {file.kind === 'text' && (
          <div className="mx-auto w-full max-w-[210mm] px-2 py-3 sm:px-4 sm:py-6">
            <div className="glass-panel hud-cut p-4 sm:p-6">
              {loading && <ViewerStatus icon="loading" text="Читаем текст…" />}
              {textError && <ViewerFallback message={textError} downloadUrl={downloadUrl} openUrl={url} dark />}
              {textBody !== null && (
                <pre className="literature-text whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed text-text">
                  {textBody}
                </pre>
              )}
            </div>
          </div>
        )}

        {file.kind === 'other' && (
          <div className="flex h-full items-center justify-center p-6">
            <ViewerFallback
              message={`Файл .${file.fileExt || 'bin'} нельзя открыть прямо в приложении.`}
              downloadUrl={downloadUrl}
              openUrl={url}
            />
          </div>
        )}
      </div>
    </div>
  );
};

const ViewerStatus: React.FC<{ icon: 'loading' | 'file'; text: string; light?: boolean }> = ({
  icon,
  text,
  light = false,
}) => (
  <div
    className={`flex items-center justify-center gap-2 px-6 py-16 text-sm ${
      light ? 'text-[#16181d]/70' : 'text-secondary'
    }`}
  >
    {icon === 'loading' ? (
      <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.75} />
    ) : (
      <FileText className="w-4 h-4" strokeWidth={1.5} />
    )}
    <span>{text}</span>
  </div>
);

const ViewerFallback: React.FC<{
  message: string;
  downloadUrl: string;
  openUrl: string;
  dark?: boolean;
}> = ({ message, downloadUrl, openUrl, dark = false }) => (
  <div
    className={`mx-auto max-w-md border p-6 text-center space-y-3 ${
      dark ? 'border-[#16181d]/20 bg-transparent text-[#16181d]' : 'glass-panel hud-cut border-border text-text'
    }`}
  >
    <AlertTriangle className="mx-auto w-6 h-6" strokeWidth={1.5} />
    <p className="text-sm leading-relaxed">{message}</p>
    <div className="flex items-center justify-center gap-2">
      <a
        href={openUrl}
        target="_blank"
        rel="noreferrer"
        className="h-9 px-3 inline-flex items-center gap-1.5 border border-current/40 text-xs hover:opacity-80"
      >
        <ImageIcon className="w-4 h-4" strokeWidth={1.5} /> Открыть
      </a>
      <a
        href={downloadUrl}
        className="h-9 px-3 inline-flex items-center gap-1.5 border border-current/40 text-xs hover:opacity-80"
      >
        <Download className="w-4 h-4" strokeWidth={1.5} /> Скачать
      </a>
    </div>
  </div>
);
