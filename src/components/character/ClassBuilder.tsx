import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookMarked,
  Check,
  ChevronDown,
  Loader2,
  Plus,
  Save,
  Sparkles,
  Trash2,
  Undo2,
} from 'lucide-react';
import { apiFetch } from '../../lib/api';
import {
  MAX_CLASSES,
  MAX_LEVEL,
  buildHasContent,
  choiceKey,
  clampLevel,
  emptyBuild,
  remainingLevels,
  toBuildInput,
  totalLevel,
  withClasses,
  type BuildClass,
  type CharacterBuild,
} from '../../lib/characterBuild';
import {
  fetchCharacterBuildCached,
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
import { AbilityList, type AbilityItem } from '../compendium/AbilityList';
import { AbilityIncreasePanel } from './AbilityIncreasePanel';
import { ChoiceChips } from './ChoiceChips';
import { featIncreases, raceIncreases, backgroundIncreases, classIncreases } from '../../lib/abilityIncreases';
import { useCampaignStore } from '../../lib/store';
import type { PlayerId } from '../../lib/types';
import {
  ensureObj,
  mutateLssRawJson,
  parseFullLssSheet,
  ABILITY_META,
  plainTextToLssDoc,
  setLssField,
  unwrapLssJsonMutable,
  type AbilityCode,
} from '../../lib/lssSheetParser';
import { loadStaticFeats, featsFromRawLss, type FeatEntry } from '../../lib/feats';
import {
  applyOriginChoices,
  buildOriginModel,
  defaultSelections,
  raceFixedSize,
  readChoices,
  type ChoiceSelections,
} from '../../lib/originProfs';
import { appendFeatToRawLss } from '../../lib/feats';
import {
  applyIncreasesToSheet,
  autoFillSelections,
  hasPendingChoices,
  bonusTotals,
  readSelections,
  type AbilityIncrease,
  type IncreaseSelections,
} from '../../lib/abilityIncreases';

interface ClassBuilderProps {
  playerId: PlayerId;
  canEdit: boolean;
  rawLssJson: string | null | undefined;
  onWriteToSheet: (lssJson: unknown) => Promise<void>;
}

const CHOICE_PREVIEW_LIMIT = 40;

type BuiltFeature = ClassFeature & {
  source: 'class' | 'subclass';
  className: string;
  subclassName?: string;
};

interface FeatureGroup {
  classKey: string;
  cls: ClassData;
  subclass: SubclassData | null;
  level: number;
  features: BuiltFeature[];
}

/**
 * Ключ выбора опции. У мультикласса особенности разных классов могут
 * называться одинаково, поэтому у неродных классов ключ получает префикс.
 * У основного класса формат прежний — старые сохранения читаются как есть.
 */
function isBuiltFeature(feature: ClassFeature | BuiltFeature): feature is BuiltFeature {
  return 'source' in feature;
}

/** Ключ выбранных опциональных умений класса в `choices`. */
function optionalKeyFor(classKey: string): string {
  return `${classKey}|optional`;
}

/** Сравнение названий умений без регистра и кавычек. */
function sameFeatureName(a: string, b: string): boolean {
  const normalize = (value: string) =>
    value
      .toLowerCase()
      .replace(/[«»"'`]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  const left = normalize(a);
  const right = normalize(b);
  return left === right || left.startsWith(right) || right.startsWith(left);
}

/** Особенности вместе с взятыми опциональными умениями и без заменённых. */
function mergeOptionalFeatures(
  base: BuiltFeature[],
  optionals: ClassFeature[],
  taken: string[]
): BuiltFeature[] {
  const picked = optionals
    .filter((feature) => taken.some((name) => sameFeatureName(name, feature.name)))
    .map((feature) => ({
      ...feature,
      optional: true,
      source: 'class' as const,
      className: '',
    }));
  if (picked.length === 0) return base;
  const replaced = picked.flatMap((feature) => feature.replaces ?? []);
  const kept = base.filter(
    (feature) => !replaced.some((name) => sameFeatureName(feature.name, name))
  );
  return [...kept, ...picked].sort(
    (a, b) => a.level - b.level || a.name.localeCompare(b.name, 'ru')
  );
}

function optionKeyFor(classKey: string, primaryKey: string | null, feature: BuiltFeature): string {
  if (!feature.choice) return '';
  const base = choiceKey(feature.name, feature.choice.pool);
  return classKey && primaryKey && classKey !== primaryKey ? `${classKey}::${base}` : base;
}

function summaryChips(
  groups: FeatureGroup[],
  race: CompendiumEntry | null,
  background: CompendiumEntry | null,
  level: number
): string[] {
  const chips: string[] = [];
  for (const group of groups) {
    chips.push(groups.length > 1 ? `${group.cls.name} ${clampLevel(group.level)}` : group.cls.name);
  }
  chips.push(`${level} ур.`);
  for (const group of groups) {
    if (group.subclass) chips.push(group.subclass.name);
  }
  if (race) chips.push(race.name);
  if (background) chips.push(background.name);
  return chips;
}

/**
 * Особенности → текст блока «Классовые и расовые черты».
 *
 * Каждая особенность уходит в свой спойлер: в листе это свёрнутая раскрывашка
 * с названием, а не простыня жирного текста. Классов может быть несколько —
 * каждый со своим заголовком, подклассом (покровителем у колдуна) и
 * хомбрюшными особенностями из компендиума.
 */
function featuresToSheetText(
  groups: FeatureGroup[],
  choices: Record<string, string[]>,
  compendium: ClassCompendium | null,
  primaryKey: string | null
): string {
  const blocks: string[] = [];
  for (const group of groups) {
    const classTitle = `${group.cls.name}${group.cls.nameEn ? ` (${group.cls.nameEn})` : ''}, ${clampLevel(group.level)} ур.`;
    blocks.push(`# ${classTitle}`);
    if (group.subclass) {
      const subTitle = `${group.subclass.name}${group.subclass.nameEn ? ` (${group.subclass.nameEn})` : ''}`;
      blocks.push(`## Подкласс: ${subTitle}`);
    }
    for (const feature of group.features) {
      const titleParts = [feature.name, `${feature.level} ур.`];
      if (feature.source === 'subclass') titleParts.push('подкласс');
      if (feature.optional) titleParts.push('опционально');
      const body: string[] = [];
      if (feature.text) body.push(feature.text.trim());
      if (feature.choice) {
        const picked = choices[optionKeyFor(group.classKey, primaryKey, feature)] ?? [];
        const names = picked
          .map(
            (key) =>
              poolOptions(compendium, feature.choice?.pool).find((o) => o.key === key)?.name
          )
          .filter((value): value is string => Boolean(value));
        if (names.length > 0) {
          body.push(`Взято: ${names.join(', ')}`);
        }
      }
      blocks.push(`::: ${titleParts.join(' · ')}`);
      blocks.push(body.join('\n\n'));
      blocks.push(':::');
      blocks.push('');
    }
  }
  return blocks.join('\n').trim();
}

export const ClassBuilder: React.FC<ClassBuilderProps> = ({
  playerId,
  canEdit,
  rawLssJson,
  onWriteToSheet,
}) => {
  const pushToast = useCampaignStore((s) => s.pushToast);

  const [compendium, setCompendium] = useState<ClassCompendium | null>(null);
  const [feats, setFeats] = useState<FeatEntry[]>([]);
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
        fetchCharacterBuildCached(playerId),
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

  // Черты нужны для их «+1» к характеристике: список тот же, что в листе.
  useEffect(() => {
    let cancelled = false;
    loadStaticFeats()
      .then((rows) => {
        if (!cancelled) setFeats(rows);
      })
      .catch(() => {
        if (!cancelled) setFeats([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const race = useMemo(
    () => races.find((entry) => entry.key === draft.raceKey) ?? null,
    [races, draft.raceKey]
  );
  const background = useMemo(
    () => backgrounds.find((entry) => entry.key === draft.backgroundKey) ?? null,
    [backgrounds, draft.backgroundKey]
  );

  /** Классы черновика с раскрытыми данными компендиума. */
  const classRows = useMemo(
    () =>
      draft.classes.map((row) => {
        const cls = findClass(compendium, row.classKey);
        const subclass = findSubclass(cls, row.subclassKey);
        return { row, cls, subclass };
      }),
    [compendium, draft.classes]
  );

  const primaryKey = draft.classes[0]?.classKey ?? null;
  const primaryClass = classRows[0]?.cls ?? null;
  const level = totalLevel(draft.classes);

  const featureGroups = useMemo<FeatureGroup[]>(
    () =>
      classRows
        .filter((item): item is { row: BuildClass; cls: ClassData; subclass: SubclassData | null } =>
          Boolean(item.cls)
        )
        .map((item) => {
          const rowLevel = clampLevel(item.row.level);
          const base = buildFeatures(item.cls, item.subclass, rowLevel);
          const taken = draft.choices[optionalKeyFor(item.row.classKey)] ?? [];
          return {
            classKey: item.row.classKey,
            cls: item.cls,
            subclass: item.subclass,
            level: rowLevel,
            features: mergeOptionalFeatures(base, item.cls.optionals ?? [], taken),
          };
        }),
    [classRows, draft.choices]
  );

  const features = useMemo(() => featureGroups.flatMap((group) => group.features), [featureGroups]);
  const choiceFeatures = useMemo(() => {
    const list: Array<{ group: FeatureGroup; feature: BuiltFeature }> = [];
    for (const group of featureGroups) {
      for (const feature of group.features) {
        if (feature.choice) list.push({ group, feature });
      }
    }
    return list;
  }, [featureGroups]);

  const missingChoices = useMemo(() => {
    const missing: string[] = [];
    for (const { group, feature } of choiceFeatures) {
      if (!feature.choice) continue;
      const picked = draft.choices[optionKeyFor(group.classKey, primaryKey, feature)] ?? [];
      if (picked.length < feature.choice.count) {
        const label = featureGroups.length > 1 ? `${group.cls.name}: ${feature.choice.label}` : feature.choice.label;
        missing.push(`${label} (${feature.level} ур.)`);
      }
    }
    return missing;
  }, [choiceFeatures, draft.choices, featureGroups.length, primaryKey]);

  const dirty = useMemo(
    () => JSON.stringify(toBuildInput(build)) !== JSON.stringify(toBuildInput(draft)),
    [build, draft]
  );

  // ---------------------------------------------------- характеристики: база + прибавки

  const sheetParsed = useMemo(() => parseFullLssSheet(rawLssJson ?? null), [rawLssJson]);
  const sheetRaw = useMemo(() => {
    if (!rawLssJson) return null;
    try {
      return unwrapLssJsonMutable(rawLssJson).sheet;
    } catch {
      return null;
    }
  }, [rawLssJson]);

  /** Все прибавки: раса, предыстория, выбранные в листе черты, повышения класса. */
  const increases = useMemo<AbilityIncrease[]>(() => {
    const list: AbilityIncrease[] = [];
    list.push(...raceIncreases(race ? { key: race.key, name: race.name, traits: race.traits } : null));
    list.push(
      ...backgroundIncreases(
        background ? { key: background.key, name: background.name, traits: background.traits } : null
      )
    );
    const takenFeats = featsFromRawLss(rawLssJson ?? null);
    if (takenFeats.size > 0) {
      const byName = new Map(feats.map((feat) => [feat.name.toLowerCase(), feat]));
      for (const name of takenFeats) {
        const feat = byName.get(name);
        if (feat) list.push(...featIncreases(feat));
      }
    }
    for (const item of classRows) {
      if (!item.cls) continue;
      list.push(...classIncreases(item.cls, clampLevel(item.row.level)));
    }
    return list;
  }, [background, classRows, feats, race, rawLssJson]);

  const [increasesOpen, setIncreasesOpen] = useState(false);
  const increaseSelections = useMemo(() => readSelections(sheetRaw), [sheetRaw]);
  const increasesPending = useMemo(
    () => hasPendingChoices(increases, increaseSelections),
    [increases, increaseSelections]
  );
  // Если есть что выбирать — панель раскрыта, иначе свёрнута, чтобы не занимать экран.
  useEffect(() => {
    if (increasesPending) setIncreasesOpen(true);
  }, [increasesPending]);
  const increaseTotals = useMemo(
    () => bonusTotals(increases, increaseSelections),
    [increases, increaseSelections]
  );
  const increasesTotalLabel = useMemo(() => {
    const parts = (['str', 'dex', 'con', 'int', 'wis', 'cha'] as AbilityCode[])
      .filter((code) => (increaseTotals[code] ?? 0) !== 0)
      .map((code) => `${ABILITY_META[code].shortRu} ${increaseTotals[code] > 0 ? '+' : ''}${increaseTotals[code]}`);
    return parts.length > 0 ? parts.join(', ') : 'нет прибавок';
  }, [increaseTotals]);
  const naturalScores = useMemo(() => {
    const out = {} as Record<AbilityCode, number>;
    for (const code of ['str', 'dex', 'con', 'int', 'wis', 'cha'] as AbilityCode[]) {
      out[code] = sheetParsed?.abilities?.[code]?.baseScore ?? 10;
    }
    return out;
  }, [sheetParsed]);

  /**
   * Записывает прибавки в лист: `abilityIncreases` (что выбрано) и `bonuses`
   * (сколько и куда). Фиксированные прибавки подставляем сами, иначе бонус
   * расы не применился бы, пока игрок не откроет панель.
   */
  const writeIncreases = useCallback(
    async (next: IncreaseSelections) => {
      if (!canEdit) return;
      if (!rawLssJson) {
        pushToast({
          title: 'Сначала импортируйте лист',
          message: 'Прибавки записываются в лист персонажа.',
          variant: 'info',
        });
        return;
      }
      try {
        const json = mutateLssRawJson(rawLssJson, (sheet) => {
          applyIncreasesToSheet(sheet, increases, next);
        });
        await onWriteToSheet(json);
      } catch (err) {
        pushToast({
          title: 'Не удалось записать прибавки',
          message: err instanceof Error ? err.message : 'Попробуйте ещё раз',
          variant: 'error',
        });
      }
    },
    [canEdit, increases, onWriteToSheet, pushToast, rawLssJson]
  );

  // ------------------------------------------- владения: класс, раса, предыстория

  const originModel = useMemo(
    () =>
      buildOriginModel(
        primaryClass
          ? {
              key: primaryClass.key,
              name: primaryClass.name,
              armor: primaryClass.armor,
              weapons: primaryClass.weapons,
              skills: primaryClass.skills,
            }
          : null,
        background
          ? {
              key: background.key,
              name: background.name,
              traits: background.traits,
              details: background.details,
            }
          : null,
        race
          ? { key: race.key, name: race.name, traits: race.traits, details: race.details }
          : null
      ),
    [background, primaryClass, race]
  );

  const originSelections = useMemo(() => readChoices(sheetRaw), [sheetRaw]);
  const featNames = useMemo(() => feats.map((feat) => feat.name), [feats]);

  /**
   * Записывает выборы в лист: навыки — во флаги `skills.*.isProf` (точка под
   * характеристикой), доспехи и оружие — в `prof.*`, инструменты и языки — в
   * блок владений, размер — в `info.size`, выборочная особенность — в черты.
   * Разовая расовая черта добавляется настоящей записью в блок «Черты».
   */
  const writeOriginChoices = useCallback(
    async (next: ChoiceSelections) => {
      if (!canEdit) return;
      if (!rawLssJson) {
        pushToast({
          title: 'Сначала импортируйте лист',
          message: 'Владения записываются в лист персонажа.',
          variant: 'info',
        });
        return;
      }
      try {
        let json = mutateLssRawJson(rawLssJson, (sheet) => {
          applyOriginChoices(sheet, originModel, next);
        });
        const featName = next['race:feat']?.[0];
        if (featName) {
          const feat = feats.find(
            (entry) => entry.name.toLowerCase() === featName.toLowerCase()
          );
          const serialized = JSON.stringify(json);
          if (feat && !featsFromRawLss(serialized).has(feat.name.toLowerCase())) {
            json = appendFeatToRawLss(serialized, feat);
          }
        }
        await onWriteToSheet(json);
      } catch (err) {
        pushToast({
          title: 'Не удалось записать владения',
          message: err instanceof Error ? err.message : 'Попробуйте ещё раз',
          variant: 'error',
        });
      }
    },
    [canEdit, feats, onWriteToSheet, originModel, pushToast, rawLssJson]
  );

  // Первое открытие листа: подставляем то, что даётся без выбора (навыки и
  // инструменты предыстории, языки расы, доспехи класса).
  useEffect(() => {
    if (!canEdit || !rawLssJson || !sheetRaw) return;
    if ('originChoices' in sheetRaw) return;
    const hasChoices =
      originModel.race.length > 0 ||
      originModel.background.length > 0 ||
      Boolean(originModel.classSkills);
    if (!hasChoices) return;
    void writeOriginChoices(defaultSelections(originModel));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, originModel, rawLssJson, sheetRaw]);

  const patchChoice = (id: string, values: string[]) => {
    const next: ChoiceSelections = { ...originSelections };
    if (values.length === 0) delete next[id];
    else next[id] = values;
    void writeOriginChoices(next);
  };

  const fixedSizeLabel = raceFixedSize(race);

  // Фиксированные прибавки (например «Телосложение +2» у дварфа) — сразу в лист.
  useEffect(() => {
    if (!canEdit || !rawLssJson || increases.length === 0) return;
    const filled = autoFillSelections(increases, increaseSelections, naturalScores);
    if (JSON.stringify(filled) === JSON.stringify(increaseSelections)) return;
    void writeIncreases(filled);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [increaseSelections, increases, canEdit, rawLssJson]);

  const setField = <K extends keyof CharacterBuild>(key: K, value: CharacterBuild[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  /** Правка одного класса в списке: класс, уровень, подкласс. */
  const updateClassRow = (index: number, patch: Partial<BuildClass>) => {
    setDraft((prev) => {
      const classes = prev.classes.map((row, rowIndex) =>
        rowIndex === index ? { ...row, ...patch } : row
      );
      return withClasses(prev, classes);
    });
  };

  const handleClassChange = (index: number, classKey: string) => {
    if (!classKey) {
      setDraft((prev) => withClasses(prev, prev.classes.filter((_, rowIndex) => rowIndex !== index)));
      return;
    }
    updateClassRow(index, { classKey, subclassKey: null });
  };

  const handleLevelChange = (index: number, raw: number) => {
    const limit = remainingLevels(draft.classes, index);
    const next = Math.max(1, Math.min(limit, Math.max(1, Math.trunc(Number.isFinite(raw) ? raw : 1))));
    updateClassRow(index, { level: clampLevel(next) });
  };

  const handleSubclassChange = (index: number, subclassKey: string | null) => {
    updateClassRow(index, { subclassKey });
  };

  const addClass = () => {
    setDraft((prev) => {
      if (prev.classes.length >= MAX_CLASSES) return prev;
      const used = new Set(prev.classes.map((row) => row.classKey));
      const nextClass = (compendium?.classes ?? []).find((item) => !used.has(item.key));
      if (!nextClass) return prev;
      return withClasses(prev, [...prev.classes, { classKey: nextClass.key, subclassKey: null, level: 1 }]);
    });
  };

  const removeClass = (index: number) => {
    setDraft((prev) => withClasses(prev, prev.classes.filter((_, rowIndex) => rowIndex !== index)));
  };

  /** Взять/убрать опциональное умение класса. */
  const toggleOptional = (classKey: string, featureName: string, _total: number) => {
    const key = optionalKeyFor(classKey);
    setDraft((prev) => {
      const current = prev.choices[key] ?? [];
      const next = current.some((name) => sameFeatureName(name, featureName))
        ? current.filter((name) => !sameFeatureName(name, featureName))
        : [...current, featureName];
      const choices = { ...prev.choices };
      if (next.length === 0) delete choices[key];
      else choices[key] = next;
      return { ...prev, choices };
    });
  };

  const toggleOption = (group: FeatureGroup, feature: BuiltFeature, optionKey: string) => {
    if (!feature.choice) return;
    const key = optionKeyFor(group.classKey, primaryKey, feature);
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

  /** Строка классов для листа: «Воин 5 / Плут 2» или «Воин». */
  const classLineForSheet = (sourceBuild: CharacterBuild) =>
    sourceBuild.classes
      .map((row) => {
        const found = findClass(compendium, row.classKey);
        const clsName = found ? found.nameEn || found.name : row.classKey;
        return `${clsName} ${clampLevel(row.level)}`;
      })
      .join(' / ');

  /**
   * Подклассы всех классов, а не только основного: у мультикласса их столько
   * же, сколько классов, и шапка должна показывать каждый.
   */
  const subclassLineForSheet = (sourceBuild: CharacterBuild) =>
    sourceBuild.classes
      .map((row) => {
        const sub = findSubclass(findClass(compendium, row.classKey), row.subclassKey);
        // У homebrew-архетипов английского названия нет — пишем русское.
        return sub ? sub.nameEn || sub.name : null;
      })
      .filter((name): name is string => Boolean(name))
      .join(' / ');

  const writeInfoToSheet = async (sourceBuild: CharacterBuild) => {
    if (!rawLssJson || sourceBuild.classes.length === 0) return;
    const nextJson = mutateLssRawJson(rawLssJson, (sheet) => {
      const info = ensureObj(sheet, 'info');
      setLssField(info, 'charClass', classLineForSheet(sourceBuild));
      setLssField(info, 'charSubclass', subclassLineForSheet(sourceBuild));
      setLssField(info, 'level', totalLevel(sourceBuild.classes));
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
        message:
          saved.classes.length > 0
            ? `${classLineForSheet(saved)}, ${totalLevel(saved.classes)} уровень`
            : 'Персонаж обновлён',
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
    if (featureGroups.length === 0 || !rawLssJson) {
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
      const text = featuresToSheetText(featureGroups, draft.choices, compendium, primaryKey);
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

  const savedGroups = useMemo<FeatureGroup[]>(
    () =>
      build.classes
        .map((row) => {
          const clsData = findClass(compendium, row.classKey);
          if (!clsData) return null;
          const sub = findSubclass(clsData, row.subclassKey);
          const rowLevel = clampLevel(row.level);
          const base = buildFeatures(clsData, sub, rowLevel);
          const taken = build.choices[optionalKeyFor(row.classKey)] ?? [];
          return {
            classKey: row.classKey,
            cls: clsData,
            subclass: sub,
            level: rowLevel,
            features: mergeOptionalFeatures(base, clsData.optionals ?? [], taken),
          } satisfies FeatureGroup;
        })
        .filter((group): group is FeatureGroup => Boolean(group)),
    [build.classes, build.choices, compendium]
  );
  const chips = summaryChips(
    savedGroups,
    races.find((entry) => entry.key === build.raceKey) ?? null,
    backgrounds.find((entry) => entry.key === build.backgroundKey) ?? null,
    totalLevel(build.classes)
  );

  const proficiencyGroups = classRows
    .filter((item): item is { row: BuildClass; cls: ClassData; subclass: SubclassData | null } =>
      Boolean(item.cls) &&
      Boolean(
        item.cls?.armor ||
          item.cls?.weapons ||
          item.cls?.tools ||
          (item.cls?.skills && item.cls.skills.count > 0)
      )
    )
    .map((item) => ({ classKey: item.row.classKey, cls: item.cls }));
  const resourceRows = classRows.flatMap((item) =>
    item.cls ? item.cls.resources.map((resource) => ({ classKey: item.row.classKey, resource })) : []
  );
  const hitDiceLine =
    classRows.length === 0
      ? '—'
      : classRows
          .filter((item) => item.cls)
          .map((item) => `${clampLevel(item.row.level)}к${item.cls?.hitDie ?? 8}`)
          .join(' / ');

  if (loading) {
    return (
      <section className="hud-panel p-4 flex items-center gap-2 text-sm text-secondary">
        <Loader2 className="w-4 h-4 animate-spin" strokeWidth={1.5} />
        Загружаем конструктор класса…
      </section>
    );
  }

  return (
    <section id="class-origin" className="hud-panel scroll-mt-24">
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

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs uppercase tracking-wide text-muted">
                {draft.classes.length > 1 ? 'Классы (мультикласс)' : 'Класс'}
              </h3>
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-mono text-[11px] text-secondary">
                  уровень персонажа {level} · мастерство +{proficiencyBonus(level)}
                </span>
                {canEdit && draft.classes.length < MAX_CLASSES && level < MAX_LEVEL ? (
                  <button
                    type="button"
                    onClick={addClass}
                    className="h-7 px-2 flex items-center gap-1 border border-border text-xs text-secondary hover:text-text transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" strokeWidth={1.5} />
                    Добавить класс
                  </button>
                ) : null}
              </div>
            </div>

            {classRows.length === 0 ? (
              <p className="text-xs text-muted">
                Класс не выбран — начните с основного класса, мультикласс добавите кнопкой.
              </p>
            ) : null}

            <div className="space-y-3">
              {classRows.map(({ row, cls: rowClass, subclass: rowSubclass }, index) => {
                const rowLevel = clampLevel(row.level);
                const maxLevelForRow = remainingLevels(draft.classes, index);
                const subclassReady = Boolean(rowClass) && rowLevel >= (rowClass?.subclassLevel ?? 1);
                const availableClasses = (compendium?.classes ?? []).filter(
                  (item) =>
                    item.key === row.classKey ||
                    !draft.classes.some((other) => other.classKey === item.key)
                );
                return (
                  <div
                    key={`${row.classKey}-${index}`}
                    className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 items-end"
                  >
                    <label className="space-y-1 block">
                      <span className="text-xs text-secondary">
                        {index === 0 ? 'Основной класс' : `Мультикласс ${index}`}
                      </span>
                      <select
                        className="anime-input w-full"
                        value={row.classKey}
                        disabled={!canEdit}
                        onChange={(event) => handleClassChange(index, event.target.value)}
                      >
                        <optgroup label="Официальные классы">
                          {availableClasses
                            .filter((item) => !item.homebrew)
                            .map((item) => (
                              <option key={item.key} value={item.key}>
                                {item.name} ({item.nameEn})
                              </option>
                            ))}
                        </optgroup>
                        {availableClasses.some((item) => item.homebrew) ? (
                          <optgroup label="Homebrew (dnd.su)">
                            {availableClasses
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
                      <span className="text-xs text-secondary">
                        Уровень класса (1–{maxLevelForRow})
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={maxLevelForRow}
                        className="anime-input w-full font-mono tabular-nums"
                        value={row.level}
                        disabled={!canEdit}
                        onChange={(event) => handleLevelChange(index, Number(event.target.value))}
                      />
                    </label>

                    <label className="space-y-1 block">
                      <span className="text-xs text-secondary">
                        {rowClass?.subclassTitle ?? 'Подкласс'}
                      </span>
                      <select
                        className="anime-input w-full"
                        value={row.subclassKey ?? ''}
                        disabled={!canEdit || !rowClass || !subclassReady}
                        onChange={(event) => handleSubclassChange(index, event.target.value || null)}
                      >
                        <option value="">
                          {!rowClass
                            ? '— сначала класс —'
                            : !subclassReady
                              ? `с ${rowClass.subclassLevel} уровня`
                              : '— не выбран —'}
                        </option>
                        {(rowClass?.subclasses ?? []).map((item) => (
                          <option key={item.key} value={item.key}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="flex items-center gap-2 pb-1">
                      <span className="hud-keycap text-[11px]">кость d{rowClass?.hitDie ?? '—'}</span>
                      <span className="text-[11px] text-muted truncate">
                        {rowSubclass ? rowSubclass.name : rowClass?.saves.join(', ') ?? ''}
                      </span>
                      {canEdit && draft.classes.length > 1 ? (
                        <button
                          type="button"
                          onClick={() => removeClass(index)}
                          className="ml-auto h-7 w-7 shrink-0 flex items-center justify-center border border-border text-secondary hover:text-negative transition-colors"
                          title="Убрать класс"
                        >
                          <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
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

          {primaryClass ? (
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              <div className="hud-keycap w-full justify-between">
                <span className="text-secondary">Кости хитов</span>
                <span className="truncate">{hitDiceLine}</span>
              </div>
              <div className="hud-keycap w-full justify-between">
                <span className="text-secondary">Спасброски</span>
                <span className="truncate">
                  {primaryClass.saves.length > 0 ? primaryClass.saves.join(', ') : '—'}
                </span>
              </div>
              <div className="hud-keycap w-full justify-between">
                <span className="text-secondary">Навыки</span>
                <span>{primaryClass.skills.count} из списка</span>
              </div>
              <div className="hud-keycap w-full justify-between">
                <span className="text-secondary">Бонус мастерства</span>
                <span>+{proficiencyBonus(level)}</span>
              </div>
            </div>
          ) : null}

          {proficiencyGroups.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-xs uppercase tracking-wide text-muted">Владения классов</h3>
              {proficiencyGroups.map(({ classKey, cls: item }, index) => (
                <ul key={classKey} className="space-y-1 text-sm">
                  {featureGroups.length > 1 ? (
                    <li className="text-[11px] uppercase tracking-wide text-primary/80">{item.name}</li>
                  ) : null}
                  {([
                    ['Доспехи', item.armor],
                    ['Оружие', item.weapons],
                    ['Инструменты', item.tools],
                  ] as const)
                    .filter(([, value]) => Boolean(value))
                    .map(([label, value]) => (
                      <li key={`${classKey}-${label}`} className="flex gap-2">
                        <span className="text-secondary shrink-0">{label}:</span>
                        <span>{value}</span>
                      </li>
                    ))}
                  {/*
                    Навыки класса выбираются здесь же — под доспехами и оружием
                    первого класса. Выбор сразу ставит точку владения в листе,
                    под нужной характеристикой.
                  */}
                  {index === 0 && originModel.classSkills ? (
                    <li className="pt-1">
                      <ChoiceChips
                        spec={originModel.classSkills}
                        value={originSelections[originModel.classSkills.id] ?? []}
                        canEdit={canEdit}
                        onChange={(values) => patchChoice(originModel.classSkills!.id, values)}
                      />
                    </li>
                  ) : null}
                </ul>
              ))}
            </div>
          ) : null}

          {resourceRows.length > 0 ? (
            <div className="space-y-1">
              <h3 className="text-xs uppercase tracking-wide text-muted">Ресурсы классов</h3>
              <ul className="space-y-1">
                {resourceRows.map(({ classKey, resource }) => (
                  <li key={`${classKey}-${resource.name}`} className="text-sm">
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
              {choiceFeatures.map(({ group, feature }) => {
                if (!feature.choice) return null;
                const key = optionKeyFor(group.classKey, primaryKey, feature);
                const picked = draft.choices[key] ?? [];
                const options = poolOptions(compendium, feature.choice.pool);
                const complete = picked.length >= feature.choice.count;
                return (
                  <div key={`${key}-${feature.level}`} className="space-y-1.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm text-text">{feature.choice.label}</span>
                      {featureGroups.length > 1 ? (
                        <span className="text-[10px] uppercase tracking-wide text-primary/80">
                          {group.cls.name}
                        </span>
                      ) : null}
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
                            onClick={() => toggleOption(group, feature, option.key)}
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

          {featureGroups.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-xs uppercase tracking-wide text-muted">
                Особенности по уровню ({features.length})
              </h3>
              {featureGroups.map((group) => {
                const taken = draft.choices[optionalKeyFor(group.classKey)] ?? [];
                const optionals = (group.cls.optionals ?? []).filter(
                  (feature) => feature.level <= clampLevel(group.level)
                );
                const replacedNames = optionals
                  .filter((feature) => taken.some((name) => sameFeatureName(name, feature.name)))
                  .flatMap((feature) => feature.replaces ?? []);
                return (
                  <div key={group.classKey} className="space-y-2">
                    {featureGroups.length > 1 ? (
                      <h4 className="text-[11px] uppercase tracking-wide text-primary/80">
                        {group.cls.name}, {clampLevel(group.level)} ур.
                      </h4>
                    ) : null}
                    <AbilityList
                      items={group.features.map((feature) => ({
                        id: `${group.classKey}-${feature.source}-${feature.level}-${feature.name}`,
                        title: feature.name,
                        text: feature.text,
                        subtitle: `${feature.level} ур.`,
                        badge:
                          feature.optional
                            ? 'опция'
                            : feature.source === 'subclass'
                              ? feature.subclassName
                              : undefined,
                      }))}
                    />

                    {optionals.length > 0 ? (
                      <div className="space-y-1.5 pt-1">
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <h4 className="text-[11px] uppercase tracking-wide text-muted">
                            Опциональные умения ({optionals.length})
                          </h4>
                          <span className="text-[10px] text-muted">
                            разрешены Мастером · берите по желанию
                          </span>
                          {replacedNames.length > 0 ? (
                            <span className="text-[10px] text-warning">
                              заменяют: {replacedNames.join(', ')}
                            </span>
                          ) : null}
                        </div>
                        <AbilityList
                          items={optionals.map((feature) => {
                            const active = taken.some((name) => sameFeatureName(name, feature.name));
                            const replaces = (feature.replaces ?? []).join(', ');
                            return {
                              id: `${group.classKey}-opt-${feature.name}`,
                              title: feature.name,
                              text: feature.text,
                              subtitle: `${feature.level} ур.`,
                              badge: replaces ? `заменяет ${replaces}` : undefined,
                              action: (
                                <button
                                  type="button"
                                  disabled={!canEdit}
                                  onClick={() =>
                                    toggleOptional(group.classKey, feature.name, optionals.length)
                                  }
                                  className={`h-7 px-2 text-xs border transition-colors ${
                                    active
                                      ? 'border-primary/60 bg-primary/15 text-text'
                                      : 'border-border text-secondary hover:text-text'
                                  } ${canEdit ? '' : 'opacity-70 cursor-not-allowed'}`}
                                >
                                  {active ? 'Взято' : 'Взять'}
                                </button>
                              ),
                            };
                          })}
                        />
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          {race || background ? (
            <div className="grid gap-3 md:grid-cols-2">
              {race ? (
                <div className="rim-card p-3 space-y-2">
                  <h4 className="text-sm text-text font-medium">Раса: {race.name}</h4>
                  {race.description ? (
                    <p className="text-xs text-secondary leading-relaxed whitespace-pre-line">
                      {race.description}
                    </p>
                  ) : null}
                  <AbilityList
                    items={race.traits.map((trait, index) => {
                      const isIncrease = /увеличение характеристик/i.test(trait.name);
                      return {
                        id: `race-${race.key}-${index}`,
                        title: trait.name,
                        text: trait.text,
                        action: isIncrease ? (
                          <button
                            type="button"
                            onClick={() => {
                              setIncreasesOpen(true);
                              requestAnimationFrame(() =>
                                document
                                  .getElementById('ability-increases')
                                  ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                              );
                            }}
                            className="h-7 px-2 text-xs border border-primary/50 bg-primary/10 text-text hover:bg-primary/20 transition-colors"
                            title="Выбрать, куда идут прибавки"
                          >
                            Выбрать
                          </button>
                        ) : undefined,
                      };
                    })}
                  />

                  {originModel.race.length > 0 || fixedSizeLabel ? (
                    <div className="space-y-2 border-t border-border/60 pt-2">
                      <div className="text-[10px] uppercase tracking-wide text-primary/80">
                        Выборы расы
                      </div>
                      {fixedSizeLabel && !originModel.race.some((spec) => spec.kind === 'size') ? (
                        <div className="flex items-center gap-1.5 text-[11px] text-muted">
                          Размер:
                          <span className="text-text">{fixedSizeLabel}</span>
                        </div>
                      ) : null}
                      {originModel.race.map((spec) => (
                        <ChoiceChips
                          key={spec.id}
                          spec={spec}
                          value={originSelections[spec.id] ?? []}
                          canEdit={canEdit}
                          featNames={spec.kind === 'feat' ? featNames : undefined}
                          onChange={(values) => patchChoice(spec.id, values)}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {background ? (
                <div className="rim-card p-3 space-y-2">
                  <h4 className="text-sm text-text font-medium">
                    Предыстория: {background.name}
                  </h4>
                  {background.description ? (
                    <p className="text-xs text-secondary leading-relaxed whitespace-pre-line">
                      {background.description}
                    </p>
                  ) : null}
                  <AbilityList
                    items={background.traits.map((trait, index) => ({
                      id: `bg-${background.key}-${index}`,
                      title: trait.name,
                      text: trait.text,
                    }))}
                  />

                  {originModel.background.length > 0 ||
                  originModel.backgroundFixedTools.length > 0 ? (
                    <div className="space-y-2 border-t border-border/60 pt-2">
                      <div className="text-[10px] uppercase tracking-wide text-primary/80">
                        Выборы предыстории
                      </div>
                      {originModel.backgroundFixedTools.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted">
                          Инструменты:
                          {originModel.backgroundFixedTools.map((tool) => (
                            <span
                              key={tool}
                              className="h-6 px-2 inline-flex items-center border border-border/70 text-text"
                            >
                              {tool}
                            </span>
                          ))}
                        </div>
                      ) : null}
                      {originModel.background.map((spec) => (
                        <ChoiceChips
                          key={spec.id}
                          spec={spec}
                          value={originSelections[spec.id] ?? []}
                          canEdit={canEdit}
                          onChange={(values) => patchChoice(spec.id, values)}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <div id="ability-increases" className="rim-card p-3 space-y-2">
            <button
              type="button"
              onClick={() => setIncreasesOpen((open) => !open)}
              aria-expanded={increasesOpen}
              className="flex w-full items-center justify-between gap-2 text-left group"
            >
              <span className="flex items-center gap-2 text-xs uppercase tracking-wide text-muted group-hover:text-text transition-colors">
                <Sparkles className="w-3.5 h-3.5 text-amber-300" strokeWidth={1.5} />
                Увеличение характеристик
              </span>
              <span className="flex items-center gap-2 text-[11px] text-muted">
                {increasesTotalLabel}
                {increasesPending ? <span className="text-warning">есть выбор</span> : null}
                <ChevronDown
                  className={`w-4 h-4 transition-transform ${increasesOpen ? 'rotate-180' : ''}`}
                  strokeWidth={1.5}
                />
              </span>
            </button>
            {increasesOpen ? (
              <AbilityIncreasePanel
                increases={increases}
                selections={increaseSelections}
                natural={naturalScores}
                totals={increaseTotals}
                canEdit={canEdit}
                hideHeader
                onChange={(next) => void writeIncreases(next)}
              />
            ) : null}
          </div>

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
                  disabled={saving || featureGroups.length === 0}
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
