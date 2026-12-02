import { apiFetch } from './api';
import type { BestiaryImportStatus } from './types';

/** Shape of one record in /data/dndsu-bestiary.json (mirror of dnd.su) */
export interface DndsuCreatureRecord {
  key: string;
  dndsuId: number;
  name: string;
  nameEn: string;
  sourceTitle: string;
  size: string;
  type: string;
  alignment: string;
  ac: number;
  hp: string;
  hpNum: number;
  speed: string;
  senses: string;
  languages: string;
  cr: string;
  crNumeric: number;
  xp: number;
  environment: string;
  statblock: string;
  url: string;
  imageUrl: string;
  imageFullUrl: string;
  gallery?: Array<{ u: string; t: string }>;
}

const CHUNK_SIZE = 120;

/** Size of the shipped dnd.su catalog (public/data/dndsu-bestiary.json) */
export const DNDSU_CATALOG_TOTAL = 2984;

/**
 * Каталог dnd.su — 13 МБ JSON. Разбор такого файла на главном потоке — это
 * сотни миллисекунд заморозки интерфейса и пик памяти под строку и массив.
 *
 * Поэтому разбор идёт в воркере, а наружу записи выдаются страницами по 120
 * штук: главный поток не видит ни строки, ни целого массива, только очередную
 * пачку для импорта. Воркер поднимается из Blob — отдельный файл и настройка
 * сборки не нужны.
 */
const CATALOG_WORKER_SOURCE = `
let records = null;
let loading = null;

self.onmessage = async (event) => {
  const data = event.data || {};
  try {
    if (data.type === 'load') {
      if (!loading) {
        loading = (async () => {
          const res = await fetch(data.url, { credentials: 'omit' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          records = await res.json();
          return records.length;
        })();
      }
      const total = await loading;
      self.postMessage({ type: 'loaded', total });
      return;
    }
    if (data.type === 'chunk') {
      if (!records) throw new Error('каталог ещё не загружен');
      const offset = Math.max(0, Number(data.offset) || 0);
      const size = Math.max(1, Number(data.size) || 120);
      self.postMessage({ type: 'chunk', offset, items: records.slice(offset, offset + size) });
    }
  } catch (error) {
    loading = null;
    self.postMessage({ type: 'error', message: String((error && error.message) || error) });
  }
};
`;

interface CatalogWorker {
  worker: Worker;
  url: string;
}

let catalogWorker: CatalogWorker | null = null;

function openCatalogWorker(): CatalogWorker {
  if (catalogWorker) return catalogWorker;
  const url = URL.createObjectURL(new Blob([CATALOG_WORKER_SOURCE], { type: 'text/javascript' }));
  catalogWorker = { worker: new Worker(url), url };
  return catalogWorker;
}

function closeCatalogWorker(): void {
  if (!catalogWorker) return;
  catalogWorker.worker.terminate();
  URL.revokeObjectURL(catalogWorker.url);
  catalogWorker = null;
}

/** Запрос к воркеру с каталогом: один ответ на одно сообщение. */
function askCatalog<T>(message: Record<string, unknown>): Promise<T> {
  const { worker } = openCatalogWorker();
  return new Promise<T>((resolve, reject) => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; message?: string };
      if (data?.type === 'error') {
        worker.removeEventListener('message', onMessage);
        reject(new Error(data.message || 'Ошибка воркера каталога'));
        return;
      }
      worker.removeEventListener('message', onMessage);
      resolve(event.data as T);
    };
    worker.addEventListener('message', onMessage);
    worker.postMessage(message);
  });
}

/**
 * Полный каталог. Существует для совместимости: интерфейс импорта берёт
 * страницы (`readDndsuCatalogChunk`), чтобы не тащить 13 МБ в главный поток.
 */
export async function loadDndsuBestiary(force = false): Promise<DndsuCreatureRecord[]> {
  if (!force && cachedRecords) return cachedRecords;
  const res = await fetch('/data/dndsu-bestiary.json', { credentials: 'omit' });
  if (!res.ok) throw new Error('Не удалось загрузить каталог бестиария dnd.su');
  const records = (await res.json()) as DndsuCreatureRecord[];
  cachedRecords = records;
  return records;
}

let cachedRecords: DndsuCreatureRecord[] | null = null;

/** Загрузить каталог в воркере и узнать, сколько в нём записей. */
export async function prepareDndsuCatalog(): Promise<number> {
  const answer = await askCatalog<{ total: number }>({ type: 'load', url: '/data/dndsu-bestiary.json' });
  return Number(answer.total) || 0;
}

/** Очередная страница каталога — уже разобранная, но без 13 МБ на главном потоке. */
export async function readDndsuCatalogChunk(offset: number, size = CHUNK_SIZE): Promise<DndsuCreatureRecord[]> {
  const answer = await askCatalog<{ items: DndsuCreatureRecord[] }>({ type: 'chunk', offset, size });
  return Array.isArray(answer.items) ? answer.items : [];
}

/** Воркер живёт только на время импорта: после него память возвращается браузеру. */
export function releaseDndsuCatalog(): void {
  closeCatalogWorker();
}

function toImportItem(record: DndsuCreatureRecord) {
  return {
    importKey: record.key,
    name: record.name,
    nameEn: record.nameEn,
    cr: record.cr,
    crNumeric: record.crNumeric,
    creatureType: record.type,
    size: record.size,
    alignment: record.alignment,
    ac: record.ac,
    hp: record.hp,
    xp: record.xp,
    imageUrl: record.imageUrl,
    imageFullUrl: record.imageFullUrl,
    gallery: (record.gallery ?? []).map((image) => ({ full: image.u, thumb: image.t })),
    speed: record.speed,
    senses: record.senses,
    languages: record.languages,
    sourceTitle: record.sourceTitle,
    sourceUrl: record.url,
    description: record.statblock,
  };
}

export async function fetchBestiaryImportStatus(): Promise<BestiaryImportStatus> {
  const res = await apiFetch<{ status: BestiaryImportStatus }>(
    '/api/dm/bestiary/import-status'
  );
  return res.status;
}

export interface BestiaryImportProgress {
  done: number;
  total: number;
  imported: number;
}

/**
 * Streams the whole dnd.su compendium into D1 in small batches. Every monster
 * lands hidden (`is_revealed = 0`) — the DM reveals them one by one later.
 * The endpoint is idempotent, so an interrupted import can simply be re-run.
 */
export async function importDndsuBestiary(
  onProgress?: (progress: BestiaryImportProgress) => void,
  signal?: AbortSignal
): Promise<{ imported: number; total: number }> {
  // Каталог разбирает воркер, сюда приезжают только пачки по 120 записей.
  const total = await prepareDndsuCatalog();
  let imported = 0;

  try {
    for (let offset = 0; offset < total; offset += CHUNK_SIZE) {
      if (signal?.aborted) break;
      const records = await readDndsuCatalogChunk(offset, CHUNK_SIZE);
      if (records.length === 0) break;
      const chunk = records.map(toImportItem);
      const res = await apiFetch<{ imported: number; status: BestiaryImportStatus }>(
        '/api/dm/bestiary/import',
        {
          method: 'POST',
          timeoutMs: 120000,
          signal,
          body: JSON.stringify({ items: chunk }),
        }
      );
      imported += res.imported;
      onProgress?.({
        done: Math.min(offset + chunk.length, total),
        total,
        imported,
      });
    }
  } finally {
    releaseDndsuCatalog();
  }

  return { imported, total };
}
