/**
 * Луч сущности в два такта.
 *
 * Запуск: node scripts/test-entity-beam.mjs
 *
 * Проверяем на живом рендерере (`gameRenderer.ts`), а не на формулах: мастер
 * видит сущность всегда, поэтому кадр считается за мастера, а состояние луча
 * задаётся вручную (`setEntity`). По нарисованным отрезкам видно, где кончик
 * луча и насколько он толстый.
 *
 * Луч рисуется штрихами, как вся сущность: несколько дрожащих нитей и царапин,
 * которые «кипят» на такт `LASER_BOIL_MS`. Никаких дуг и кольца в кадре быть
 * не должно — поэтому счётчик `arc` здесь не для ореола, а наоборот.
 *
 * Главное, ради чего это всё: кубик не должен умирать на выстреле. Сначала
 * узкий луч доползает до цели, потом по нему бежит ШИРОКАЯ волна, и только
 * когда она дошла — сервер убивает кубик и уводит его на спавн.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

/* ------------------------------------------------------ «считающий» контекст */

/** Дуги за кадр: их в луче быть не должно — ни колец, ни ореолов. */
let arcs = [];
/** Отрезки линий за кадр: штриховой луч — это много `lineTo`, а не одна линия. */
let lineTos = [];

function makeCtx() {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (key === 'canvas') return canvasObj;
        if (key === 'measureText') return () => ({ width: 10 });
        if (key === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
        if (typeof key === 'symbol') return undefined;
        return (...args) => {
          const name = String(key);
          if (name === 'arc') arcs.push({ x: Number(args[0]), y: Number(args[1]), r: Number(args[2]) });
          if (name === 'lineTo') lineTos.push({ x: Number(args[0]), y: Number(args[1]) });
          if (name === 'createRadialGradient' || name === 'createLinearGradient' || name === 'createConicGradient') {
            return { addColorStop() {} };
          }
          if (name === 'createPattern') return {};
          return undefined;
        };
      },
      set() {
        return true;
      },
    }
  );
}

const canvasObj = {
  width: 1600,
  height: 900,
  style: {},
  getContext: () => makeCtx(),
  getBoundingClientRect: () => ({ width: 1600, height: 900, left: 0, top: 0 }),
  addEventListener() {},
  removeEventListener() {},
};

const makeCanvasStub = () => ({ width: 1, height: 1, style: {}, getContext: () => makeCtx() });

globalThis.window = { devicePixelRatio: 2, addEventListener() {}, removeEventListener() {} };
globalThis.document = { createElement: () => makeCanvasStub() };
/** Часы рендерера: подменяем, чтобы «кипение» штрихов было проверяемым. */
let fakeNow = 0;
globalThis.performance = { now: () => fakeNow };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.Image = class {
  set src(_value) {}
  addEventListener() {}
};

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-beam-'));

