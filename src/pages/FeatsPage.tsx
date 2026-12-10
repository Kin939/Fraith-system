import React, { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Award, CheckCircle2, Loader2, Plus, Search } from 'lucide-react';
import { Pagination } from '../components/common/Pagination';
import { SectionSkeleton } from '../components/common/SectionSkeleton';
import { apiFetch } from '../lib/api';
import {
  appendFeatToRawLss,
  featsFromRawLss,
  isHomebrewFeat,
  loadStaticFeats,
  type FeatEntry,
} from '../lib/feats';
import { useCampaignStore, useSectionData } from '../lib/store';
import type { CharacterProfile, PlayerId } from '../lib/types';

const PAGE_SIZE = 24;

type SectionFilter = 'all' | 'official' | 'homebrew';
type FeatSort = 'vanilla' | 'name' | 'source';

const SORTS: Array<{ id: FeatSort; label: string }> = [
  { id: 'vanilla', label: 'Сначала ванильное D&D' },
  { id: 'name', label: 'Название: А–Я' },
  { id: 'source', label: 'Источник' },
];

const FILTERS: Array<{ id: SectionFilter; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'official', label: 'Официальные' },
  { id: 'homebrew', label: 'Хоумбрю' },
];

const VANILLA_SOURCES = new Set(['PH14', 'PHB', 'PH']);

function sourceTier(feat: FeatEntry): number {
  const raw = (feat.source ?? '').trim();
  if (!raw) return 2;
  const upper = raw.toUpperCase();
  if (VANILLA_SOURCES.has(upper)) return 0;
  if (isHomebrewFeat(feat)) return 3;
  if (upper === 'UA') return 2;
  return 1;
}

function sortFeats(feats: FeatEntry[], sort: FeatSort): FeatEntry[] {
  const list = [...feats];
  switch (sort) {
    case 'name':
      return list.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    case 'source':
      return list.sort(
        (a, b) =>
          (a.source || 'Я').localeCompare(b.source || 'Я', 'ru') ||
          a.name.localeCompare(b.name, 'ru')
      );
    case 'vanilla':
    default:
      return list.sort(
        (a, b) =>
          sourceTier(a) - sourceTier(b) ||
          (a.source || 'Я').localeCompare(b.source || 'Я', 'ru') ||
          a.name.localeCompare(b.name, 'ru')
      );
  }
}

/**
 * Вкладка «Черты»: весь список черт dnd.su с поиском и страницами, плюс
 * добавление черты в лист персонажа прямо отсюда. Второй путь — сам лист:
 * там у блока «Черты (Feats)» есть редактор.
 */
