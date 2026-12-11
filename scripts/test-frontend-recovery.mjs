/**
 * Проверки восстановления после «мёртвых» разделов.
 *
 * Тут две хрупкие вещи, которые нельзя уронить незаметно:
 *   1. `src/lib/chunkRecovery.ts` + `src/lib/lazyPage.ts` — сколько раз и с какой
 *      базы ассетов портал перезагружается, когда чанк раздела не приехал;
 *   2. инлайновый бутстрап из собранного `dist/index.html` — в каком порядке он
 *      пробует зеркала и что запоминает в `sessionStorage`.
 *
 * Запуск: `node scripts/test-frontend-recovery.mjs` (перед этим — `npm run build`,
 * иначе проверки бутстрапа пропускаются).
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;

const check = (label, ok, extra) => {
  if (!ok) fail += 1;
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${label}${ok ? '' : `  → ${JSON.stringify(extra)}`}`);
};

const sleep = (ms = 0) => new Promise((done) => setTimeout(done, ms));

/* ------------------------------------------------ сборка чистых модулей */

const work = mkdtempSync(join(tmpdir(), 'fraith-recovery-'));
const libDir = join(work, 'lib');
execFileSync(
  join(root, 'node_modules', '.bin', 'tsc'),
  [
    'src/lib/chunkRecovery.ts',
    'src/lib/buildInfo.ts',
    'src/lib/lazyPage.ts',
    'src/globals.d.ts',
    '--outDir',
    libDir,
    '--module',
    'commonjs',
    '--target',
    'es2022',
    '--moduleResolution',
    'node',
    '--skipLibCheck',
  ],
  { cwd: root, stdio: 'inherit' }
);

// Заготовка React: `lazy()` не нужен целиком, достаточно отдать фабрику.
const fakeReact = join(libDir, 'node_modules', 'react');
mkdirSync(fakeReact, { recursive: true });
writeFileSync(join(fakeReact, 'package.json'), '{"name":"react","version":"0.0.0","main":"index.js"}');
writeFileSync(join(fakeReact, 'index.js'), 'exports.lazy = (factory) => ({ __factory: factory });\n');

const requireLib = createRequire(join(libDir, 'index.js'));
const MODULES = ['chunkRecovery.js', 'buildInfo.js', 'lazyPage.js'];

function loadModules({ base = './', bases = ['./'], sha = 'aaaa1111bbbb', reloadsUsed = 0 } = {}) {
  const store = new Map();
  if (reloadsUsed > 0) {
    store.set('fraith:chunk-recovery', JSON.stringify({ sha, base, reloads: reloadsUsed }));
  }
  const state = { reloads: 0 };
  globalThis.window = {
    location: { reload: () => (state.reloads += 1) },
    __FRAITH_ASSET_BASE__: base,
    __FRAITH_ASSET_BASES__: bases,
  };
  globalThis.sessionStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  globalThis.__FRAITH_BUILD_SHA__ = sha;
  for (const name of MODULES) delete requireLib.cache[requireLib.resolve(join(libDir, name))];
  return {
    recovery: requireLib(join(libDir, 'chunkRecovery.js')),
    lazyPage: requireLib(join(libDir, 'lazyPage.js')).lazyPage,
    store,
    state,
  };
}

const G = 'https://gcore.jsdelivr.net/gh/Kin939/Fraith-system@cdn-aaaa/';
const F = 'https://fastly.jsdelivr.net/gh/Kin939/Fraith-system@cdn-aaaa/';
const ORIGIN = './';

const chunkError = () =>
  new TypeError(
    'Failed to fetch dynamically imported module: https://fraith-system.example.workers.dev/assets/CharacterPage-Bt3CZnw2.js'
  );

const settled = (promise, ms = 60) =>
  Promise.race([
    promise.then(() => 'resolved', () => 'rejected'),
    new Promise((done) => setTimeout(() => done('pending'), ms)),
  ]);

/* ------------------------------------------------- распознавание ошибок */

{
  const { recovery } = loadModules();
  check('ошибка Chrome распознана', recovery.isChunkLoadError(chunkError()));
  check('ошибка Safari распознана', recovery.isChunkLoadError(new Error('Importing a module script failed.')));
  check('ошибка Firefox распознана', recovery.isChunkLoadError(new Error('error loading dynamically imported module')));
  check(
    'ChunkLoadError распознан',
    recovery.isChunkLoadError(Object.assign(new Error('boom'), { name: 'ChunkLoadError' }))
  );
  check('ошибка рендера не принята за чанк', recovery.isChunkLoadError(new Error('undefined is not a function')) === false);
  check('не-ошибка не принята за чанк', recovery.isChunkLoadError(null) === false && recovery.isChunkLoadError('x') === false);
}

