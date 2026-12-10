import React, { useEffect, useMemo, useState } from 'react';
import { Award, Loader2, Plus, Search, X } from 'lucide-react';
import { isHomebrewFeat, loadStaticFeats, type FeatEntry } from '../../lib/feats';

interface FeatPickerModalProps {
  /** Черты, уже записанные в лист — их не предлагаем повторно. */
  existing: Set<string>;
  busyName: string | null;
  onPick: (feat: FeatEntry) => void;
  onClose: () => void;
}

/**
 * Выбор черты прямо из листа персонажа: второй путь рядом с вкладкой «Черты».
 * Список тот же (public/data/compendium/feats.json), поэтому лист и справочник
 * не расходятся.
 */
export const FeatPickerModal: React.FC<FeatPickerModalProps> = ({
  existing,
  busyName,
  onPick,
  onClose,
}) => {
  const [feats, setFeats] = useState<FeatEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let cancelled = false;
    loadStaticFeats()
      .then((rows) => {
        if (!cancelled) setFeats(rows);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Не удалось загрузить черты');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return feats
      .filter((feat) => {
        if (!needle) return true;
        const haystack = `${feat.name} ${feat.nameEn ?? ''} ${feat.source ?? ''} ${
          feat.prerequisite ?? ''
        }`.toLowerCase();
        return haystack.includes(needle);
      })
      .slice(0, 80);
  }, [feats, query]);

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="glass-panel hud-cut w-full max-w-2xl max-h-[80vh] flex flex-col"
      >
        <div className="flex items-center justify-between gap-3 p-4 border-b border-border">
          <div className="flex items-center gap-2">
            <Award className="w-4 h-4 text-accent" strokeWidth={1.6} />
            <div>
              <div className="text-sm text-text">Добавить черту в лист</div>
              <div className="text-[11px] text-muted">
                Справочник dnd.su · запись появится в блоке «Черты (Feats)»
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-muted hover:text-accent transition-colors"
            title="Закрыть"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 border-b border-border">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Название, преимущество, источник…"
              className="anime-input w-full h-9 pl-9 pr-3 text-sm"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-3 space-y-1.5">
          {loading ? (
            <div className="flex items-center gap-2 text-xs text-muted p-3">
              <Loader2 className="w-4 h-4 animate-spin" /> Загружаем черты…
            </div>
          ) : error ? (
            <div className="text-xs text-danger p-3">{error}</div>
          ) : visible.length === 0 ? (
            <div className="text-xs text-muted p-3">Ничего не найдено.</div>
          ) : (
            visible.map((feat) => {
              const already = existing.has(feat.name.toLowerCase());
              const busy = busyName === feat.key;
              return (
                <div
                  key={feat.key}
                  className="flex items-center gap-3 p-2 border border-border/60 hover:border-border bg-surface/40"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm text-text truncate">{feat.name}</span>
                      {feat.source ? (
                        <span
                          className={`font-mono text-[10px] px-1.5 py-0.5 border ${
                            isHomebrewFeat(feat)
                              ? 'border-warning/40 text-warning'
                              : 'border-border text-muted'
                          }`}
                        >
                          {feat.source}
                        </span>
                      ) : null}
                    </div>
                    {feat.prerequisite ? (
                      <div className="text-[11px] text-muted truncate">
                        Преимущество: {feat.prerequisite}
                      </div>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    disabled={already || busy}
                    onClick={() => onPick(feat)}
                    className="hud-btn-secondary h-8 px-2.5 text-xs inline-flex items-center gap-1 disabled:opacity-50"
                    title={already ? 'Уже записана в лист' : 'Добавить в лист'}
                  >
                    {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                    {already ? 'Есть' : 'В лист'}
                  </button>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
