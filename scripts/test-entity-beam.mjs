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

/** Дуги за кадр: по ним видно ореол на кубике. */
let arcs = [];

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
globalThis.performance = globalThis.performance ?? { now: () => 0 };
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

  /** Кадр за мастера: сущность видна всегда, луч задаётся вручную. */
  function frame(since) {
    const renderer = new GameRenderer({
      canvas: canvasObj,
      isDm: true,
      selfPlayerId: null,
      onMove() {},
      onInteract() {},
    });
    renderer.resize?.();
    renderer.setPlayers([
      { key: 'p1', playerId: 1, cell, color: '#67e8f9', online: true, present: true, readyAt: 0, dim: 0 },
    ]);
    // Музыка боя и звуки тут ни к чему: только геометрия кадра.
    renderer.setEntity({
      message: null,
      shot: { playerId: 1, at: target, shotAt: Date.now() - since },
    });
    // Рисуем ровно то, что вызвал рендерер: луч спрашиваем у него самого, а не
    // угадываем по линиям на полотне — на карте хватает и без луча света.
    const beams = [];
    const beam = renderer.drawLaserBeam.bind(renderer);
    renderer.drawLaserBeam = (fromX, fromY, toX, toY, power, cellPx, width = 1) => {
      beams.push({ to: { x: toX, y: toY }, power, cell: cellPx, width });
      return beam(fromX, fromY, toX, toY, power, cellPx, width);
    };
    arcs = [];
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
    return {
      progress: full > 0 ? best / full : 0,
      front: full > 0 ? front / full : 0,
      width,
      cell: cellPx,
      flare: arcs.some((arc) => Math.hypot(arc.x - to.x, arc.y - to.y) < cellPx * 0.35 && arc.r > 6),
    };
  }

  /* ------------------------------------------------------------ первый такт */

  {
    const shot = frame(BEAM * 0.3);
    check('узкий луч идёт от глаза к кубику, а не бьёт сразу', shot.progress > 0.1 && shot.progress < 0.95, shot.progress.toFixed(2));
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
  }

  {
    // Ровно в этот момент сервер убивает кубик: впереди ещё догорание, и
    // смерть попадает в середину анимации, а не в её начало.
    const strike = frame(BEAM + WAVE);
    check('к приходу волны свет стоит на кубике', strike.progress > 0.98, strike.progress.toFixed(2));
    check('на кубике вспыхивает ореол', strike.flare);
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
