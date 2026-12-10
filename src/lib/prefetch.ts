/**
 * Предзагрузка разделов портала.
 *
 * Разделы грузятся лениво (`lazyPage`), поэтому первый переход в раздел всегда
 * стоит одного круга «скачать чанк → распарсить → отрисовать». На мобильном
 * это 300–800 мс пустого экрана.
 *
 * Здесь два приёма:
 *   1. После первой отрисовки, когда браузер простаивает, тихо подтягиваем
 *      чанки самых частых разделов. Игрок их не ждёт — они уже в кэше.
 *   2. При наведении на вкладку догружаем её чанк — но только если раздел
 *      лёгкий. Доску (движок tldraw — почти полмегабайта сжатого кода) не
 *      греем даже наведением: курсор, случайно проехавший по вкладке, не
 *      должен стоить человеку полумегабайта мобильного трафика. Доска грузится
 *      только по клику, а её движок остаётся в кеше браузера навсегда.
 */

type Loader = () => Promise<unknown>;

/**
 * Разделы, которые не греем наведением: их чанк весит как все остальные вместе.
 * Доска тянет за собой tldraw (≈476 КБ gzip) — только по явному клику.
 */
const NEVER_WARM_ON_HOVER = new Set(['board']);

const LOADERS: Record<string, Loader> = {
  character: () => import('../pages/CharacterPage'),
  quests: () => import('../pages/QuestsPage'),
  combat: () => import('../pages/CombatPage'),
  chat: () => import('../pages/MessengerPage'),
  board: () => import('../pages/BoardPage'),
  bestiary: () => import('../pages/BestiaryPage'),
  spells: () => import('../pages/SpellsPage'),
  literature: () => import('../pages/LiteraturePage'),
  dm: () => import('../pages/DmPage'),
  game: () => import('../pages/GamePage'),
  talents: () => import('../pages/TalentsPage'),
  connections: () => import('../pages/ConnectionsPage'),
  // Вкладки компендиума делят один чанк — предзагрузка любой из них греет его.
  artifacts: () => import('../pages/CompendiumPage'),
  species: () => import('../pages/CompendiumPage'),
  backgrounds: () => import('../pages/CompendiumPage'),
};

/**
 * Что греем на простое. Список короткий намеренно: каждый лишний чанк — это
 * трафик, отнятый у того, что человек открывает прямо сейчас. «Персонаж» тут
 * не нужен — он вкладка по умолчанию и грузится сразу. Доска (tldraw) сюда
 * не входит никогда: она весит как все остальные разделы вместе.
 */
const IDLE_ORDER = ['chat', 'combat'];

/** Экономия трафика или совсем слабая сеть — никакой фоновой загрузки. */
function shouldSkipPrefetch(): boolean {
  if (typeof navigator === 'undefined') return false;
  const connection = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    }
  ).connection;
  if (!connection) return false;
  if (connection.saveData) return true;
  return connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g';
}

const started = new Set<string>();

/** Начать загрузку раздела заранее. Повторные вызовы бесплатны. */
export function prefetchSection(id: string): void {
  if (NEVER_WARM_ON_HOVER.has(id)) return;
  const loader = LOADERS[id];
  if (!loader || started.has(id)) return;
  started.add(id);
  // Ошибку здесь не показываем: предзагрузка не должна ломать интерфейс.
  void loader().catch(() => {
    started.delete(id);
  });
}

type IdleDeadline = { timeRemaining: () => number };
type IdleWindow = Window & {
  requestIdleCallback?: (callback: (deadline: IdleDeadline) => void, options?: { timeout: number }) => number;
};

/**
 * Тихая предзагрузка после старта. Вызывается один раз из `App`, когда
 * пользователь уже авторизован: на экране логина качать разделы незачем.
 */
export function prefetchSectionsOnIdle(): void {
  if (shouldSkipPrefetch()) return;

  const run = () => {
    let index = 0;
    const step = () => {
      if (index >= IDLE_ORDER.length) return;
      prefetchSection(IDLE_ORDER[index]);
      index += 1;
      schedule(step);
    };
    step();
  };

  const schedule = (callback: () => void) => {
    const idleWindow = window as IdleWindow;
    if (typeof idleWindow.requestIdleCallback === 'function') {
      idleWindow.requestIdleCallback(() => callback(), { timeout: 4000 });
    } else {
      window.setTimeout(callback, 1200);
    }
  };

  // Даём первой отрисовке и первым запросам спокойно закончиться: раньше
  // фоновые чанки стартовали через полторы секунды и отнимали канал у того,
  // что игрок открывает прямо сейчас.
  window.setTimeout(run, 2500);
}
