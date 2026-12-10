import React, { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import {
  ArrowDownAZ,
  ArrowUpAZ,
  CheckCircle2,
  CircleDashed,
  Gem,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  UserRoundCheck,
  UserRoundX,
} from 'lucide-react';
import { CompendiumCard } from '../components/compendium/CompendiumCard';
import { CompendiumEditor } from '../components/compendium/CompendiumEditor';
import { apiFetch } from '../lib/api';
import {
  COMPENDIUM_META,
  compendiumMatches,
  isHomebrewSource,
  mergeCompendium,
  type CompendiumCustomRow,
  type CompendiumEntry,
  type CompendiumKind,
  type CompendiumResponse,
} from '../lib/compendium';
import { filterCompendiumResponse, loadStaticCompendium } from '../lib/compendiumData';
import { SectionSkeleton } from '../components/common/SectionSkeleton';
import { Pagination } from '../components/common/Pagination';
import { useCampaignStore, useSectionData } from '../lib/store';
import type { PlayerId } from '../lib/types';

type EntryFilter = 'all' | 'obtained' | 'missing' | 'selected' | 'free';
type EntrySort = 'name' | 'name-desc' | 'rarity' | 'rarity-asc' | 'obtained' | 'source' | 'vanilla';

/** Сколько карточек на страницу: столько же, сколько в бестиарии. */
const PAGE_SIZE = 24;

const ARTIFACT_FILTERS: Array<{ id: EntryFilter; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'obtained', label: 'Получено' },
  { id: 'missing', label: 'Не получено' },
];

const SELECTION_FILTERS: Array<{ id: EntryFilter; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'selected', label: 'Выбраны' },
  { id: 'free', label: 'Не выбраны' },
];

const ARTIFACT_SORTS: Array<{ id: EntrySort; label: string }> = [
  { id: 'rarity-asc', label: 'Редкость: от обычного к легендарному' },
  { id: 'rarity', label: 'Редкость: легендарные сверху' },
  { id: 'name', label: 'Название: А–Я' },
  { id: 'name-desc', label: 'Название: Я–А' },
  { id: 'obtained', label: 'Сначала полученные' },
  { id: 'source', label: 'Источник' },
];

/**
 * Расы и предыстории сортируются «сначала ванильное D&D»: базовые книги
 * (PH14) → остальные официальные → UA и записи без источника → хоумбрю.
 * Так игрок читает знакомый ему список, а не алфавитную кашу из всех книг.
 */
const SELECTION_SORTS: Array<{ id: EntrySort; label: string }> = [
  { id: 'vanilla', label: 'Сначала ванильное D&D' },
  { id: 'name', label: 'Название: А–Я' },
  { id: 'name-desc', label: 'Название: Я–А' },
  { id: 'source', label: 'Источник' },
];

const DEFAULT_SORT: Record<CompendiumKind, EntrySort> = {
  artifact: 'rarity-asc',
  race: 'vanilla',
  background: 'vanilla',
};

/** Порядок редкостей для сортировки артефактов (сильные — выше). */
const RARITY_RANK: Array<[string, number]> = [
  ['артефакт', 6],
  ['artifact', 6],
  ['легендарн', 5],
  ['legendary', 5],
  ['очень редк', 4],
  ['very rare', 4],
  ['редк', 3],
  ['rare', 3],
  ['необычн', 2],
  ['uncommon', 2],
  ['обычн', 1],
  ['common', 1],
];

function rarityRank(entry: CompendiumEntry): number {
  const haystack = `${String(entry.details?.rarity ?? '')} ${entry.subtitle}`.toLowerCase();
  for (const [needle, rank] of RARITY_RANK) {
    if (haystack.includes(needle)) return rank;
  }
  return 0;
}

/** Базовые книги: их содержимое игрок знает наизусть, оно идёт первым. */
const VANILLA_SOURCES = new Set(['PH14', 'PHB', 'PH']);

/** 0 — ванильное D&D, 1 — прочие официальные книги, 2 — UA/без источника, 3 — хоумбрю. */
function sourceTier(entry: CompendiumEntry): number {
  const raw = (entry.source ?? '').trim();
  if (!raw) return 2;
  const upper = raw.toUpperCase();
  if (VANILLA_SOURCES.has(upper)) return 0;
  if (upper === 'UA' || upper === 'HB') return upper === 'HB' ? 3 : 2;
  if (isHomebrewSource(raw)) return 3;
  return 1;
}

