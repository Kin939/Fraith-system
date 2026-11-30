import React, { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, CircleDashed, Loader2, Plus, RefreshCw, Search } from 'lucide-react';
import { CompendiumCard } from '../components/compendium/CompendiumCard';
import { CompendiumEditor } from '../components/compendium/CompendiumEditor';
import { apiFetch } from '../lib/api';
import {
  COMPENDIUM_META,
  compendiumMatches,
  mergeCompendium,
  type CompendiumCustomRow,
  type CompendiumEntry,
  type CompendiumKind,
  type CompendiumResponse,
} from '../lib/compendium';
import { filterCompendiumResponse, loadStaticCompendium } from '../lib/compendiumData';
import { useCampaignStore } from '../lib/store';

type StatusFilter = 'all' | 'obtained' | 'missing';

const STATUS_FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'obtained', label: 'Получено' },
  { id: 'missing', label: 'Не получено' },
];

interface CompendiumPageProps {
  kind: CompendiumKind;
}

/**
 * Общая страница трёх вкладок компендиума: «Артефакты», «Рассы»,
 * «Предыстории». Контент — справочник dnd.su + записи Мастера; статус
 * «получено» отмечает только Мастер.
 */
export const CompendiumPage: React.FC<CompendiumPageProps> = ({ kind }) => {
  const user = useCampaignStore((s) => s.user);
  const pushToast = useCampaignStore((s) => s.pushToast);
  const meta = COMPENDIUM_META[kind];
  const isDm = user?.role === 'dm';

  const [staticEntries, setStaticEntries] = useState<CompendiumEntry[]>([]);
  const [response, setResponse] = useState<CompendiumResponse>({ custom: [], obtained: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<CompendiumCustomRow | null>(null);

  const loadStatic = useCallback(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadStaticCompendium(kind)
      .then((rows) => {
        if (!cancelled) setStaticEntries(rows);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Ошибка загрузки');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [kind]);

  const loadServer = useCallback(() => {
    apiFetch<CompendiumResponse>('/api/compendium')
      .then((data) => setResponse({ custom: data.custom ?? [], obtained: data.obtained ?? [] }))
      .catch((err) => {
        setError((prev) => prev ?? (err instanceof Error ? err.message : 'Ошибка загрузки'));
      });
  }, []);

  useEffect(() => loadStatic(), [loadStatic]);
  useEffect(() => loadServer(), [loadServer]);

  useEffect(() => {
    const onUpdated = () => loadServer();
    window.addEventListener('fraith:compendium-updated', onUpdated);
    return () => window.removeEventListener('fraith:compendium-updated', onUpdated);
  }, [loadServer]);

  useEffect(() => {
    setExpandedKey(null);
    setQuery('');
    setStatusFilter('all');
  }, [kind]);

  const entries = useMemo(() => {
    const scoped = filterCompendiumResponse(response, kind);
    return mergeCompendium(staticEntries, scoped.custom, scoped.obtained);
  }, [response, kind, staticEntries]);

  const obtainedCount = entries.filter((entry) => entry.obtained).length;

  const visible = useMemo(() => {
    const matched = entries.filter((entry) => {
      if (statusFilter === 'obtained' && !entry.obtained) return false;
      if (statusFilter === 'missing' && entry.obtained) return false;
      return compendiumMatches(entry, deferredQuery);
    });
    return matched;
  }, [deferredQuery, entries, statusFilter]);

  const handleToggleObtained = async (entry: CompendiumEntry) => {
    if (!isDm) {
      pushToast({
        title: 'Отметку ставит Мастер',
        message: 'Игроки видят статус «получено», но не меняют его.',
        variant: 'info',
      });
      return;
    }
    setBusyKey(entry.key);
    try {
      const data = await apiFetch<CompendiumResponse & { error?: string }>(
        '/api/compendium/obtained',
        {
          method: 'PATCH',
          body: JSON.stringify({ kind, entryKey: entry.key, obtained: !entry.obtained }),
        }
      );
      setResponse({ custom: data.custom ?? [], obtained: data.obtained ?? [] });
      pushToast({
        title: entry.obtained ? 'Отметка снята' : 'Отмечено как полученное',
        message: entry.name,
        variant: 'success',
      });
    } catch (err) {
      pushToast({
        title: 'Не удалось изменить статус',
        message: err instanceof Error ? err.message : 'Попробуйте ещё раз',
        variant: 'error',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDelete = async (entry: CompendiumEntry) => {
    if (!isDm || !entry.id) return;
    const confirmed = window.confirm(`Удалить «${entry.name}»? Действие необратимо.`);
    if (!confirmed) return;
    setBusyKey(entry.key);
    try {
      const data = await apiFetch<CompendiumResponse>(`/api/dm/compendium/${entry.id}`, {
        method: 'DELETE',
      });
      setResponse({ custom: data.custom ?? [], obtained: data.obtained ?? [] });
      pushToast({ title: 'Запись удалена', message: entry.name, variant: 'info' });
    } catch (err) {
      pushToast({
        title: 'Не удалось удалить',
        message: err instanceof Error ? err.message : 'Попробуйте ещё раз',
        variant: 'error',
      });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-baseline gap-3 flex-wrap">
            <h1 className="font-medium text-2xl text-text">{meta.title}</h1>
            <span className="font-mono text-xs text-muted tabular-nums">
              Получено {obtainedCount} из {entries.length}
            </span>
          </div>
          <p className="text-xs text-secondary mt-1">
            Справочник dnd.su и записи Мастера. Статус «получено» отмечает только Мастер —
            игроки видят его на этой странице и больше нигде.
          </p>
        </div>

        {isDm ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setEditing(null);
                setEditorOpen(true);
              }}
              className="h-9 px-3 flex items-center gap-2 border border-primary/60 bg-primary/15 text-sm text-text hover:bg-primary/25 transition-colors"
            >
              <Plus className="w-4 h-4" strokeWidth={1.5} />
              {meta.newLabel}
            </button>
            <button
              type="button"
              onClick={() => {
                loadStatic();
                loadServer();
              }}
              title="Обновить список"
              className="w-9 h-9 flex items-center justify-center border border-border text-muted hover:text-text transition-colors"
            >
              <RefreshCw className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        ) : null}
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[220px]">
          <Search
            className="w-4 h-4 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
            strokeWidth={1.5}
          />
          <input
            className="anime-input w-full pl-8"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={meta.searchPlaceholder}
            aria-label={meta.searchPlaceholder}
          />
        </div>
        <div className="flex items-center gap-1">
          {STATUS_FILTERS.map((filter) => {
            const active = statusFilter === filter.id;
            return (
              <button
                key={filter.id}
                type="button"
                onClick={() => setStatusFilter(filter.id)}
                className={`h-9 px-3 flex items-center gap-1.5 border text-xs transition-colors ${
                  active
                    ? 'border-primary/60 bg-primary/15 text-text'
                    : 'border-border text-secondary hover:text-text'
                }`}
              >
                {filter.id === 'obtained' ? (
                  <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                ) : filter.id === 'missing' ? (
                  <CircleDashed className="w-3.5 h-3.5" strokeWidth={1.5} />
                ) : null}
                {filter.label}
              </button>
            );
          })}
        </div>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-secondary py-10 justify-center">
          <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
          Загружаем {meta.plural}…
        </div>
      ) : error && entries.length === 0 ? (
        <div className="hud-panel p-4 text-sm text-negative">{error}</div>
      ) : visible.length === 0 ? (
        <div className="hud-panel p-6 text-sm text-secondary text-center">
          {entries.length === 0
            ? meta.emptyText
            : 'Ничего не найдено — измените запрос или фильтр.'}
        </div>
      ) : (
        <div className="grid gap-3 lg:grid-cols-2">
          {visible.map((entry) => (
            <CompendiumCard
              key={entry.key}
              entry={entry}
              kind={kind}
              isDm={Boolean(isDm)}
              expanded={expandedKey === entry.key}
              busy={busyKey === entry.key}
              onToggleExpand={() =>
                setExpandedKey((prev) => (prev === entry.key ? null : entry.key))
              }
              onToggleObtained={() => void handleToggleObtained(entry)}
              onEdit={() => {
                const custom = response.custom.find(
                  (row) => row.kind === kind && `custom:${row.id}` === entry.key
                );
                if (!custom) return;
                setEditing(custom);
                setEditorOpen(true);
              }}
              onDelete={() => void handleDelete(entry)}
            />
          ))}
        </div>
      )}

      {editorOpen && isDm ? (
        <CompendiumEditor
          kind={kind}
          editing={editing}
          onClose={() => {
            setEditorOpen(false);
            setEditing(null);
          }}
          onSaved={(data) => setResponse({ custom: data.custom ?? [], obtained: data.obtained ?? [] })}
        />
      ) : null}
    </div>
  );
};
