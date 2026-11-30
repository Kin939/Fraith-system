/* Подставляется Vite (define) при сборке бандла. */
declare const __FRAITH_BUILD_SHA__: string;

const GITHUB_REPO = 'Kin939/Fraith-system';

/** Коммит текущей сборки: к нему привязаны неизменяемые теги cdn-<sha>. */
const BUILD_REF =
  typeof __FRAITH_BUILD_SHA__ === 'string' && __FRAITH_BUILD_SHA__ ? __FRAITH_BUILD_SHA__ : '';

/** Зеркала `public/` для картинок и манифестов (ветка main, могут отставать). */
const PUBLIC_CDN_MIRRORS = [
  `https://gcore.jsdelivr.net/gh/${GITHUB_REPO}@main/public`,
  `https://fastly.jsdelivr.net/gh/${GITHUB_REPO}@main/public`,
  `https://raw.githubusercontent.com/${GITHUB_REPO}/main/public`,
];

/**
 * Зеркала справочников (`/data/**`).
 *
 * jsDelivr кэширует ссылки на ветку `@main` часами, поэтому справочники
 * отдавались игрокам в старой версии. Пиннимся на неизменяемый тег сборки
 * `cdn-<sha>` (в нём лежит свежая копия `data/`), затем — на конкретный коммит
 * через raw.githubusercontent, и только потом на `@main` и на свой origin.
 */
function dataMirrors(localPath: string): string[] {
  const urls: string[] = [];
  if (BUILD_REF) {
    urls.push(`https://gcore.jsdelivr.net/gh/${GITHUB_REPO}@cdn-${BUILD_REF}${localPath}`);
    urls.push(`https://fastly.jsdelivr.net/gh/${GITHUB_REPO}@cdn-${BUILD_REF}${localPath}`);
    urls.push(`https://raw.githubusercontent.com/${GITHUB_REPO}/${BUILD_REF}/public${localPath}`);
  }
  urls.push(`https://gcore.jsdelivr.net/gh/${GITHUB_REPO}@main/public${localPath}`);
  urls.push(`https://fastly.jsdelivr.net/gh/${GITHUB_REPO}@main/public${localPath}`);
  urls.push(`https://raw.githubusercontent.com/${GITHUB_REPO}/main/public${localPath}`);
  return urls;
}

export function isLocalOrSandboxHost(): boolean {
  // `globalThis.location` keeps this helper usable from both the browser bundle
  // and the Cloudflare Worker (where the DOM lib is not available).
  const loc = (globalThis as { location?: { hostname?: string } }).location;
  if (!loc?.hostname) return true;
  const h = loc.hostname;
  return (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    h.endsWith('.e2b.app') ||
    h.endsWith('.local')
  );
}

/**
 * Offloads static icons/images from Cloudflare workers.dev onto G-Core jsDelivr CDN
 * in production so Russian ISPs' 16 KB Cloudflare TCP cap does not stall connections.
 */
export function resolvePublicAssetUrl(localPath: string): string {
  const clean = localPath.startsWith('/') ? localPath : `/${localPath}`;
  if (isLocalOrSandboxHost()) {
    return clean;
  }
  return `${PUBLIC_CDN_MIRRORS[0]}${clean}`;
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs: number): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-cache' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/** Пустой ответ хуже отсутствия ответа: значит зеркало отдало старую заглушку. */
function isEmptyPayload(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;
  if (value && typeof value === 'object') return Object.keys(value as object).length === 0;
  return value === null || value === undefined;
}

/**
 * Loads static JSON datasets (such as dnd.su spell catalogs) from Russia-accessible
 * non-Cloudflare CDNs first in production, with automatic multi-mirror + same-origin fallback.
 *
 * Порядок: неизменяемый тег сборки → коммит сборки → ветка main → свой origin.
 * Пустой массив/объект считается неудачей — переходим к следующему зеркалу,
 * иначе вкладки показывали «пока ничего не добавлено» при живом справочнике.
 */
export async function fetchStaticJsonWithFallback<T>(
  localPath: string,
  errorMessage: string
): Promise<T> {
  const clean = localPath.startsWith('/') ? localPath : `/${localPath}`;

  if (isLocalOrSandboxHost()) {
    return fetchJsonWithTimeout<T>(clean, 20000);
  }

  // `?v=` отсекает старый ответ из кэша браузера и Cloudflare для нашего origin.
  const sameOrigin = BUILD_REF ? `${clean}?v=${BUILD_REF}` : clean;
  const candidates = [...dataMirrors(clean), sameOrigin];

  let lastErr: unknown = null;
  for (const url of candidates) {
    try {
      const data = await fetchJsonWithTimeout<T>(url, 14000);
      if (isEmptyPayload(data)) {
        lastErr = new Error(`Пустой ответ: ${url}`);
        continue;
      }
      return data;
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(errorMessage);
}