/* ---------------------------------------------------- перезагрузка с базы */

{
  const { recovery, store, state } = loadModules({ base: G, bases: [G, F, ORIGIN] });
  check('следующая база — следующее зеркало', recovery.nextAssetBase() === F);
  check('перезагрузка запущена', recovery.recoverFromChunkError() === true);
  check('страница перезагружена один раз', state.reloads === 1);
  check('новая база запомнена', store.get('fraith:asset-base') === F);
  check('счётчик попыток = 1', JSON.parse(store.get('fraith:chunk-recovery')).reloads === 1);

  window.__FRAITH_ASSET_BASE__ = F;
  check('вторая попытка уводит на origin', recovery.recoverFromChunkError() === true && store.get('fraith:asset-base') === ORIGIN);
  window.__FRAITH_ASSET_BASE__ = ORIGIN;
  check('третья попытка запрещена', recovery.recoverFromChunkError() === false && state.reloads === 2);
}

{
  const { recovery, store, state } = loadModules({ base: ORIGIN, bases: [G, ORIGIN] });
  check('на последней базе next = null', recovery.nextAssetBase() === null);
  check('но протухшая вкладка всё равно перезагружается', recovery.recoverFromChunkError() === true);
  check('база не менялась', store.get('fraith:asset-base') === undefined);
  check('вторая попытка есть, третьей нет', recovery.recoverFromChunkError() === true && recovery.recoverFromChunkError() === false);
  check('всего две перезагрузки', state.reloads === 2);
}

{
  const { recovery } = loadModules({ base: G, bases: [G, F], sha: 'aaaa1111bbbb' });
  recovery.recoverFromChunkError();
  recovery.recoverFromChunkError();
  check('две попытки израсходованы', recovery.recoverFromChunkError() === false);

  const fresh = loadModules({ base: G, bases: [G, F], sha: 'cccc2222dddd' });
  check(
    'новая сборка снова имеет право на попытки',
    fresh.recovery.chunkRecoveryAttempts() === 0 && fresh.recovery.recoverFromChunkError() === true
  );
  check('новая сборка перезагрузилась один раз', fresh.state.reloads === 1);
}

/* --------------------------------------------------- lazyPage и границы */

{
  const { lazyPage, state } = loadModules({ base: G, bases: [G, ORIGIN] });
  const Page = lazyPage(() => Promise.reject(chunkError()), 'CharacterPage');
  const result = await settled(Page.__factory());
  check('чанк не приехал — перезагрузка', state.reloads === 1);
  check('Suspense держится, ошибка не мигает', result === 'pending', result);
}

{
  const { lazyPage, state } = loadModules({ base: G, bases: [G, ORIGIN], reloadsUsed: 2 });
  const Page = lazyPage(() => Promise.reject(chunkError()), 'CharacterPage');
  check('попытки кончились — ошибка уходит в границу', (await settled(Page.__factory())) === 'rejected');
  check('лишней перезагрузки нет', state.reloads === 0);
}

{
  // Vite иногда отдаёт вместо модуля `undefined`: раньше это вылезало игроку
  // как «Cannot read properties of undefined (reading 'CharacterPage')».
  const { lazyPage, recovery, state } = loadModules({ base: G, bases: [G, ORIGIN] });
  const Page = lazyPage(() => Promise.resolve(undefined), 'CharacterPage');
  const result = await settled(Page.__factory());
  check('пустой модуль — тоже перезагрузка', state.reloads === 1 && result === 'pending');
  check('ошибка помечена как «раздел не загрузился»', new recovery.SectionLoadError('X').name === 'SectionLoadError');
}

{
  const { lazyPage, state } = loadModules({ base: G, bases: [G, ORIGIN] });
  const Page = lazyPage(() => Promise.resolve({ Other: () => null }), 'CharacterPage');
  check('чужой экспорт тоже лечится перезагрузкой', (await settled(Page.__factory())) === 'pending' && state.reloads === 1);
}

{
  const { lazyPage, state } = loadModules();
  const Page = lazyPage(() => Promise.reject(new Error('Cannot read properties of undefined')));
  check('настоящая ошибка рендера не перезагружает', (await settled(Page.__factory())) === 'rejected' && state.reloads === 0);
}

{
  const { lazyPage, state } = loadModules();
  const Component = () => null;
  const loaded = await lazyPage(() => Promise.resolve({ CharacterPage: Component }), 'CharacterPage').__factory();
  check('успешная загрузка отдаёт компонент', loaded.default === Component && state.reloads === 0);
}

/* ------------------------------------------------ бутстрап из dist/index.html */