try {
  const esbuild = await import('esbuild');
  const bundle = path.join(dir, 'renderer.mjs');
  const entry = path.join(dir, 'entry.ts');
  const root = process.cwd();
  writeFileSync(
    entry,
    `export * from '${path.join(root, 'src/components/game/gameRenderer.ts')}';\n` +
      `export * as map from '${path.join(root, 'src/lib/gameMap.ts')}';\n`
  );
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    outfile: bundle,
    logLevel: 'error',
  });

  const { GameRenderer, map } = await import(pathToFileURL(bundle).href);

  const cell = map.GAME_ENTITY_TRIGGER_CELL;
  const target = { x: cell.x + 0.5, y: cell.y + 0.5 };
  const BEAM = map.GAME_ENTITY_BEAM_MS;
  const WAVE = map.GAME_ENTITY_WAVE_MS;

  /**
   * Кадр за мастера: сущность видна всегда, луч задаётся вручную.
   *
   * `nowMs` — часы рендерера; по умолчанию каждый кадр на такт позже, чтобы
   * штрихи «кипели» так же, как в игре.
   */
  function frame(since, nowMs) {
    fakeNow = nowMs === undefined ? fakeNow + 120 : nowMs;
    const renderer = new GameRenderer({
      canvas: canvasObj,
      isDm: true,
      selfPlayerId: null,
      onMove() {},
      onInteract() {},
    });
    renderer.resize?.();
    // Часы сервера фиксируем: иначе «since» плывёт от кадра к кадру и сравнить
    // два кадра на одном такте кипения нечем.
    renderer.serverNow = () => 10_000_000 + since;
    renderer.setPlayers([
      { key: 'p1', playerId: 1, cell, color: '#67e8f9', online: true, present: true, readyAt: 0, dim: 0 },
    ]);
    // Музыка боя и звуки тут ни к чему: только геометрия кадра.
    renderer.setEntity({
      message: null,
      // Часы сервера подделаны, значит и выстрел должен жить в них же.
      shot: { playerId: 1, at: target, shotAt: 10_000_000 },
    });
    // Рисуем ровно то, что вызвал рендерер: луч спрашиваем у него самого, а не
    // угадываем по линиям на полотне — на карте хватает и без луча света.
    const beams = [];
    const flares = [];
    const crests = [];
    let strokePoints = [];
    // Дуги, нарисованные лучом и его вспышкой: ловим их только внутри вызовов
    // луч-функций, чтобы не путать со створками и ковром на карте.
    let laserArcs = 0;
    const markArcs = (fn) => (...args) => {
      const before = arcs.length;
      const result = fn(...args);
      laserArcs += arcs.length - before;
      return result;
    };
    const beam = renderer.drawLaserBeam.bind(renderer);
    renderer.drawLaserBeam = markArcs((fromX, fromY, toX, toY, power, cellPx, width = 1) => {
      beams.push({ to: { x: toX, y: toY }, power, cell: cellPx, width });
      // Штрихи этого луча: сколько отрезков он успел провести и где.
      const mark = lineTos.length;
      const result = beam(fromX, fromY, toX, toY, power, cellPx, width);
      if (power > 0.01) strokePoints = strokePoints.concat(lineTos.slice(mark));
      return result;
    });
    const flare = renderer.drawLaserFlare.bind(renderer);
    renderer.drawLaserFlare = markArcs((x, y, power, cellPx) => {
      flares.push({ x, y, power, cell: cellPx });
      return flare(x, y, power, cellPx);
    });
    const crest = renderer.drawLaserCrest.bind(renderer);
    renderer.drawLaserCrest = markArcs((x, y, power, cellPx, spread = 1) => {
      crests.push({ x, y, power, cell: cellPx, spread });
      return crest(x, y, power, cellPx, spread);
    });
    arcs = [];
    lineTos = [];
    renderer.update?.(1 / 60, 1000);
    renderer.render(1000, 1000);

    const cellPx = renderer.cell * renderer.zoom;
    const eye = renderer.entityCenter();
    const from = { x: renderer.screenX(eye.x), y: renderer.screenY(eye.y) };
    const to = { x: renderer.screenX(target.x), y: renderer.screenY(target.y) };
    const full = Math.hypot(to.x - from.x, to.y - from.y);
    // Самый далёкий кончик луча — это и есть передний край света.
    let best = 0;
    let width = 0;
    let front = 0;
    for (const call of beams) {
      if (call.power <= 0.01) continue;
      const length = Math.hypot(call.to.x - from.x, call.to.y - from.y);
      if (length > best) best = length;
      // Передний край волны — самый толстый луч кадра.
      if (call.width > width) {
        width = call.width;
        front = length;
      }
    }
    const near = (item) => Math.hypot(item.x - to.x, item.y - to.y) < cellPx * 0.5;
    return {
      progress: full > 0 ? best / full : 0,
      front: full > 0 ? front / full : 0,
      width,
      cell: cellPx,
      flare: flares.some((f) => f.power > 0.02 && Math.hypot(f.x - to.x, f.y - to.y) < cellPx * 0.35),
      crest: crests.some((c) => c.power > 0.02),
      crestNearTarget: crests.some((c) => c.power > 0.02 && near(c)),
      /** Дуги, которые провёл сам луч: их не должно быть ни одной. */
      rings: laserArcs,
      /** Сколько отрезков провёл сам луч: штрих — это много линий. */
      strokes: strokePoints.length,
      points: strokePoints,
      strokeWidth: beams.filter((b) => b.power > 0.01).map((b) => b.width),
    };
  }

  /* ------------------------------------------------------------ первый такт */

  {
    const shot = frame(BEAM * 0.3);
    check('узкий луч идёт от глаза к кубику, а не бьёт сразу', shot.progress > 0.1 && shot.progress < 0.95, shot.progress.toFixed(2));
    check('луч собран из штрихов, а не из одной линии', shot.strokes > 20, shot.strokes);
    // Три нити по семь отрезков плюс искры — дуг в этом хозяйстве нет.
    check('в штриховом луче нет ни одной дуги', shot.rings === 0, shot.rings);
  }

  {
    // Штрихи «кипят»: через такт рисунок пересобирается, точки уезжают.
    const first = frame(BEAM * 0.45, 5000);
    const same = frame(BEAM * 0.45, 5000);
    const next = frame(BEAM * 0.45, 5000 + 70);
    const sig = (points) => points.map((pt) => `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`).join('|');
    check('в пределах такта штрих стоит на месте', sig(first.points) === sig(same.points));
    check('на следующем такте штрих кипит', sig(first.points) !== sig(next.points));
  }

  {
    const landed = frame(BEAM * 0.9);
    check('к концу первого такта луч уже в кубике', landed.progress > 0.95, landed.progress.toFixed(2));
    const thin = frame(BEAM * 0.9).width;
    check('тонкий луч остаётся тонким', thin < landed.cell * 0.1, thin.toFixed(1));
  }

  /* ------------------------------------------------------------ второй такт */

  {
    const early = frame(BEAM + WAVE * 0.2);
    const late = frame(BEAM + WAVE * 0.95);
    check('широкая волна бежит по лучу, а не появляется целиком', early.front < 0.85, early.front.toFixed(2));
    check('волна доходит до кубика к концу такта', late.front > 0.9, late.front.toFixed(2));
    check('волна толще тонкого луча', early.width > frame(BEAM * 0.9).width * 1.4, early.width.toFixed(1));
    check('передний край волны рвётся царапинами', early.crest, early.crest);
  }

  {
    // Ровно в этот момент сервер убивает кубик: впереди ещё догорание, и
    // смерть попадает в середину анимации, а не в её начало.
    const strike = frame(BEAM + WAVE);
    check('к приходу волны свет стоит на кубике', strike.progress > 0.98, strike.progress.toFixed(2));
    check('на кубике вспыхивает звёздочка штрихов', strike.flare);
    check('у кубика нет ни кольца, ни ореола', strike.rings === 0, strike.rings);
  }

  /* --------------------------------------------------------------- догорание */

  {
    const after = frame(BEAM + WAVE + 300);
    check('луч догорает после удара', after.progress > 0.9, after.progress.toFixed(2));
    const gone = frame(BEAM + WAVE + 1200);
    check('догорев, луч гаснет совсем', gone.progress < 0.05, gone.progress.toFixed(2));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length) {
  console.log(failures.map((name) => ` - ${name}`).join('\n'));
  process.exitCode = 1;
}