function sortEntries(entries: CompendiumEntry[], sort: EntrySort): CompendiumEntry[] {
  const list = [...entries];
  switch (sort) {
    case 'name-desc':
      return list.sort((a, b) => b.name.localeCompare(a.name, 'ru'));
    case 'rarity':
      return list.sort(
        (a, b) => rarityRank(b) - rarityRank(a) || a.name.localeCompare(b.name, 'ru')
      );
    case 'rarity-asc':
      // Слабые предметы первыми: список читается как лестница редкости.
      return list.sort(
        (a, b) => rarityRank(a) - rarityRank(b) || a.name.localeCompare(b.name, 'ru')
      );
    case 'vanilla':
      return list.sort(
        (a, b) =>
          sourceTier(a) - sourceTier(b) ||
          (a.source || 'Я').localeCompare(b.source || 'Я', 'ru') ||
          a.name.localeCompare(b.name, 'ru')
      );
    case 'obtained':
      return list.sort(
        (a, b) => Number(b.obtained) - Number(a.obtained) || a.name.localeCompare(b.name, 'ru')
      );
    case 'source':
      return list.sort(
        (a, b) =>
          (a.source || 'Я').localeCompare(b.source || 'Я', 'ru') ||
          a.name.localeCompare(b.name, 'ru')
      );
    case 'name':
    default:
      return list.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }
}

interface CompendiumPageProps {
  kind: CompendiumKind;
}

/**
 * Общая страница трёх вкладок компендиума: «Артефакты», «Рассы»,
 * «Предыстории». Контент — справочник dnd.su + записи Мастера.
 *
 * У артефактов есть сортировка и статус «получено» (ставит только Мастер).
 * У расс и предысторий статуса нет: показывается, кто из игроков выбрал
 * запись в конструкторе персонажа (и ничего, если не выбрал никто).
 */