const distIndex = join(root, 'dist', 'index.html');
if (!existsSync(distIndex)) {
  console.log('  --   dist/index.html нет: проверки бутстрапа пропущены (соберите `npm run build`)');
} else {
  const html = readFileSync(distIndex, 'utf8');
  const bootstrap = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
    .map((match) => match[1])
    .find((code) => code.includes('__FRAITH_ASSET_BASES__'));

  if (!bootstrap) {
    check('бутстрап есть в index.html', false);
  } else {
    const sha = (html.match(/name="fraith-build" content="([0-9a-f]+)\|/) || [])[1] || '000000000000';
    const TAG_BASE = `https://gcore.jsdelivr.net/gh/Kin939/Fraith-system@cdn-${sha}/`;

    const runBootstrap = async ({
      host = 'fraith-system.example.workers.dev',
      stored = null,
      names = null,
      works = [],
      manifests = [],
    } = {}) => {
      const attempts = [];
      const store = new Map(stored ? [['fraith:asset-base', stored]] : []);
      if (names) store.set('fraith:asset-names', JSON.stringify(names));
      const fakeWindow = { location: { hostname: host, reload: () => {} } };
      const elements = {};
      const element = (id) => {
        if (!elements[id]) elements[id] = { style: {}, innerHTML: '', textContent: '' };
        return elements[id];
      };

      const makeElement = () => {
        const element = { rel: '', href: '', crossOrigin: '', type: '', style: {}, onload: null, onerror: null, _src: '' };
        Object.defineProperty(element, 'src', {
          get: () => element._src,
          set: (value) => {
            element._src = value;
            attempts.push(value);
            const ok = works.some((prefix) => value.startsWith(prefix));
            setTimeout(() => (ok ? element.onload?.() : element.onerror?.()), 0);
          },
        });
        return element;
      };

      const sandbox = {
        window: fakeWindow,
        document: {
          head: { appendChild: () => {} },
          body: { appendChild: () => {} },
          createElement: makeElement,
          getElementById: element,
        },
        sessionStorage: {
          getItem: (key) => (store.has(key) ? store.get(key) : null),
          setItem: (key, value) => store.set(key, String(value)),
          removeItem: (key) => store.delete(key),
        },
        fetch: (url) => {
          const hit = manifests.find((item) => String(url).startsWith(item.prefix));
          if (hit) {
            if (hit.fail) return Promise.reject(new Error(hit.fail));
            return Promise.resolve({ ok: true, status: 200, json: async () => hit.json });
          }
          return Promise.reject(new Error('нет сети в тесте'));
        },
        AbortController,
        setTimeout,
        clearTimeout,
        console,
        Date,
        JSON,
        Promise,
      };
      sandbox.globalThis = sandbox;
      vm.createContext(sandbox);
      vm.runInContext(bootstrap, sandbox);
      await sleep(40);
      return { attempts, store, elements, window: fakeWindow };
    };

    {
      const { attempts, store, window: fakeWindow } = await runBootstrap({ works: ['https://gcore.jsdelivr.net/'] });
      check('сначала зеркало тега gcore', attempts[0]?.startsWith('https://gcore.jsdelivr.net/gh/Kin939/Fraith-system@cdn-'), attempts);
      check('до origin не дошло', attempts.every((src) => !src.startsWith('./')), attempts);
      check('база запомнена', String(store.get('fraith:asset-base')).startsWith('https://gcore.jsdelivr.net/'));
      check('рантайм знает базу', fakeWindow.__FRAITH_ASSET_BASE__ === store.get('fraith:asset-base'));
      check(
        'рантайм знает список баз',
        Array.isArray(fakeWindow.__FRAITH_ASSET_BASES__) &&
          fakeWindow.__FRAITH_ASSET_BASES__.length >= 3 &&
          fakeWindow.__FRAITH_ASSET_BASES__.includes('./'),
        fakeWindow.__FRAITH_ASSET_BASES__
      );
    }

    {
      const { attempts, store } = await runBootstrap({ works: ['./'] });
      check('зеркала мертвы — дошли до origin', attempts.some((src) => src.startsWith('./')), attempts);
      check('origin последний в очереди', attempts[attempts.length - 1].startsWith('./'), attempts);
      check('origin не становится приоритетом', store.get('fraith:asset-base') === './');
    }

    {
      const { window: fresh } = await runBootstrap({ works: [] });
      const fastly = fresh.__FRAITH_ASSET_BASES__.find((base) => base.includes('fastly'));
      const { attempts } = await runBootstrap({ stored: fastly, works: ['https://fastly.jsdelivr.net/'] });
      check('сохранённое зеркало пробуется первым', attempts[0]?.startsWith(fastly), { fastly, attempts });
    }

    {
      const { attempts } = await runBootstrap({
        stored: 'https://gcore.jsdelivr.net/gh/Kin939/Fraith-system@cdn-old/',
        works: ['https://gcore.jsdelivr.net/'],
      });
      check('протухший тег из хранилища не подставляется', attempts.every((src) => !src.includes('cdn-old')), attempts);
    }

    {
      const { attempts, window: fakeWindow } = await runBootstrap({ host: 'localhost', works: ['./'] });
      check('локально грузимся сразу с origin', attempts.length === 1 && attempts[0].startsWith('./'), attempts);
      check('локально база = ./', fakeWindow.__FRAITH_ASSET_BASE__ === './');
    }

    {
      // Имена файлов зависят от содержимого сборки, и у двух билдеров одного
      // коммита они расходятся. Манифест зеркала называет свои имена — их и
      // грузим, иначе зеркало бесполезно ровно в тот день, когда оно нужно.
      const { attempts, store } = await runBootstrap({
        works: [`${TAG_BASE}assets/index-FROM-MANIFEST.js`],
        manifests: [
          {
            prefix: TAG_BASE,
            json: { commit: sha, js: 'assets/index-FROM-MANIFEST.js', css: 'assets/style-X.css' },
          },
        ],
      });
      check(
        'манифест зеркала подставляет свои имена файлов',
        attempts[attempts.length - 1] === `${TAG_BASE}assets/index-FROM-MANIFEST.js`,
        attempts
      );
      check('база из манифеста запомнена', store.get('fraith:asset-base') === TAG_BASE, store.get('fraith:asset-base'));
      check(
        'имена файлов зеркала запомнены на сессию',
        (JSON.parse(store.get('fraith:asset-names') || '{}') || {}).js === 'assets/index-FROM-MANIFEST.js',
        store.get('fraith:asset-names')
      );
    }

    {
      // Второй холодный запуск: база и имена зеркала уже известны, поэтому до
      // зеркала уходит один запрос с правильным именем, без 404 на имя из HTML.
      const mirror = `https://fastly.jsdelivr.net/gh/Kin939/Fraith-system@cdn-${sha}/`;
      const { attempts } = await runBootstrap({
        stored: mirror,
        names: { sha, js: 'assets/index-KNOWN.js', css: 'assets/style-KNOWN.css' },
        works: [`${mirror}assets/index-KNOWN.js`],
      });
      check('запомненные имена зеркала уходят первым запросом', attempts[0] === `${mirror}assets/index-KNOWN.js`, attempts);
    }

    {
      const { attempts } = await runBootstrap({
        names: { sha: 'deadbeef0000', js: 'assets/index-OLD.js', css: '' },
        works: ['https://gcore.jsdelivr.net/'],
      });
      check('имена чужой сборки не используются', attempts[0] && !attempts[0].includes('index-OLD.js'), attempts);
    }

    {
      const { attempts } = await runBootstrap({
        works: [],
        manifests: [{ prefix: TAG_BASE, json: { commit: 'deadbeef0000', js: 'assets/index-OLD.js', css: '' } }],
      });
      check('манифест другой сборки пропускается', attempts.every((src) => !src.includes('index-OLD.js')), attempts);
    }

    {
      const { attempts, window: fakeWindow } = await runBootstrap({ stored: './', works: ['./'] });
      check('переключение на origin из прошлой сессии работает', attempts[0]?.startsWith('./'), attempts);
      check('рантайм видит origin первым', fakeWindow.__FRAITH_ASSET_BASES__[0] === './', fakeWindow.__FRAITH_ASSET_BASES__);
    }

    {
      const { attempts, store, elements, window: fakeWindow } = await runBootstrap({
        works: [],
        stored: `https://fastly.jsdelivr.net/gh/Kin939/Fraith-system@cdn-${sha}/`,
      });
      const retry = elements['fraith-boot-retry'];
      const status = elements['fraith-boot-status'];
      check('карточка показывает кнопку повтора', retry?.style.display === 'inline-block', retry && retry.style.display);
      check('карточка объясняет провал', /Не удалось загрузить скрипты/.test(status?.innerHTML || ''), status?.innerHTML);
      const report = fakeWindow.__FRAITH_BOOT_REPORT__ || '';
      check('в отчёте есть сборка', report.includes(sha), report);
      check(
        'в отчёте перечислены хосты',
        report.includes('gcore.jsdelivr.net') && report.includes('origin'),
        report
      );
      const before = attempts.length;
      fakeWindow.__fraithBootRetry();
      await sleep(40);
      check('кнопка снимает закреплённую базу', !store.get('fraith:asset-base'), store.get('fraith:asset-base'));
      check(
        'кнопка повторяет попытку мимо кэша',
        attempts.slice(before).some((src) => src.includes('?b=')),
        attempts.slice(before)
      );
    }
  }
}

console.log(fail === 0 ? '\nALL OK' : `\n${fail} FAIL`);
process.exit(fail === 0 ? 0 : 1);
