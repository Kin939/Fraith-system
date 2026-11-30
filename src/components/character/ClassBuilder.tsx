import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  Check,
  ChevronDown,
  Loader2,
  Save,
  Sparkles,
  Undo2,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  buildHasContent,
  choiceKey,
  clampLevel,
  emptyBuild,
  toBuildInput,
  type CharacterBuild,
} from '../../lib/characterBuild';
import {
  fetchCharacterBuild,
  saveCharacterBuild,
} from '../../lib/characterBuildApi';
import {
  buildFeatures,
  findClass,
  findSubclass,
  loadClassCompendium,
  loadStaticCompendium,
  poolOptions,
  proficiencyBonus,
  type ClassCompendium,
  type ClassData,
  type ClassFeature,
  type SubclassData,
} from '../../lib/compendiumData';
import {
  mergeCompendium,
  type CompendiumEntry,
  type CompendiumResponse,
} from '../../lib/compendium';
import { useCampaignStore } from '../../lib/store';
import type { PlayerId } from '../../lib/types';
import {
  ensureObj,
  mutateLssRawJson,
  plainTextToLssDoc,
  setLssField,
} from '../../lib/lssSheetParser';

interface ClassBuilderProps {
  playerId: PlayerId;
  canEdit: boolean;
  rawLssJson: string | null | undefined;
  onWriteToSheet: (lssJson: unknown) => Promise<void>;
}

const CHOICE_PREVIEW_LIMIT = 40;

function summaryChips(
  cls: ClassData | null,
  subclass: SubclassData | null,
  race: CompendiumEntry | null,
  background: CompendiumEntry | null,
  level: number
): string[] {
  const chips: string[] = [];
  if (cls) chips.push(cls.name);
  chips.push(`${level} ур.`);
  if (subclass) chips.push(subclass.name);
  if (race) chips.push(race.name);
  if (background) chips.push(background.name);
  return chips;
}

function featuresToSheetText(
  cls: ClassData,
  subclass: SubclassData | null,
  level: number,
  features: ClassFeature[],
  choices: Record<string, string[]>,
  compendium: ClassCompendium | null
): string {
  const lines: string[] = [];
  lines.push(`# ${cls.name} (${cls.nameEn}), ${level} ур.`);
  if (subclass) lines.push(`## Подкласс: ${subclass.name}`);
  let currentLevel = -1;
  for (const feature of features) {
    if (feature.level !== currentLevel) {
      currentLevel = feature.level;
      lines.push(`## ${currentLevel} уровень`);
    }
    lines.push(`**${feature.name}** — ${feature.text}`);
    if (feature.choice) {
      const picked = choices[choiceKey(feature.name, feature.choice.pool)] ?? [];
      const names = picked
        .map((key) => poolOptions(compendium, feature.choice?.pool).find((o) => o.key === key)?.name)
        .filter((value): value is string => Boolean(value));
      if (names.length > 0) {
        lines.push(`> ${feature.choice.label}: ${names.join(', ')}`);
      }
    }
  }
  return lines.join('\n');
}

