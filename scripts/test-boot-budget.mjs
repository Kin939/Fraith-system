/**
 * Бюджет входа в портал.
 *
 * Восемь вкладок, каталоги, чат и панель мастера жили в одном сторе, и вход
 * тянул их все сразу: игрок смотрел на «Подключение к столу кампании…», пока
 * не приедет кампания целиком. Теперь оболочка просит один маленький
 * `/api/shell`, а срез вкладки едет только когда вкладку открыли.
 *
 * Проверяем это на живом сторе с подменённым `fetch`: какие запросы реально
 * уходят, сколько их и не повторяются ли они при повторном открытии вкладки.
 *
 * Запуск: node scripts/test-boot-budget.mjs
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const failures = [];
let passed = 0;
const check = (name, ok, extra) => {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${extra === undefined ? '' : ` — ${String(extra)}`}`);
  }
};

const root = process.cwd();
const read = (rel) => readFileSync(path.join(root, rel), 'utf8');

/* ------------------------------------------------ живой стор на живом fetch */

const PAYLOADS = {
  '/api/shell': {
    inspirationPoints: 3,
    nextSession: null,
    unreadChatCount: 2,
    unreadMentionCount: 1,
  },
  '/api/quests': { quests: [] },
  '/api/bestiary': { creatures: [] },
  '/api/spells': { spells: [] },
  '/api/talents': { inspirationPoints: 0, nodes: [], purchases: [] },
  '/api/npcs': { npcs: [] },
  '/api/characters': { characters: [] },
  '/api/rolls': { rolls: [] },
  '/api/player/1': { profile: null, journal: {}, learnedSpells: [] },
  '/api/dm/users': { users: [] },
  '/api/chat': { messages: [], nextSession: null, partyUsers: [], customEmojis: [] },
};

let requests = [];
globalThis.fetch = async (url) => {
  const endpoint = String(url);
  requests.push(endpoint);
  const payload = PAYLOADS[endpoint];
  if (!payload) {
    return { ok: false, status: 404, json: async () => ({ error: 'нет такого эндпоинта' }) };
  }
  return { ok: true, status: 200, json: async () => payload };
};

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-boot-'));
const bundle = path.join(dir, 'store.mjs');
const entry = path.join(dir, 'entry.ts');
writeFileSync(entry, `export * from '${path.join(root, 'src/lib/store.ts')}';\n`);

const esbuild = await import('esbuild');
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  outfile: bundle,
  logLevel: 'error',
});

const store = await import(pathToFileURL(bundle).href);

const USER = {
  id: 2,
  username: 'player1',
  displayName: 'Игрок 1',
  role: 'player',
  playerId: 1,
  theme: null,
};

const takeRequests = () => {
  const list = requests;
  requests = [];
  return list;
};

console.log('\nВход в портал');

store.useCampaignStore.getState().setUser(USER);
await store.useCampaignStore.getState().loadShell();
const shellRequests = takeRequests();
check(
  'вход просит только оболочку — один маленький запрос',
  shellRequests.length === 1 && shellRequests[0] === '/api/shell',
  shellRequests
);
check(
  'чат на входе не тянется',
  !shellRequests.includes('/api/chat'),
  shellRequests
);
const afterShell = store.useCampaignStore.getState();
check(
  'счётчики из оболочки легли в стор',
  afterShell.unreadChatCount === 2 && afterShell.unreadMentionCount === 1 && afterShell.inspirationPoints === 3,
  { unread: afterShell.unreadChatCount, mentions: afterShell.unreadMentionCount }
);
check(
  'каталоги после входа не загружены',
  afterShell.quests.length === 0 && afterShell.bestiary.length === 0 && afterShell.spells.length === 0,
  { quests: afterShell.quests.length, bestiary: afterShell.bestiary.length }
);

console.log('\nСрез вкладки');

store.useCampaignStore.getState().ensureSections(['quests']);
await new Promise((resolve) => setTimeout(resolve, 0));
await new Promise((resolve) => setTimeout(resolve, 0));
const questRequests = takeRequests();
check(
  'открыли «Квесты» — один запрос за своими квестами',
  questRequests.length === 1 && questRequests[0] === '/api/quests',
  questRequests
);
check(
  'срез помечен готовым',
  store.useCampaignStore.getState().sections.quests === 'ready',
  store.useCampaignStore.getState().sections
);

store.useCampaignStore.getState().ensureSections(['quests']);
await new Promise((resolve) => setTimeout(resolve, 0));
check(
  'вернулись в ту же вкладку — в сеть не идём',
  takeRequests().length === 0
);

console.log('\nСрезы остальных вкладок');

store.useCampaignStore.getState().ensureSections([
  'characters',
  'spells',
  'talents',
  'npcs',
  'rolls',
  'player:1',
]);
await new Promise((resolve) => setTimeout(resolve, 0));
await new Promise((resolve) => setTimeout(resolve, 0));
const rest = takeRequests();
check(
  'каждый срез — ровно один запрос',
  rest.length === 6 && new Set(rest).size === 6,
  rest
);
check(
  'лист персонажа приехал своим запросом',
  rest.includes('/api/player/1'),
  rest
);
check(
  'чат и на этом не приехал',
  !rest.includes('/api/chat'),
  rest
);

console.log('\nПовторные вызовы');

store.useCampaignStore.getState().ensureSections(['bestiary']);
store.useCampaignStore.getState().ensureSections(['bestiary']);
store.useCampaignStore.getState().ensureSections(['bestiary']);
await new Promise((resolve) => setTimeout(resolve, 0));
const bestiaryRequests = takeRequests();
check(
  'три вызова подряд — один запрос',
  bestiaryRequests.length === 1 && bestiaryRequests[0] === '/api/bestiary',
  bestiaryRequests
);

