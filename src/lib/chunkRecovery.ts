import { BUILD_SHA } from './buildInfo';

/**
 * Спасение «мёртвых» разделов.
 *
 * Разделы портала — ленивые чанки (`assets/CharacterPage-<hash>.js`), и они
 * грузятся по сети в момент открытия вкладки. В РФ Cloudflare душат на уровне
 * ТСПУ (обрыв после ~16 КБ), поэтому чанк с origin может не приехать вовсе —
 * при этом сам портал уже открыт (стартовый бандл прилетел из HTTP-кэша или с
 * CDN-зеркала). Итог: каждая вкладка показывает «Не удалось отобразить раздел».
 *
 * Здесь два правила:
 *
 * 1. Чанки обязаны ехать с той же базы, что и стартовый бандл (иначе одна и та
 *    же библиотека приедет двумя копиями — второй React и сломанные хуки
 *    гарантированы). Поэтому базу не «подменяем на лету», а запоминаем в
 *    `sessionStorage` и перезагружаем страницу: тогда и бандл, и все чанки
 *    приходят с одного зеркала.
 * 2. Полностью «перезагружаемся» не больше двух раз за сборку — чтобы битое
 *    зеркало не превратилось в бесконечный цикл. Дальше честно показываем
 *    ошибку с кнопкой «Обновить страницу».
 */

/** Ключ, под которым бутстрап в `index.html` и мы храним рабочую базу ассетов. */
export const ASSET_BASE_STORAGE_KEY = 'fraith:asset-base';
const RECOVERY_KEY = 'fraith:chunk-recovery';
const MAX_AUTO_RELOADS = 2;

type FraithBootWindow = Window & {
  __FRAITH_ASSET_BASE__?: string;
  __FRAITH_ASSET_BASES__?: string[];
};

type RecoveryState = { sha?: string; base?: string; reloads?: number };

/**
 * Раздел не приехал: чанк загрузился, но нужного экспорта в нём нет (или вместо
 * модуля пришёл `undefined` — так Vite иногда отвечает, когда чанк не доехал).
 * Это провал загрузки, а не баг страницы, поэтому такой раздел надо перезагрузить,
 * а не показывать игроку техническую ошибку.
 */
export class SectionLoadError extends Error {
  constructor(readonly section: string) {
    super(`Раздел не загрузился (${section})`);
    this.name = 'SectionLoadError';
  }
}

/** Любая беда с ленивым разделом, после которой стоит перезагрузиться. */
export function isRecoverableSectionError(error: unknown): boolean {
  if (error instanceof SectionLoadError) return true;
  if (error && typeof error === 'object' && (error as { name?: string }).name === 'SectionLoadError') {
    return true;
  }
  return isChunkLoadError(error);
}

function bootWindow(): FraithBootWindow | null {
  return typeof window === 'undefined' ? null : (window as FraithBootWindow);
}

/** Базы, которые пробовал бутстрап, в порядке приоритета (`./` — сам воркер). */
export function assetBases(): string[] {
  const bases = bootWindow()?.__FRAITH_ASSET_BASES__;
  if (Array.isArray(bases) && bases.length > 0) return bases;
  return ['./'];
}

/** База, с которой реально загрузился стартовый бандл. */
export function currentAssetBase(): string {
  return bootWindow()?.__FRAITH_ASSET_BASE__ || './';
}

/** Следующая база в цепочке (null — цепочка кончилась). */
export function nextAssetBase(): string | null {
  const bases = assetBases();
  const index = bases.indexOf(currentAssetBase());
  if (index < 0 || index + 1 >= bases.length) return null;
  return bases[index + 1];
}

/**
 * Похоже ли на «чанк не приехал». Chrome/Edge/Safari/Firefox говорят разными
 * словами, поэтому проверяем и текст, и имя ошибки.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, message } = error as { name?: string; message?: string };
  if (name === 'ChunkLoadError') return true;
  if (typeof message !== 'string') return false;
  return (
    /Failed to fetch dynamically imported module/i.test(message) ||
    /error loading dynamically imported module/i.test(message) ||
    /Importing a module script failed/i.test(message) ||
    /Failed to load module script/i.test(message) ||
    /Unable to preload (CSS|module)/i.test(message) ||
    /dynamically imported module/i.test(message)
  );
}

function readRecoveryState(): RecoveryState | null {
  try {
    const raw = sessionStorage.getItem(RECOVERY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RecoveryState;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** Сколько автоматических перезагрузок уже было в этой сборке. */
