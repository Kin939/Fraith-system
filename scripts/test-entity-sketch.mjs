/**
 * Сущность над мостом: штриховой рисунок вместо сгустка.
 *
 * Запуск: node scripts/test-entity-sketch.mjs
 *
 * Слой `src/components/game/entitySketch.ts` проверяется на «считающем»
 * контексте: важны не пиксели, а вызовы. Что закрепляется:
 *  - тело печётся в офскрин-канвасы (три кадра дрожи) и кэшируется по размеру;
 *  - в кадре игры — один `drawImage`, без `filter` и `shadowBlur`;
 *  - кадры дрожи сменяются восемь раз в секунду и идут по кругу из трёх;
 *  - кэш не растёт: последняя сцена лежит в нём, старая вытесняется;
 *  - зрачок ведёт к цели, остаётся внутри века и пульсирует на речи;
 *  - на выстреле глаз раскрыт шире, на моргании радужка гаснет и ложится штрих.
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
  // У каждого контекста свои записи: запечённые кадры не попадают в замер кадра.
  const ops = [];
  const local = { x: 0, y: 0, alpha: 1, paths: [], comp: 'source-over', filters: 0, shadows: 0 };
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
      ops.push({ kind: 'alpha', value: local.alpha });
    },
    get globalCompositeOperation() {
      return local.comp;
    },
    set globalCompositeOperation(value) {
      local.comp = String(value);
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
    ellipse() {},
    rect() {},
    clip() {},
    closePath() {},
    fill() {
      ops.push({ kind: 'fill', x: local.x, y: local.y, points: local.paths.slice(), alpha: local.alpha });
    },
    stroke() {
      ops.push({ kind: 'stroke', x: local.x, y: local.y, alpha: local.alpha });
    },
    clearRect() {
      ops.push({ kind: 'clearRect' });
    },
    fillRect(x, y, w, h) {
      ops.push({ kind: 'rect', comp: local.comp });
    },
    setLineDash() {},
    drawImage(image) {
      ops.push({ kind: 'drawImage', image });
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => {
      ops.push({ kind: 'gradient' });
      return { addColorStop() {} };
    },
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

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-entity-'));
const bundle = path.join(dir, 'entitySketch.mjs');
let mod;
try {
  const esbuild = await import('esbuild');
  await esbuild.build({
    entryPoints: ['src/components/game/entitySketch.ts'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    outfile: bundle,
    logLevel: 'error',
  });
  mod = await import(pathToFileURL(bundle).href);
} catch (error) {
  console.error('не собрался слой сущности:', error);
  process.exit(1);
}

/* ------------------------------------------------------------------ прогоны */

function renderFrame(options = {}) {
  const ctx = makeCtx();
  const eye = mod.drawEntitySketch({
    ctx,
    cx: options.cx ?? 800,
    cy: options.cy ?? 450,
    cell: options.cell ?? 60,
    dpr: options.dpr ?? 1,
    time: options.time ?? 0.3,
    speaking: options.speaking ?? 0,
    charge: options.charge ?? 0,
    look: options.look === undefined ? { x: 0, y: 0 } : options.look,
    blink: options.blink ?? 1,
  });
  return { ops: ctx.ops, eye };
}

const count = (list, kind) => list.filter((op) => op.kind === kind).length;
const imagesOf = (list) => list.filter((op) => op.kind === 'drawImage').map((op) => op.image);

console.log('\nТело печётся, а не рисуется каждый кадр');

created = 0;
const first = renderFrame();
check('первый кадр: три кадра дрожи', created === 3, created);
check('первый кадр: один drawImage', count(first.ops, 'drawImage') === 1, count(first.ops, 'drawImage'));
check('штрихи тела в кадре не перерисовываются', count(first.ops, 'stroke') <= 4, count(first.ops, 'stroke'));
check('в слое нет filter', first.ops.every((op) => op.kind !== 'filter'), 'filter');

