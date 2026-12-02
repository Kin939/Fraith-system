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
 *   2. Тяжёлые разделы (доска на tldraw — почти полмегабайта) не трогаем на
 *      простое, но начинаем качать при наведении на вкладку: к клику обычно
 *      уже готово.
 */

type Loader = () => Promise<unknown>;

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
 * Порядок предзагрузки на простое: сначала то, куда заходят каждый день,
 * потом остальное. Доска (tldraw) сюда не входит — она весит как все
 * остальные разделы вместе.
 */
const IDLE_ORDER = ['character', 'combat', 'chat', 'quests', 'spells'];

const started = new Set<string>();

/** Начать загрузку раздела заранее. Повторные вызовы бесплатны. */
export function prefetchSection(id: string): void {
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

  // Даём первой отрисовке и первым запросам спокойно закончиться.
  window.setTimeout(run, 1500);
}