export const CompendiumPage: React.FC<CompendiumPageProps> = ({ kind }) => {
  const user = useCampaignStore((s) => s.user);
  const pushToast = useCampaignStore((s) => s.pushToast);
  const charactersById = useCampaignStore((s) => s.charactersById);

  // Компендиуму нужны профили героев: грузим срез по открытию вкладки.
  const ready = useSectionData('characters');
  const meta = COMPENDIUM_META[kind];
  const isDm = user?.role === 'dm';
  const isArtifact = kind === 'artifact';

  const [staticEntries, setStaticEntries] = useState<CompendiumEntry[]>([]);
  const [response, setResponse] = useState<CompendiumResponse>({ custom: [], obtained: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [entryFilter, setEntryFilter] = useState<EntryFilter>('all');
  const [sort, setSort] = useState<EntrySort>(DEFAULT_SORT[kind]);
  const [page, setPage] = useState(1);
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
      .then((data) =>
        setResponse({
          custom: data.custom ?? [],
          obtained: data.obtained ?? [],
          builds: data.builds ?? [],
        })
      )
      .catch((err) => {
        setError((prev) => prev ?? (err instanceof Error ? err.message : 'Ошибка загрузки'));
      });
  }, []);

  useEffect(() => loadStatic(), [loadStatic]);
  useEffect(() => loadServer(), [loadServer]);

  useEffect(() => {
    const onCompendiumUpdated = () => loadServer();
    // Игрок сохранил конструктора → состав «кто какую расу выбрал» изменился.
    const onBuildUpdated = () => loadServer();
    window.addEventListener('fraith:compendium-updated', onCompendiumUpdated);
    window.addEventListener('fraith:build-updated', onBuildUpdated);
    return () => {
      window.removeEventListener('fraith:compendium-updated', onCompendiumUpdated);
      window.removeEventListener('fraith:build-updated', onBuildUpdated);
    };
  }, [loadServer]);

  useEffect(() => {
    setExpandedKey(null);
    setQuery('');
    setEntryFilter('all');
    setSort(DEFAULT_SORT[kind]);
    setPage(1);
  }, [kind]);

  // Смена фильтра/сортировки/поиска возвращает на первую страницу: иначе
  // после узкого фильтра можно оказаться на пустой седьмой.
  useEffect(() => {
    setPage(1);
  }, [deferredQuery, entryFilter, sort]);

  const entries = useMemo(() => {
    const scoped = filterCompendiumResponse(response, kind);
    return mergeCompendium(staticEntries, scoped.custom, scoped.obtained);
  }, [response, kind, staticEntries]);

  /** entryKey → игроки, выбравшие запись в конструкторе. */
  const selectionsByKey = useMemo(() => {
    const map = new Map<string, Array<{ playerId: number; label: string }>>();
    const selectedField = kind === 'race' ? 'raceKey' : kind === 'background' ? 'backgroundKey' : null;
    if (!selectedField) return map;
    for (const build of response.builds ?? []) {
      const key = build[selectedField];
      if (!key) continue;
      const character = charactersById[build.playerId as PlayerId];
      const name = (character?.characterName ?? '').trim();
      const label = name || `Игрок ${build.playerId}`;
      const list = map.get(key) ?? [];
      if (!list.some((item) => item.playerId === build.playerId)) {
        list.push({ playerId: build.playerId, label });
      }
      map.set(key, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.playerId - b.playerId);
    }
    return map;
  }, [kind, response.builds, charactersById]);

  const isEmptySelection = (entry: CompendiumEntry) =>
    (selectionsByKey.get(entry.key)?.length ?? 0) === 0;
  const selectedCount = entries.filter((entry) => !isEmptySelection(entry)).length;
  const obtainedCount = entries.filter((entry) => entry.obtained).length;

  const visible = useMemo(() => {
    const matched = entries.filter((entry) => {
      if (isArtifact) {
        if (entryFilter === 'obtained' && !entry.obtained) return false;
        if (entryFilter === 'missing' && entry.obtained) return false;
      } else {
        const taken = (selectionsByKey.get(entry.key)?.length ?? 0) > 0;
        if (entryFilter === 'selected' && !taken) return false;
        if (entryFilter === 'free' && taken) return false;
      }
      return compendiumMatches(entry, deferredQuery);
    });
    return sortEntries(matched, sort);
  }, [deferredQuery, entries, entryFilter, selectionsByKey, sort]);

  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageItems = useMemo(
    () => visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [visible, currentPage]
  );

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
      setResponse({
        custom: data.custom ?? [],
        obtained: data.obtained ?? [],
        builds: data.builds ?? [],
      });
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
      setResponse({
        custom: data.custom ?? [],
        obtained: data.obtained ?? [],
        builds: data.builds ?? [],
      });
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

  const filters = isArtifact ? ARTIFACT_FILTERS : SELECTION_FILTERS;
  const sorts = isArtifact ? ARTIFACT_SORTS : SELECTION_SORTS;

  if (!ready) return <SectionSkeleton title="Компендиум" />;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-baseline gap-3 flex-wrap">
            <h1 className="font-medium text-2xl text-text">{meta.title}</h1>
            <span className="font-mono text-xs text-muted tabular-nums">
              {isArtifact
                ? `Получено ${obtainedCount} из ${entries.length}`
                : `Выбрано игроками ${selectedCount} из ${entries.length}`}
            </span>
          </div>
          <p className="text-xs text-secondary mt-1">
            {isArtifact
              ? 'Справочник dnd.su и записи Мастера. Статус «получено» отмечает только Мастер — игроки видят его на этой странице.'
              : `Справочник dnd.su и записи Мастера. Здесь видно, кто из игроков выбрал ${
                  kind === 'race' ? 'расу' : 'предысторию'
                } в конструкторе персонажа; если не выбрал никто — отметки нет.`}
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

        <label className="flex items-center gap-2">
          <span className="sr-only">Сортировка</span>
          <span className="text-muted" aria-hidden="true">
            {sort === 'name-desc' ? (
              <ArrowUpAZ className="w-4 h-4" strokeWidth={1.5} />
            ) : sort === 'rarity' || sort === 'rarity-asc' ? (
              <Gem className="w-4 h-4" strokeWidth={1.5} />
            ) : (
              <ArrowDownAZ className="w-4 h-4" strokeWidth={1.5} />
            )}
          </span>
          <select
            className="anime-input h-9 py-0"
            value={sort}
            onChange={(event) => setSort(event.target.value as EntrySort)}
            title="Сортировка"
          >
            {sorts.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-center gap-1">
          {filters.map((filter) => {
            const active = entryFilter === filter.id;
            return (
              <button
                key={filter.id}
                type="button"
                onClick={() => setEntryFilter(filter.id)}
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
                ) : filter.id === 'selected' ? (
                  <UserRoundCheck className="w-3.5 h-3.5" strokeWidth={1.5} />
                ) : filter.id === 'free' ? (
                  <UserRoundX className="w-3.5 h-3.5" strokeWidth={1.5} />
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
        <div className="space-y-3">
          <div className="grid gap-3 lg:grid-cols-2">
            {pageItems.map((entry) => (
              <CompendiumCard
                key={entry.key}
                entry={entry}
                kind={kind}
                isDm={Boolean(isDm)}
                expanded={expandedKey === entry.key}
                busy={busyKey === entry.key}
                selectedBy={selectionsByKey.get(entry.key) ?? []}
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
          <Pagination
            page={currentPage}
            pageCount={pageCount}
            onChange={setPage}
            total={visible.length}
            pageSize={PAGE_SIZE}
          />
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
          onSaved={(data) => {
            setResponse({
              custom: data.custom ?? [],
              obtained: data.obtained ?? [],
              builds: data.builds ?? [],
            });
            loadServer();
          }}
        />
      ) : null}
    </div>
  );
};