const allRequests = [
  ...shellRequests,
  ...questRequests,
  ...rest,
  ...bestiaryRequests,
];
check(
  'за весь путь вход + шесть вкладок — семь запросов',
  allRequests.length === 1 + 1 + 6 + 1,
  allRequests.length
);

console.log('\nСрез, который не приехал');

globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({ error: 'нет' }) });
store.useCampaignStore.getState().ensureSections(['player:2']);
await new Promise((resolve) => setTimeout(resolve, 0));
await new Promise((resolve) => setTimeout(resolve, 0));
check(
  'сорванный срез не притворяется загруженным',
  store.useCampaignStore.getState().sections['player:2'] !== 'ready',
  store.useCampaignStore.getState().sections['player:2']
);

rmSync(dir, { recursive: true, force: true });

/* --------------------------------------------------------- исходники: вход */

console.log('\nИсходники');

const auth = read('src/hooks/useAuth.ts');
check(
  'вход не ждёт данные: authReady ставится до загрузки',
  auth.indexOf('setAuthReady(true);') >= 0 &&
    auth.indexOf('setAuthReady(true);') < auth.indexOf('void loadShell();'),
  'порядок в useAuth.ts'
);
check('bootstrapCampaignData из входа убран', !auth.includes('bootstrapCampaignData'));

const storeSource = read('src/lib/store.ts');
check('bootstrapCampaignData больше нет и в сторе', !storeSource.includes('bootstrapCampaignData'));
check('в сторе есть срезы вкладок', storeSource.includes('ensureSections'));
check(
  'страницы просят свои срезы',
  read('src/pages/QuestsPage.tsx').includes("useSectionData('quests')") &&
    read('src/pages/BestiaryPage.tsx').includes("useSectionData('bestiary')") &&
    read('src/pages/TalentsPage.tsx').includes("useSectionData('talents')") &&
    read('src/pages/ConnectionsPage.tsx').includes("useSectionData('npcs')") &&
    read('src/pages/CompendiumPage.tsx').includes("useSectionData('characters')") &&
    read('src/pages/CharacterPage.tsx').includes('useSectionData(`player:')
);

const app = read('src/App.tsx');
check('оболочка знает, что нужно каждой вкладке', app.includes('TAB_SECTIONS'));
check(
  'в списке есть и чат, и панель мастера',
  app.includes("chat: ['characters']") && app.includes('dm: [')
);

const prefetch = read('src/lib/prefetch.ts');
const idleOrder = prefetch.match(/const IDLE_ORDER = \[([^\]]*)\]/);
const idleItems = idleOrder ? idleOrder[1].split(',').map((item) => item.trim()).filter(Boolean) : [];
check('на простое греем не больше двух разделов', idleItems.length <= 2, idleItems);
check('доску на простое не греем', !idleItems.includes('\'board\'') && !idleItems.includes('"board"'), idleItems);
check('экономия трафика уважается', prefetch.includes('saveData'));

console.log('\nТяжёлые разделы — только по клику');

const prefetchSource = read('src/lib/prefetch.ts');
check(
  'доску не греем наведением',
  /NEVER_WARM_ON_HOVER = new Set\(\['board'\]\)/.test(prefetchSource) &&
    prefetchSource.includes('if (NEVER_WARM_ON_HOVER.has(id)) return;')
);
check(
  'на простое доски тоже нет',
  !idleItems.includes("'board'") && !idleItems.includes('"board"'),
  idleItems
);

const viewer = read('src/components/literature/LiteratureViewer.tsx');
check(
  'mammoth грузится только когда открыли Word',
  viewer.includes("await import('mammoth/mammoth.browser.js')") &&
    !/^import .*mammoth/m.test(viewer)
);

const appSource = read('src/App.tsx');
check(
  'доска честно говорит, что грузит движок',
  appSource.includes('Готовим холст') && appSource.includes("activeTab === 'board' ?")
);
check(
  'данные доски на входе не просятся',
  !/board:\s*\[/.test(appSource)
);

const vite = read('vite.config.ts');
check(
  'зеркало не держит запуск дольше двух секунд',
  /MIRROR_TIMEOUT = (\d+)/.test(vite) && Number(vite.match(/MIRROR_TIMEOUT = (\d+)/)[1]) <= 2500,
  vite.match(/MIRROR_TIMEOUT = (\d+)/)?.[1]
);
check(
  'origin в цепочке один раз: ветки preferOrigin и обычная взаимоисключающие',
  vite.includes('if (!preferOrigin) {') &&
    (vite.match(/tryOrigin\(false, next\)/g) || []).length === 2 &&
    // второй такой вызов живёт в ветке preferOrigin, то есть за запуск
    // выполняется ровно один из двух
    /if \(preferOrigin\) \{\s*steps\.push\(function \(next\) \{\s*tryOrigin\(false, next\);/s.test(vite),
  'проверьте ветки origin в бутстрапе'
);
check(
  'после провала origin пробуется ещё раз мимо кэша',
  (vite.match(/tryOrigin\(true, next\)/g) || []).length === 1 && vite.includes('?b=')
);
check(
  'origin остался последней базой для догрузки чанков',
  vite.includes('runtimeBases.push("./")')
);

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length) {
  console.log(failures.map((f) => ` - ${f}`).join('\n'));
  process.exitCode = 1;
}
