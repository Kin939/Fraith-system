/**
 * Черты (feats) — отдельный справочник, а не запись компендиума: у черты нет
 * статуса «получено» и нет выбора в конструкторе персонажа, зато есть
 * преимущество (prerequisite) и действие «добавить в лист».
 *
 * Данные приезжают тем же краулером dnd.su (`--only=feats`) в
 * `public/data/compendium/feats.json`.
 */
import { fetchStaticJsonWithFallback } from './cdnAssets';
import {
  ensureObj,
  mutateLssRawJson,
  parseFullLssSheet,
  plainTextToLssDoc,
} from './lssSheetParser';

export interface FeatTrait {
  name: string;
  text: string;
}

export interface FeatEntry {
  key: string;
  name: string;
  nameEn?: string;
  source?: string;
  section?: 'official' | 'homebrew';
  prerequisite?: string;
  description?: string;
  traits?: FeatTrait[];
  url?: string;
}

const FEATS_FILE = '/data/compendium/feats.json';

let featsCache: Promise<FeatEntry[]> | null = null;

/** Статический список черт (кэш на сессию). */
export function loadStaticFeats(): Promise<FeatEntry[]> {
  if (featsCache) return featsCache;
  featsCache = fetchStaticJsonWithFallback<FeatEntry[]>(
    FEATS_FILE,
    'Не удалось загрузить черты'
  )
    .then((rows) => (Array.isArray(rows) ? rows : []))
    .catch((err) => {
      featsCache = null;
      throw err;
    });
  return featsCache;
}

export function isHomebrewFeat(feat: FeatEntry): boolean {
  if (feat.section === 'homebrew') return true;
  const source = (feat.source ?? '').toLowerCase();
  return source === 'hb' || source.includes('homebrew') || source.includes('хоумбрю');
}

/** Текст черты для блока «Черты (Feats)» листа: спойлер с преимуществом. */
export function featToSheetText(feat: FeatEntry): string {
  const title = [feat.name, feat.nameEn ? `(${feat.nameEn})` : ''].filter(Boolean).join(' ');
  const head = `${title} — черта${feat.source ? ` · ${feat.source}` : ''}`;
  const parts: string[] = [];
  if (feat.prerequisite) parts.push(`**Преимущество:** ${feat.prerequisite}`);
  if (feat.description) parts.push(feat.description);
  for (const trait of feat.traits ?? []) {
    if (!trait?.text) continue;
    parts.push(`**${trait.name}.** ${trait.text}`);
  }
  return `::: ${head}\n${parts.join('\n\n')}\n:::`;
}

/**
 * Добавляет черту в блок «Черты (Feats)» сырого листа, сохраняя всё
 * остальное содержимое персонажа (характеристики, заклинания, заметки).
 *
 * Возвращает упакованный root LSS — его же принимает `/sync-lss`.
 */
export function appendFeatToRawLss(
  rawJson: string | null | undefined,
  feat: FeatEntry
): Record<string, unknown> {
  return mutateLssRawJson(rawJson, (sheet) => {
    const text = ensureObj(sheet, 'text');
    const block = ensureObj(text, 'feats');
    // Блок текста в LSS — это `{ value: { data: { type: 'doc', content } } }`,
    // ровно такой же формат отдаёт plainTextToLssDoc.
    const currentValue =
      block.value && typeof block.value === 'object'
        ? (block.value as Record<string, unknown>)
        : {};
    const currentDoc =
      currentValue.data && typeof currentValue.data === 'object'
        ? (currentValue.data as Record<string, unknown>)
        : {};
    const currentContent = Array.isArray(currentDoc.content)
      ? [...(currentDoc.content as unknown[])]
      : [];
    const addition = plainTextToLssDoc(featToSheetText(feat));
    const additionDoc =
      addition.data && typeof addition.data === 'object'
        ? (addition.data as Record<string, unknown>)
        : {};
    const additionContent = Array.isArray(additionDoc.content)
      ? (additionDoc.content as unknown[])
      : [];
    block.value = {
      ...currentValue,
      data: { ...currentDoc, type: 'doc', content: [...currentContent, ...additionContent] },
    };
  });
}

const LIST_MARKER = /^:::\s*(.+)$/;

/** Названия черт, уже записанных в лист (по заголовкам спойлеров блока «Черты»). */
export function featsFromRawLss(rawJson: string | null | undefined): Set<string> {
  const names = new Set<string>();
  const sheet = parseFullLssSheet(rawJson);
  const plain = sheet?.textByKey?.feats?.plainText ?? '';
  for (const line of plain.split('\n')) {
    const hit = line.trim().match(LIST_MARKER);
    if (!hit) continue;
    const title = hit[1].split('—')[0].replace(/\(.*?\)/g, '').trim();
    if (title) names.add(title.toLowerCase());
  }
  return names;
}