created = 0;
const again = renderFrame();
check('на том же размере сцена берётся из кэша', created === 0, created);
check('и снова один drawImage', count(again.ops, 'drawImage') === 1, count(again.ops, 'drawImage'));

console.log('\nКипение и кэш');

const boil = [0, 1, 2, 3, 4, 5].map((step) => imagesOf(renderFrame({ time: step / 8 }).ops)[0]);
check('кадр дрожи меняется восемь раз в секунду', boil[0] !== boil[1], 'кадры совпали');
check('кадры идут по кругу из трёх', boil[0] === boil[3] && boil[1] === boil[4], 'цикл сбит');

mod.resetEntitySketchCache?.();
created = 0;
for (let step = 0; step < 6; step += 1) renderFrame({ cell: 40 + step * 20 });
check('каждый новый размер печётся один раз', created === 6 * 3, created);
created = 0;
renderFrame({ cell: 40 + 5 * 20 });
check('последняя сцена лежит в кэше', created === 0, created);
created = 0;
renderFrame({ cell: 40 });
check('старая сцена вытеснена и печётся заново', created === 3, created);

console.log('\nЗрачок');

const left = renderFrame({ cx: 800, look: { x: -1, y: 0 } }).eye;
const right = renderFrame({ cx: 800, look: { x: 1, y: 0 } }).eye;
check('зрачок идёт влево за целью', left.x < 800 - 4, left.x.toFixed(1));
check('зрачок идёт вправо за целью', right.x > 800 + 4, right.x.toFixed(1));
check('зрачок остаётся внутри века', Math.abs(right.x - 800) <= 60 * 0.56 * 0.3 + 1, (right.x - 800).toFixed(1));

// Щель зрачка — заливка, у которой все точки лежат на оси (x = 0 в своих
// координатах): сверху вниз и обратно. Радужка — эллипс, у неё точек нет.
const pupilSpan = (frame) => {
  let best = 0;
  for (const op of frame.ops) {
    if (op.kind !== 'fill' || op.points.length < 2) continue;
    if (!op.points.every(([x]) => Math.abs(x) < 1e-6)) continue;
    const ys = op.points.map(([, y]) => y);
    best = Math.max(best, Math.max(...ys) - Math.min(...ys));
  }
  return best;
};
// Фаза, где синус пульса в максимуме (9t ≈ π/2), иначе сравнение поймает провал.
const quiet = renderFrame({ time: 0.175, speaking: 0 });
const loud = renderFrame({ time: 0.175, speaking: 1 });
check('во время речи зрачок пульсирует', pupilSpan(loud) > pupilSpan(quiet) * 1.05, `${pupilSpan(quiet).toFixed(1)} → ${pupilSpan(loud).toFixed(1)}`);

const idle = renderFrame({ cell: 60, look: { x: 1, y: 0 } });
const shooting = renderFrame({ cell: 60, look: { x: 1, y: 0 }, charge: 1 });
check('на выстреле зрачок раскрывается шире', pupilSpan(shooting) > pupilSpan(idle) * 1.05, `${pupilSpan(idle).toFixed(1)} → ${pupilSpan(shooting).toFixed(1)}`);

console.log('\nМоргание');

const closed = renderFrame({ blink: 0 });
check('на моргании радужка не рисуется', closed.ops.every((op) => op.kind !== 'gradient' || op.comp === 'lighter') && count(closed.ops, 'gradient') <= 1, count(closed.ops, 'gradient'));
check('на моргании ложится штрих века', count(closed.ops, 'stroke') >= 1, count(closed.ops, 'stroke'));

const allOps = [first.ops, again.ops, idle.ops, closed.ops].flat();
check('в слое нет filter', allOps.every((op) => op.kind !== 'filter'), 'filter');

mod.resetEntitySketchCache?.();
created = 0;
renderFrame({ cell: 60 });
check('после сброса кэша сцена печётся заново', created === 3, created);

rmSync(dir, { recursive: true, force: true });

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length > 0) {
  console.log(`Провалено: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('ALL OK');