export const ClassBuilder: React.FC<ClassBuilderProps> = ({
  playerId,
  canEdit,
  rawLssJson,
  onWriteToSheet,
}) => {
  const pushToast = useCampaignStore((s) => s.pushToast);

  const [compendium, setCompendium] = useState<ClassCompendium | null>(null);
  const [races, setRaces] = useState<CompendiumEntry[]>([]);
  const [backgrounds, setBackgrounds] = useState<CompendiumEntry[]>([]);
  const [build, setBuild] = useState<CharacterBuild>(() => emptyBuild(playerId));
  const [draft, setDraft] = useState<CharacterBuild>(() => emptyBuild(playerId));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [classData, raceData, backgroundData, server, stored] = await Promise.all([
        loadClassCompendium(),
        loadStaticCompendium('race'),
        loadStaticCompendium('background'),
        apiFetch<CompendiumResponse>('/api/compendium').catch(
          (): CompendiumResponse => ({ custom: [], obtained: [] })
        ),
        fetchCharacterBuild(playerId),
      ]);
      setCompendium(classData);
      const raceCustom = server.custom.filter((row) => row.kind === 'race');
      const backgroundCustom = server.custom.filter((row) => row.kind === 'background');
      setRaces(mergeCompendium(raceData, raceCustom, server.obtained));
      setBackgrounds(mergeCompendium(backgroundData, backgroundCustom, server.obtained));
      setBuild(stored);
      setDraft(stored);
      setExpanded(!buildHasContent(stored) && canEdit);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось загрузить конструктор');
    } finally {
      setLoading(false);
    }
  }, [canEdit, playerId]);

  useEffect(() => {
    void load();
  }, [load]);

  const cls = useMemo(() => findClass(compendium, draft.classKey), [compendium, draft.classKey]);
  const subclass = useMemo(() => findSubclass(cls, draft.subclassKey), [cls, draft.subclassKey]);
  const race = useMemo(
    () => races.find((entry) => entry.key === draft.raceKey) ?? null,
    [races, draft.raceKey]
  );
  const background = useMemo(
    () => backgrounds.find((entry) => entry.key === draft.backgroundKey) ?? null,
    [backgrounds, draft.backgroundKey]
  );

  const level = clampLevel(draft.level);
  const features = useMemo(
    () => (cls ? buildFeatures(cls, subclass, level) : []),
    [cls, level, subclass]
  );
  const choiceFeatures = useMemo(
    () => features.filter((feature) => feature.choice),
    [features]
  );

  const missingChoices = useMemo(() => {
    const missing: string[] = [];
    for (const feature of choiceFeatures) {
      if (!feature.choice) continue;
      const picked = draft.choices[choiceKey(feature.name, feature.choice.pool)] ?? [];
      if (picked.length < feature.choice.count) {
        missing.push(`${feature.choice.label} (${feature.level} ур.)`);
      }
    }
    return missing;
  }, [choiceFeatures, draft.choices]);

  const dirty = useMemo(
    () => JSON.stringify(toBuildInput(build)) !== JSON.stringify(toBuildInput(draft)),
    [build, draft]
  );

  const setField = <K extends keyof CharacterBuild>(key: K, value: CharacterBuild[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleClassChange = (classKey: string) => {
    const nextClass = findClass(compendium, classKey || null);
    setDraft((prev) => ({
      ...prev,
      classKey: classKey || null,
      subclassKey: null,
      choices: {},
      level: nextClass ? Math.max(clampLevel(prev.level), 1) : prev.level,
    }));
  };

  const handleLevelChange = (raw: number) => {
    const next = clampLevel(raw);
    setDraft((prev) => ({ ...prev, level: next }));
  };

  const toggleOption = (feature: ClassFeature, optionKey: string) => {
    if (!feature.choice) return;
    const key = choiceKey(feature.name, feature.choice.pool);
    const limit = Math.max(1, feature.choice.count);
    setDraft((prev) => {
      const current = prev.choices[key] ?? [];
      let next: string[];
      if (current.includes(optionKey)) {
        next = current.filter((item) => item !== optionKey);
      } else if (limit === 1) {
        next = [optionKey];
      } else if (current.length >= limit) {
        next = [...current.slice(0, limit - 1), optionKey];
      } else {
        next = [...current, optionKey];
      }
      const choices = { ...prev.choices };
      if (next.length === 0) delete choices[key];
      else choices[key] = next;
      return { ...prev, choices };
    });
  };

  const writeInfoToSheet = async (sourceBuild: CharacterBuild) => {
    if (!rawLssJson || !cls) return;
    const nextJson = mutateLssRawJson(rawLssJson, (sheet) => {
      const info = ensureObj(sheet, 'info');
      setLssField(info, 'charClass', cls.nameEn || cls.name);
      // У homebrew-архетипов английского названия нет — пишем русское.
      setLssField(info, 'charSubclass', subclass ? subclass.nameEn || subclass.name : '');
      setLssField(info, 'level', clampLevel(sourceBuild.level));
      if (race) setLssField(info, 'race', race.name);
      if (background) setLssField(info, 'background', background.name);
    });
    await onWriteToSheet(nextJson);
  };

  const handleSave = async () => {
    if (missingChoices.length > 0) {
      pushToast({
        title: 'Выберите все опции класса',
        message: `Не хватает: ${missingChoices.join(', ')}`,
        variant: 'warning',
      });
      setExpanded(true);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const saved = await saveCharacterBuild(draft);
      setBuild(saved);
      setDraft(saved);
      try {
        await writeInfoToSheet(saved);
      } catch (sheetErr) {
        pushToast({
          title: 'Класс сохранён, но лист не обновился',
          message: sheetErr instanceof Error ? sheetErr.message : 'Попробуйте обновить лист вручную',
          variant: 'warning',
        });
      }
      pushToast({
        title: 'Конструктор сохранён',
        message: cls ? `${cls.name}, ${saved.level} уровень` : 'Персонаж обновлён',
        variant: 'success',
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Попробуйте ещё раз';
      setError(message);
      pushToast({ title: 'Не удалось сохранить', message, variant: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleWriteFeatures = async () => {
    if (!cls || !rawLssJson) {
      pushToast({
        title: 'Сначала импортируйте лист',
        message: 'Особенности вписываются в блок «Классовые и расовые черты» листа LSS.',
        variant: 'info',
      });
      return;
    }
    const confirmed = window.confirm(
      'Вписать особенности класса в блок «Классовые и расовые черты»? Текущий текст этого блока будет заменён.'
    );
    if (!confirmed) return;
    try {
      const text = featuresToSheetText(cls, subclass, level, features, draft.choices, compendium);
      const nextJson = mutateLssRawJson(rawLssJson, (sheet) => {
        const textBlock = ensureObj(sheet, 'text');
        setLssField(textBlock, 'features', plainTextToLssDoc(text));
      });
      await onWriteToSheet(nextJson);
      pushToast({
        title: 'Особенности вписаны в лист',
        message: `${features.length} особенностей, ${level} уровень`,
        variant: 'success',
      });
    } catch (err) {
      pushToast({
        title: 'Не удалось обновить лист',
        message: err instanceof Error ? err.message : 'Попробуйте ещё раз',
        variant: 'error',
      });
    }
  };

  const savedClass = useMemo(() => findClass(compendium, build.classKey), [build.classKey, compendium]);
  const savedSubclass = useMemo(
    () => findSubclass(savedClass, build.subclassKey),
    [build.subclassKey, savedClass]
  );
  const chips = summaryChips(
    savedClass,
    savedSubclass,
    races.find((entry) => entry.key === build.raceKey) ?? null,
    backgrounds.find((entry) => entry.key === build.backgroundKey) ?? null,
    clampLevel(build.level)
  );

  if (loading) {
    return (
      <section className="hud-panel p-4 flex items-center gap-2 text-sm text-secondary">
        <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
        Загружаем конструктор класса…
      </section>
    );
  }

  return (
    <section className="hud-panel">
      <header className="flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <BookMarked className="w-4 h-4 text-primary" strokeWidth={1.5} />
            <h2 className="font-medium text-text">Класс и происхождение</h2>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {chips.length > 0 ? (
              chips.map((chip, index) => (
                <span key={`${chip}-${index}`} className="hud-keycap text-[11px]">
                  {chip}
                </span>
              ))
            ) : (
              <span className="text-xs text-muted">
                Конструктор пуст — выберите класс, расу и предысторию.
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {dirty ? (
            <span className="font-mono text-[11px] text-warning">есть несохранённые изменения</span>
          ) : null}
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            className="h-9 px-3 flex items-center gap-2 border border-border text-sm text-secondary hover:text-text transition-colors"
          >
            {expanded ? 'Свернуть' : canEdit ? 'Настроить' : 'Показать'}
            <ChevronDown
              className={`w-4 h-4 transition-transform ${expanded ? 'rotate-180' : ''}`}
              strokeWidth={1.5}
            />
          </button>
        </div>
      </header>

      {expanded ? (
        <div className="border-t border-border p-4 space-y-4">
          {error ? <div className="text-sm text-negative">{error}</div> : null}

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
            <label className="space-y-1 block">
              <span className="text-xs text-secondary">Класс</span>
              <select
                className="anime-input w-full"
                value={draft.classKey ?? ''}
                disabled={!canEdit}
                onChange={(event) => handleClassChange(event.target.value)}
              >
                <option value="">— не выбран —</option>
                <optgroup label="Официальные классы">
                  {(compendium?.classes ?? [])
                    .filter((item) => !item.homebrew)
                    .map((item) => (
                      <option key={item.key} value={item.key}>
                        {item.name} ({item.nameEn})
                      </option>
                    ))}
                </optgroup>
                {(compendium?.classes ?? []).some((item) => item.homebrew) ? (
                  <optgroup label="Homebrew (dnd.su)">
                    {(compendium?.classes ?? [])
                      .filter((item) => item.homebrew)
                      .map((item) => (
                        <option key={item.key} value={item.key}>
                          {item.name}
                          {item.nameEn ? ` (${item.nameEn})` : ''}
                        </option>
                      ))}
                  </optgroup>
                ) : null}
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-xs text-secondary">Классовый уровень (1–20)</span>
              <input
                type="number"
                min={1}
                max={20}
                className="anime-input w-full font-mono tabular-nums"
                value={draft.level}
                disabled={!canEdit}
                onChange={(event) => handleLevelChange(Number(event.target.value))}
              />
            </label>

            <label className="space-y-1 block">
              <span className="text-xs text-secondary">
                {cls?.subclassTitle ?? 'Подкласс'}
              </span>
              <select
                className="anime-input w-full"
                value={draft.subclassKey ?? ''}
                disabled={!canEdit || !cls || level < cls.subclassLevel}
                onChange={(event) => {
                  const value = event.target.value || null;
                  setDraft((prev) => ({ ...prev, subclassKey: value, choices: {} }));
                }}
              >
                <option value="">
                  {!cls
                    ? '— сначала класс —'
                    : level < cls.subclassLevel
                      ? `с ${cls.subclassLevel} уровня`
                      : '— не выбран —'}
                </option>
                {(cls?.subclasses ?? []).map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-xs text-secondary">Раса</span>
              <select
                className="anime-input w-full"
                value={draft.raceKey ?? ''}
                disabled={!canEdit}
                onChange={(event) => setField('raceKey', event.target.value || null)}
              >
                <option value="">— не выбрана —</option>
                {races.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.name}
                    {entry.isCustom ? ' (дом)' : entry.source ? ` · ${entry.source}` : ''}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1 block">
              <span className="text-xs text-secondary">Предыстория</span>
              <select
                className="anime-input w-full"
                value={draft.backgroundKey ?? ''}
                disabled={!canEdit}
                onChange={(event) => setField('backgroundKey', event.target.value || null)}
              >
                <option value="">— не выбрана —</option>
                {backgrounds.map((entry) => (
                  <option key={entry.key} value={entry.key}>
                    {entry.name}
                    {entry.isCustom ? ' (дом)' : entry.source ? ` · ${entry.source}` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {cls ? (
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              <div className="hud-keycap w-full justify-between">
                <span className="text-secondary">Кость хитов</span>
                <span>d{cls.hitDie}</span>
              </div>
              <div className="hud-keycap w-full justify-between">
                <span className="text-secondary">Спасброски</span>
                <span className="truncate">{cls.saves.join(', ')}</span>
              </div>
              <div className="hud-keycap w-full justify-between">
                <span className="text-secondary">Навыки</span>
                <span>
                  {cls.skills.count} из списка
                </span>
              </div>
              <div className="hud-keycap w-full justify-between">
                <span className="text-secondary">Бонус мастерства</span>
                <span>+{proficiencyBonus(level)}</span>
              </div>
            </div>
          ) : null}

          {cls && (cls.armor || cls.weapons || cls.tools) ? (
            <div className="space-y-1">
              <h3 className="text-xs uppercase tracking-wide text-muted">Владения класса</h3>
              <ul className="space-y-1 text-sm">
                {([
                  ['Доспехи', cls.armor],
                  ['Оружие', cls.weapons],
                  ['Инструменты', cls.tools],
                ] as const)
                  .filter(([, value]) => Boolean(value))
                  .map(([label, value]) => (
                    <li key={label} className="flex gap-2">
                      <span className="text-secondary shrink-0">{label}:</span>
                      <span>{value}</span>
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}

          {cls && cls.resources.length > 0 ? (
            <div className="space-y-1">
              <h3 className="text-xs uppercase tracking-wide text-muted">Ресурсы класса</h3>
              <ul className="space-y-1">
                {cls.resources.map((resource) => (
                  <li key={resource.name} className="text-sm">
                    <span className="text-text font-medium">{resource.name}. </span>
                    <span className="text-secondary">{resource.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {choiceFeatures.length > 0 ? (
            <div className="space-y-3">
              <h3 className="text-xs uppercase tracking-wide text-muted">
                Выбор опций класса
              </h3>
              {choiceFeatures.map((feature) => {
                if (!feature.choice) return null;
                const key = choiceKey(feature.name, feature.choice.pool);
                const picked = draft.choices[key] ?? [];
                const options = poolOptions(compendium, feature.choice.pool);
                const complete = picked.length >= feature.choice.count;
                return (
                  <div key={`${key}-${feature.level}`} className="space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm text-text">{feature.choice.label}</span>
                      <span className="font-mono text-[11px] text-muted">
                        {picked.length}/{feature.choice.count} · {feature.level} ур.
                      </span>
                      {complete ? (
                        <Check className="w-3.5 h-3.5 text-positive" strokeWidth={2} />
                      ) : (
                        <span className="text-[11px] text-warning">выберите</span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {options.slice(0, CHOICE_PREVIEW_LIMIT).map((option) => {
                        const active = picked.includes(option.key);
                        return (
                          <button
                            key={option.key}
                            type="button"
                            disabled={!canEdit}
                            onClick={() => toggleOption(feature, option.key)}
                            title={option.text}
                            className={`h-7 px-2 text-xs border transition-colors ${
                              active
                                ? 'border-primary/60 bg-primary/15 text-text'
                                : 'border-border text-secondary hover:text-text'
                            } ${canEdit ? '' : 'opacity-70 cursor-not-allowed'}`}
                          >
                            {option.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}

          {cls ? (
            <div className="space-y-2">
              <h3 className="text-xs uppercase tracking-wide text-muted">
                Особенности по уровню ({features.length})
              </h3>
              <ol className="space-y-2">
                {features.map((feature) => (
                  <li
                    key={`${feature.source}-${feature.level}-${feature.name}`}
                    className="flex gap-3 text-sm"
                  >
                    <span className="hud-keycap shrink-0 h-6 text-[10px] w-12 justify-center">
                      {feature.level} ур.
                    </span>
                    <div className="min-w-0">
                      <span className="text-text font-medium">{feature.name}</span>
                      {feature.source === 'subclass' ? (
                        <span className="ml-2 text-[10px] uppercase tracking-wide text-primary/80">
                          {feature.subclassName}
                        </span>
                      ) : null}
                      <p className="text-secondary leading-relaxed">{feature.text}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          {race || background ? (
            <div className="grid gap-3 md:grid-cols-2">
              {race ? (
                <div className="rim-card p-3 space-y-1">
                  <h4 className="text-sm text-text font-medium">Раса: {race.name}</h4>
                  <p className="text-xs text-secondary">{race.description}</p>
                  <ul className="space-y-1">
                    {race.traits.slice(0, 6).map((trait) => (
                      <li key={trait.name} className="text-xs text-secondary">
                        <span className="text-text">{trait.name}.</span> {trait.text}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {background ? (
                <div className="rim-card p-3 space-y-1">
                  <h4 className="text-sm text-text font-medium">
                    Предыстория: {background.name}
                  </h4>
                  <p className="text-xs text-secondary">{background.description}</p>
                  <ul className="space-y-1">
                    {background.traits.slice(0, 6).map((trait) => (
                      <li key={trait.name} className="text-xs text-secondary">
                        <span className="text-text">{trait.name}.</span> {trait.text}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          <footer className="flex flex-wrap items-center gap-2 pt-1">
            {canEdit ? (
              <>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  disabled={saving || !dirty}
                  className="h-9 px-3 flex items-center gap-2 border border-primary/60 bg-primary/15 text-sm text-text hover:bg-primary/25 transition-colors disabled:opacity-50"
                >
                  {saving ? (
                    <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
                  ) : (
                    <Save className="w-4 h-4" strokeWidth={1.5} />
                  )}
                  Сохранить
                </button>
                <button
                  type="button"
                  onClick={() => setDraft(build)}
                  disabled={saving || !dirty}
                  className="h-9 px-3 flex items-center gap-2 border border-border text-sm text-secondary hover:text-text transition-colors disabled:opacity-50"
                >
                  <Undo2 className="w-4 h-4" strokeWidth={1.5} />
                  Отменить
                </button>
                <button
                  type="button"
                  onClick={() => void handleWriteFeatures()}
                  disabled={saving || !cls}
                  className="h-9 px-3 flex items-center gap-2 border border-border text-sm text-secondary hover:text-text transition-colors disabled:opacity-50"
                  title="Записать список особенностей в блок «Классовые и расовые черты» листа LSS"
                >
                  <Sparkles className="w-4 h-4" strokeWidth={1.5} />
                  Вписать особенности в лист
                </button>
              </>
            ) : (
              <span className="text-xs text-muted">
                Редактировать конструктор может владелец персонажа или Мастер.
              </span>
            )}
          </footer>
        </div>
      ) : null}
    </section>
  );
};
