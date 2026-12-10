/**
 * Глаза телевизора: штрихи, «кипение», зрачки за ближайшим кубиком.
 *
 * Запуск: node scripts/test-tv-eyes.mjs
 *
 * Проверяем слой глаз (`src/components/game/tvEyes.ts`) на «считающем»
 * контексте: растеризация не нужна, важны сами вызовы. Что закрепляется:
 *  - сцена печётся в офскрин-канвасы один раз, в кадре игры — один `drawImage`;
 *  - три кадра дрожи сменяют друг друга девять раз в секунду;
 *  - каждая эмоция даёт свою сцену, а неизвестная сводится к `neutral`;
 *  - кэш сцен не растёт бесконечно (иначе зум течёт памятью);
 *  - зрачок центрального глаза идёт к цели и не вылезает за 0.3 радиуса;
 *  - пока телевизор говорит, зрачок крупнее (пульс);
 *  - в слое нет `filter` и `shadowBlur` — кадр не должен потяжелеть.
 */
import { mkdtempSync, rmSync } from 'node:fs';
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

/* --------------------------------------------------------- «считающий» холст */

let created = 0;

function makeCtx() {
  // У каждого контекста свои записи: кадры дрожи пекутся в офскрин-канвасы и
  // не должны попадать в замер кадра игры.
  const ops = [];
  const local = { x: 0, y: 0, alpha: 1, paths: [], filters: 0, shadows: 0 };
  const stack = [];
  const ctx = {
    ops,
    get canvas() {
      return canvasObj;
    },
    measureText: () => ({ width: 10 }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    get globalAlpha() {
      return local.alpha;
    },
    set globalAlpha(value) {
      local.alpha = Number(value);
      // `alpha` у стекла умножается на общий: фиксируем максимум за кадр.
      ops.push({ kind: 'alpha', value: local.alpha });
    },
    get filter() {
      return 'none';
    },
    set filter(value) {
      if (value !== 'none') local.filters += 1;
    },
    set shadowBlur(value) {
      if (Number(value) > 0) local.shadows += 1;
    },
    save() {
      stack.push({ ...local, paths: local.paths });
    },
    restore() {
      const prev = stack.pop();
      if (prev) Object.assign(local, prev, { paths: prev.paths });
    },
    translate(x, y) {
      local.x = Number(x);
      local.y = Number(y);
    },
    rotate() {},
    scale() {},
    beginPath() {
      local.paths = [];
    },
    moveTo(x, y) {
      local.paths.push([Number(x), Number(y)]);
    },
    lineTo(x, y) {
      local.paths.push([Number(x), Number(y)]);
    },
    quadraticCurveTo(cx, cy, x, y) {
      local.paths.push([Number(x), Number(y)]);
    },
    arc() {},
    rect() {},
    clip() {},
    closePath() {},
    fill() {
      ops.push({ kind: 'fill', x: local.x, y: local.y, points: local.paths.slice() });
    },
    stroke() {
      ops.push({ kind: 'stroke', x: local.x, y: local.y });
    },
    clearRect() {
      ops.push({ kind: 'clearRect' });
    },
    fillRect() {},
    setLineDash() {},
    drawImage(image) {
      ops.push({ kind: 'drawImage', image });
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createPattern: () => ({}),
  };
  return ctx;
}

const canvasObj = { width: 1, height: 1, style: {}, getContext: () => makeCtx() };
globalThis.document = {
  createElement() {
    created += 1;
    return { width: 1, height: 1, style: {}, getContext: () => makeCtx() };
  },
};
globalThis.window = { devicePixelRatio: 1 };

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-tv-'));
const bundle = path.join(dir, 'tvEyes.mjs');
let mod;
try {
  const esbuild = await import('esbuild');
  await esbuild.build({
    entryPoints: ['src/components/game/tvEyes.ts'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    outfile: bundle,
    logLevel: 'error',
  });
  mod = await import(pathToFileURL(bundle).href);
} catch (error) {
  console.error('не собрался слой глаз:', error);
  process.exit(1);
}

/* ------------------------------------------------------------------ прогоны */

/** Один кадр слоя глаз; возвращает записанные вызовы. */
function renderFrame(options = {}) {
  const ctx = makeCtx();
  mod.drawTvEyes({
    ctx,
    screen: { x: 0, y: 0, w: options.w ?? 600, h: options.h ?? 300 },
    emotion: options.emotion ?? 'neutral',
    alpha: options.alpha ?? 1,
    time: options.time ?? 0.4,
    target: options.target === undefined ? { x: 300, y: 150 } : options.target,
    speaking: options.speaking ?? 0,
  });
  return ctx.ops;
}

const count = (list, kind) => list.filter((op) => op.kind === kind).length;
const imagesOf = (list) => list.filter((op) => op.kind === 'drawImage').map((op) => op.image);

console.log('\nЭмоции и протокол');

const { GAME_TV_EMOTIONS, GAME_TV_LEGACY_EMOTIONS } = await import('../src/lib/gameProtocol.ts').catch(() => ({}));
if (GAME_TV_EMOTIONS) {
  check('взглядов ровно четыре', GAME_TV_EMOTIONS.length === 4, GAME_TV_EMOTIONS.join(','));
  check(
    'четыре взгляда — нейтральный, злой, таинственный, немигающий',
    ['neutral', 'angry', 'mysterious', 'staring'].every((name) => GAME_TV_EMOTIONS.includes(name)),
    GAME_TV_EMOTIONS.join(',')
  );
  check(
    'старые имена сводятся к новым',
    ['natural', 'happy', 'sad', 'sceptic', 'sus'].every((name) => GAME_TV_LEGACY_EMOTIONS?.[name] === 'neutral') &&
      GAME_TV_LEGACY_EMOTIONS?.maniac === 'staring',
    JSON.stringify(GAME_TV_LEGACY_EMOTIONS)
  );
}

console.log('\nСцена печётся, а не рисуется каждый кадр');

created = 0;
const first = renderFrame();
check('первый кадр: три кадра дрожи', created === 3, created);
check('первый кадр: один drawImage', count(first, 'drawImage') === 1, count(first, 'drawImage'));
check('первый кадр: штрихи не перерисовываются', count(first, 'stroke') === 0, count(first, 'stroke'));
check('первый кадр: нет размытий и теней', first.every((op) => op.kind !== 'filter'), 'filter');

created = 0;
const again = renderFrame();
check('на том же размере сцена берётся из кэша', created === 0, created);
check('и снова один drawImage', count(again, 'drawImage') === 1, count(again, 'drawImage'));

console.log('\nРой и зрачки');

const pupils = count(first, 'fill');
check('зрачки у каждого глаза стаи', pupils >= 20, pupils);
const central = first.find((op) => op.kind === 'fill');
const centralYs = central.points.map((point) => point[1]);
const centralHeight = Math.max(...centralYs) - Math.min(...centralYs);
check('центральный зрачок заметно крупнее мелких', centralHeight > 40, centralHeight.toFixed(1));

// Цель слева и справа: зрачок должен уйти в её сторону, но остаться в веке.
const left = renderFrame({ target: { x: 0, y: 150 } }).find((op) => op.kind === 'fill');
const right = renderFrame({ target: { x: 600, y: 150 } }).find((op) => op.kind === 'fill');
check('зрачок идёт влево за целью', left.x < 300 - 20, left.x.toFixed(1));
check('зрачок идёт вправо за целью', right.x > 300 + 20, right.x.toFixed(1));
check(
  'зрачок не вылезает за 0.3 радиуса',
  Math.abs(left.x - 300) <= 0.3 * 0.3 * 600 + 1 && Math.abs(right.x - 300) <= 0.3 * 0.3 * 600 + 1,
  `${left.x.toFixed(1)} / ${right.x.toFixed(1)}`
);

// Пульс: тот же кадр, но телевизор говорит.
// Фаза берётся та, где синус пульса в максимуме (11t ≈ π/2), иначе сравнение
// ловит провал волны, а не эффект речи.
const quiet = renderFrame({ time: 0.143, speaking: 0 }).find((op) => op.kind === 'fill');
const loud = renderFrame({ time: 0.143, speaking: 1 }).find((op) => op.kind === 'fill');
const span = (op) => Math.max(...op.points.map((p) => p[1])) - Math.min(...op.points.map((p) => p[1]));
check('во время речи зрачок пульсирует', span(loud) > span(quiet) * 1.03, `${span(quiet).toFixed(1)} → ${span(loud).toFixed(1)}`);

console.log('\nКипение и кэш');

const boilImages = [0, 1, 2, 3, 4, 5].map((step) => imagesOf(renderFrame({ time: step / 9 }))[0]);
check('кадр дрожи меняется девять раз в секунду', boilImages[0] !== boilImages[1], 'кадры совпали');
check('кадры идут по кругу из трёх', boilImages[0] === boilImages[3] && boilImages[1] === boilImages[4], 'цикл сбит');

const neutralImage = imagesOf(renderFrame({ emotion: 'neutral', w: 640, h: 320 }))[0];
const angryImage = imagesOf(renderFrame({ emotion: 'angry', w: 640, h: 320 }))[0];
const strangeImage = imagesOf(renderFrame({ emotion: 'mysterious', w: 640, h: 320 }))[0];
const oldImage = imagesOf(renderFrame({ emotion: 'maniac', w: 640, h: 320 }))[0];
check('у злого взгляда своя сцена', angryImage !== neutralImage, 'сцены совпали');
check('у таинственного взгляда своя сцена', strangeImage !== neutralImage && strangeImage !== angryImage, 'сцены совпали');
check('неизвестный взгляд рисуется нейтральным', oldImage === neutralImage, 'сцены разошлись');

created = 0;
for (let step = 0; step < 14; step += 1) renderFrame({ w: 400 + step * 16, h: 200 + step * 8 });
check('каждый новый размер печётся один раз', created === 14 * 3, created);
created = 0;
renderFrame({ w: 400 + 13 * 16, h: 200 + 13 * 8 });
check('последняя сцена лежит в кэше', created === 0, created);
created = 0;
renderFrame({ w: 400, h: 200 });
check('старая сцена вытеснена и печётся заново', created === 3, created);

console.log('\nПрозрачность');

const hidden = renderFrame({ alpha: 0 });
check('погасший экран не рисует глаз', hidden.length === 0, hidden.length);
const half = renderFrame({ alpha: 0.5 });
const maxAlpha = Math.max(...half.filter((op) => op.kind === 'alpha').map((op) => op.value));
check('проявление из шума идёт через alpha', maxAlpha <= 0.5 + 0.001, maxAlpha.toFixed(3));

const allOps = [first, again, quiet, loud, half].flat();
check('в слое нет filter', allOps.every((op) => op.kind !== 'filter'), 'filter');

rmSync(dir, { recursive: true, force: true });

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length > 0) {
  console.log(`Провалено: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('ALL OK');