export const FeatsPage: React.FC = () => {
  const user = useCampaignStore((s) => s.user);
  const pushToast = useCampaignStore((s) => s.pushToast);
  const charactersById = useCampaignStore((s) => s.charactersById);
  const dmSelectedPlayerId = useCampaignStore((s) => s.dmSelectedPlayerId);
  const updateCharacterProfileInStore = useCampaignStore((s) => s.updateCharacterProfileInStore);

  // Имена героев для выбора цели у Мастера едут тем же срезом, что и компендиум.
  useSectionData('characters');

  const isDm = user?.role === 'dm';
  const ownPlayerId = (user?.playerId ?? 1) as PlayerId;
  const [targetId, setTargetId] = useState<PlayerId>(isDm ? dmSelectedPlayerId : ownPlayerId);

  const [feats, setFeats] = useState<FeatEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [sectionFilter, setSectionFilter] = useState<SectionFilter>('all');
  const [sort, setSort] = useState<FeatSort>('vanilla');
  const [page, setPage] = useState(1);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [rawSheet, setRawSheet] = useState<string | null>(null);
  const [sheetLoading, setSheetLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    loadStaticFeats()
      .then((rows) => {
        if (!cancelled) setFeats(rows);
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
  }, []);

  // Лист цели: нужен, чтобы не добавлять одну и ту же черту дважды.
  const loadSheet = useCallback(async (playerId: PlayerId) => {
    setSheetLoading(true);
    try {
      const data = await apiFetch<{ profile: CharacterProfile }>(`/api/player/${playerId}`);
      setRawSheet(data.profile?.rawLssJson ?? null);
    } catch {
      setRawSheet(null);
    } finally {
      setSheetLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSheet(targetId);
  }, [loadSheet, targetId]);

  const inSheet = useMemo(() => featsFromRawLss(rawSheet), [rawSheet]);

  const visible = useMemo(() => {
    const needle = deferredQuery.trim().toLowerCase();
    const matched = feats.filter((feat) => {
      if (sectionFilter === 'official' && isHomebrewFeat(feat)) return false;
      if (sectionFilter === 'homebrew' && !isHomebrewFeat(feat)) return false;
      if (!needle) return true;
      const haystack = `${feat.name} ${feat.nameEn ?? ''} ${feat.source ?? ''} ${
        feat.prerequisite ?? ''
      } ${feat.description ?? ''}`.toLowerCase();
      return haystack.includes(needle);
    });
    return sortFeats(matched, sort);
  }, [deferredQuery, feats, sectionFilter, sort]);

  useEffect(() => {
    setPage(1);
  }, [deferredQuery, sectionFilter, sort]);

  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageItems = useMemo(
    () => visible.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE),
    [visible, currentPage]
  );

  const handleAdd = async (feat: FeatEntry) => {
    if (sheetLoading) return;
    if (!rawSheet) {
      pushToast({
        title: 'Сначала создайте лист',
        message: 'Черту некуда записать: у персонажа ещё нет листа. Откройте «Мой персонаж».',
        variant: 'warning',
      });
      return;
    }
    setBusyKey(feat.key);
    try {
      const lssJson = appendFeatToRawLss(rawSheet, feat);
      const data = await apiFetch<{ profile: CharacterProfile }>(
        `/api/player/${targetId}/sync-lss`,
        { method: 'POST', body: JSON.stringify({ lssJson }) }
      );
      if (data.profile) updateCharacterProfileInStore(targetId, data.profile);
      setRawSheet(data.profile?.rawLssJson ?? JSON.stringify(lssJson));
      pushToast({
        title: 'Черта добавлена в лист',
        message: `${feat.name} — в блоке «Черты (Feats)»`,
        variant: 'success',
      });
    } catch (err) {
      pushToast({
        title: 'Не удалось добавить черту',
        message: err instanceof Error ? err.message : 'Попробуйте ещё раз',
        variant: 'error',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const targetName =
    (charactersById[targetId]?.characterName ?? '').trim() || `Игрок ${targetId}`;

  if (loading && feats.length === 0) return <SectionSkeleton title="Черты" />;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-baseline gap-3 flex-wrap">
            <h1 className="font-medium text-2xl text-text">Черты</h1>
            <span className="font-mono text-xs text-muted tabular-nums">
              {visible.length} из {feats.length}
            </span>
          </div>
          <p className="text-xs text-secondary mt-1">
            Справочник dnd.su. Черта добавляется в лист персонажа кнопкой на карточке —
            или из самого листа, в блоке «Черты (Feats)».
          </p>
        </div>

        {isDm ? (
          <label className="flex items-center gap-2 text-xs text-secondary">
            <span>В лист:</span>
            <select
              className="anime-input h-9 py-0"
              value={targetId}
              onChange={(event) => setTargetId(Number(event.target.value) as PlayerId)}
            >
              {([1, 2, 3] as PlayerId[]).map((id) => (
                <option key={id} value={id}>
                  {(charactersById[id]?.characterName ?? '').trim() || `Игрок ${id}`}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="text-xs text-muted">В лист: {targetName}</span>
        )}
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
            placeholder="Поиск черты, преимущества или описания"
            aria-label="Поиск черты"
          />
        </div>

        <label className="flex items-center gap-2">
          <span className="sr-only">Сортировка черт</span>
          <select
            className="anime-input h-9 py-0"
            value={sort}
            onChange={(event) => setSort(event.target.value as FeatSort)}
            title="Сортировка черт"
          >
            {SORTS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        <div className="flex items-center gap-1">
          {FILTERS.map((filter) => {
            const active = sectionFilter === filter.id;
            return (
              <button
                key={filter.id}
                type="button"
                onClick={() => setSectionFilter(filter.id)}
                className={`h-9 px-3 flex items-center gap-1.5 border text-xs transition-colors ${
                  active
                    ? 'border-primary/60 bg-primary/15 text-text'
                    : 'border-border text-secondary hover:text-text'
                }`}
              >
                {filter.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && feats.length === 0 ? (
        <div className="hud-panel p-4 text-sm text-negative">{error}</div>
      ) : visible.length === 0 ? (
        <div className="hud-panel p-6 text-sm text-secondary text-center">
          {feats.length === 0
            ? 'Список черт ещё не загружен — запустите синхронизацию с dnd.su.'
            : 'Ничего не найдено — измените запрос или фильтр.'}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 lg:grid-cols-2">
            {pageItems.map((feat) => {
              const added = inSheet.has(feat.name.toLowerCase());
              const expanded = expandedKey === feat.key;
              return (
                <article key={feat.key} className="hud-panel p-4 flex flex-col gap-2">
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => setExpandedKey(expanded ? null : feat.key)}
                      className="text-left min-w-0"
                    >
                      <span className="flex items-center gap-2 flex-wrap">
                        <Award className="w-4 h-4 text-primary shrink-0" strokeWidth={1.5} />
                        <span className="font-medium text-sm text-text">{feat.name}</span>
                        {feat.nameEn ? (
                          <span className="font-mono text-[10px] text-muted">{feat.nameEn}</span>
                        ) : null}
                      </span>
                      <span className="mt-1 flex items-center gap-2 flex-wrap">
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
                        {feat.prerequisite ? (
                          <span className="text-[11px] text-secondary">
                            Преимущество: {feat.prerequisite}
                          </span>
                        ) : null}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleAdd(feat)}
                      disabled={busyKey === feat.key || sheetLoading}
                      title={added ? 'Черта уже в листе — добавится ещё раз' : 'Добавить в лист'}
                      className={`h-8 px-2 flex items-center gap-1.5 border text-xs shrink-0 transition-colors ${
                        added
                          ? 'border-positive/50 text-positive'
                          : 'border-primary/60 bg-primary/15 text-text hover:bg-primary/25'
                      }`}
                    >
                      {busyKey === feat.key ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                      ) : added ? (
                        <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                      ) : (
                        <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                      )}
                      {added ? 'В листе' : 'В лист'}
                    </button>
                  </div>

                  {feat.description ? (
                    <p
                      className={`text-xs text-secondary leading-relaxed ${
                        expanded ? '' : 'line-clamp-3'
                      }`}
                    >
                      {feat.description}
                    </p>
                  ) : null}

                  {expanded || (feat.traits?.length ?? 0) > 0 ? (
                    <div className="space-y-1.5">
                      {(feat.traits ?? []).map((trait, index) => (
                        <p key={`${feat.key}-${index}`} className="text-xs text-secondary">
                          <span className="text-text">{trait.name}.</span> {trait.text}
                        </p>
                      ))}
                    </div>
                  ) : null}
                </article>
              );
            })}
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
    </div>
  );
};