export function chunkRecoveryAttempts(): number {
  const state = readRecoveryState();
  if (!state || state.sha !== BUILD_SHA) return 0;
  return typeof state.reloads === 'number' ? state.reloads : 0;
}

/**
 * Перезагрузить портал так, чтобы ассеты приехали снова — желательно уже с
 * другой базы. Возвращает `true`, если перезагрузка запущена (тогда ошибку
 * показывать не нужно: страница уходит).
 *
 * Базы может и не быть «следующей» (например, портал уже грузится с последнего
 * зеркала). Тогда всё равно перезагружаемся: самый частый случай — вкладка
 * открыта с прошлого деплоя, стартовый бандл взят из HTTP-кэша, а чанки по его
 * хешам на сервере уже заменены. Обычная перезагрузка берёт свежий HTML и
 * свежий бандл, и разделы оживают.
 */
export function recoverFromChunkError(): boolean {
  if (typeof window === 'undefined') return false;

  const attempt = chunkRecoveryAttempts();
  if (attempt >= MAX_AUTO_RELOADS) return false;

  const next = nextAssetBase() ?? currentAssetBase();

  try {
    sessionStorage.setItem(
      RECOVERY_KEY,
      JSON.stringify({ sha: BUILD_SHA, base: next, reloads: attempt + 1 } satisfies RecoveryState)
    );
    if (next !== currentAssetBase()) sessionStorage.setItem(ASSET_BASE_STORAGE_KEY, next);
  } catch {
    return false;
  }

  // Полезно в консоли: видно, что портал не «сломался», а чинится сам.
  console.warn('[fraith] раздел не загрузился, перезагружаю портал с базы', next);
  navigateWithFreshHtml();
  return true;
}

/**
 * Уйти на тот же адрес с новым `?v=`.
 *
 * `location.reload()` отдаёт тот же адрес, и браузер вправе взять документ из
 * своего кэша — тогда после деплоя вкладка так и остаётся на старой сборке, а
 * её чанков на сервере уже нет. Новый `?v=` — это другой запрос: HTML приходит
 * свежий, и бутстрап в нём заново выбирает базу ассетов. Query и hash (deep
 * link на чат) сохраняются.
 */
function navigateWithFreshHtml(): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('v', `${BUILD_SHA || 'build'}-${Date.now()}`);
    window.location.replace(url.toString());
  } catch {
    window.location.reload();
  }
}

/**
 * «Обновить» по кнопке: тот же переход начисто, но ещё и со снятой закреплённой
 * базой — новая сборка имеет право заново выбрать зеркало и свои две попытки
 * авто-восстановления.
 */
export function reloadWithFreshAssets(): void {
  if (typeof window === 'undefined') return;
  try {
    sessionStorage.removeItem(ASSET_BASE_STORAGE_KEY);
    sessionStorage.removeItem(RECOVERY_KEY);
  } catch {
    /* приватный режим — не беда */
  }
  navigateWithFreshHtml();
}

/** Жёсткая перезагрузка по кнопке — когда автопопытки кончились. */
export function reloadPage(): void {
  reloadWithFreshAssets();
}

/**
 * Слушаем сигнал Vite о том, что предзагрузка модуля/стилей провалилась.
 * `preventDefault()` глушит встроенный `console.error` — ошибка не «улетает»
 * в никуда, мы её обрабатываем сами.
 */
export function installChunkRecovery(): () => void {
  if (typeof window === 'undefined') return () => {};

  const onPreloadError = (event: Event) => {
    event.preventDefault();
    recoverFromChunkError();
  };

  window.addEventListener('vite:preloadError', onPreloadError);
  return () => window.removeEventListener('vite:preloadError', onPreloadError);
}
