/**
 * Обзор куба (вместо тумана войны).
 *
 * Запуск: node scripts/test-vision.mjs
 *
 * Проверяем на живом рендерере, а не на формулах: круг зрения едет вместе с
 * кубом, стены и закрытый барьер его не пропускают, памяти о пройденном нет
 * вовсе (ушёл — клетка снова чёрная), а после смерти обзор полторы секунды
 * стоит на месте удара и только потом возвращается к кубу.
 *
 * Телевизор, сущность и комета смерти рисуются **после** маски обзора — их
 * видно всегда, где бы ни стоял кубик.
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

/** Часы рендерера: смерть и туман живут на `performance.now`, его и подменяем. */
let clock = 10_000;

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
globalThis.performance = { now: () => clock };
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

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-vision-'));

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

  const player = (cell) => ({
    key: 'p1',
    playerId: 1,
    cell,
    color: '#67e8f9',
    online: true,
    present: true,
    readyAt: 0,
    dim: 0,
  });

  function makeRenderer(cell) {
    const renderer = new GameRenderer({
      canvas: canvasObj,
      isDm: false,
      selfPlayerId: 1,
      onMove() {},
      onInteract() {},
    });
    renderer.resize?.();
    renderer.setPlayers([player(cell)]);
    return renderer;
  }

  function frame(renderer, at = clock) {
    renderer.update?.(1 / 60, at);
    renderer.render(at, at);
  }

  /** Клетка в обзоре куба (1) или нет (0) — так видит её игрок. */
  const alpha = (renderer, x, y) => renderer.cellAlpha(x, y);

  const roomA = { x: 2, y: 2 };
  const roomB = { x: 11, y: 1 };

  {
    const renderer = makeRenderer(roomA);
    for (let i = 0; i < 30; i += 1) frame(renderer, clock + i * 16);

    check('обзор: своя клетка видна', alpha(renderer, roomA.x, roomA.y) === 1);
    check('обзор: соседняя клетка комнаты видна', alpha(renderer, 3, 3) === 1);
    check(
      'обзор: радиус — десять клеток',
      map.GAME_VISION_RADIUS === 10 && renderer.visibleCells.size > 0,
      renderer.visibleCells.size
    );
    check('обзор: за закрытым барьером не видно', alpha(renderer, 8, 2) === 0);
    check('обзор: чужая комната не просвечивает', alpha(renderer, roomB.x, roomB.y) === 0);
    check(
      'обзор: в круге зрения есть клетки, но не вся карта',
      renderer.visibleCells.size > 4 && renderer.visibleCells.size < 200,
      renderer.visibleCells.size
    );

    // Кубик ушёл в другую комнату: обзор едет за ним, а прежняя комната
    // гаснет целиком — памяти о пройденном больше нет.
    renderer.setPlayers([player(roomB)]);
    frame(renderer);
    check('обзор едет за кубом: новая комната видна', alpha(renderer, roomB.x, roomB.y) === 1);
    check('памяти нет: прежняя комната снова чёрная', alpha(renderer, roomA.x, roomA.y) === 0);
    check(
      'памяти нет: ни одной «бледной» клетки',
      Array.from(renderer.visibleCells).every((key) => {
        const [x, y] = key.split(':').map(Number);
        return alpha(renderer, x, y) === 1;
      })
    );
  }

  /* ------------------------------------------------- обзор и смерть куба */

  {
    clock = 20_000;
    const respawn = { x: 0, y: 1 };
    const spot = { x: 4, y: 4 };
    const renderer = makeRenderer(spot);
    for (let i = 0; i < 30; i += 1) frame(renderer, clock + i * 16);
    check(
      'перед смертью обзор стоит на кубе',
      Math.abs(renderer.visionCenter.x - (spot.x + 0.5)) < 0.01,
      JSON.stringify(renderer.visionCenter)
    );

    // Разряд мастера: кубик погибает на месте и встаёт на спавн.
    renderer.triggerShatter({
      playerId: 1,
      color: '#67e8f9',
      at: { x: spot.x + 0.5, y: spot.y + 0.5 },
      respawn,
      kind: 'lightning',
      serverNow: clock,
    });
    renderer.setPlayers([player(respawn)]);
    frame(renderer, clock + 100);

    check(
      'смерть: обзор не убежал за кубом, а остался на месте удара',
      Math.abs(renderer.visionCenter.x - (spot.x + 0.5)) < 0.01 &&
        Math.abs(renderer.visionCenter.x - (respawn.x + 0.5)) > 0.5,
      JSON.stringify(renderer.visionCenter)
    );
    check('смерть: клетка удара ещё видна', alpha(renderer, spot.x, spot.y) === 1);

    // Полторы секунды — и обзор закрепляется за кубом на точке возрождения.
    clock += 1_400;
    frame(renderer, clock);
    check(
      'смерть: полторы секунды обзор ещё на месте удара',
      Math.abs(renderer.visionCenter.x - (spot.x + 0.5)) < 0.01,
      JSON.stringify(renderer.visionCenter)
    );

    clock += 300;
    frame(renderer, clock);
    check(
      'смерть: дальше обзор возвращается к кубу',
      alpha(renderer, respawn.x, respawn.y) === 1 &&
        Math.abs(renderer.visionCenter.x - (respawn.x + 0.5)) < 0.01,
      JSON.stringify(renderer.visionCenter)
    );
    check(
      'смерть: свет больше не считается от точки удара',
      !String(renderer.fogKey).startsWith('d:'),
      renderer.fogKey
    );
  }

  /* ---------------------------------- что видно всегда, а что по обзору */

  {
    clock = 30_000;
    const renderer = makeRenderer(roomA);
    for (let i = 0; i < 30; i += 1) frame(renderer, clock + i * 16);

    // Порядок слоёв важнее формул: всё, что нарисовано после маски обзора,
    // видно всегда — телевизор, сущность, комета смерти и их тексты.
    const order = [];
    for (const name of [
      'drawFog',
      'drawPlates',
      'drawRadio',
      'drawLockPad',
      'shadeFurniture',
      'drawFurnitureMarks',
      'drawComets',
      'drawTv',
      'drawTvMessage',
      'drawEntity',
      'drawEntityText',
    ]) {
      const original = renderer[name].bind(renderer);
      renderer[name] = (...args) => {
        order.push(name);
        return original(...args);
      };
    }
    frame(renderer);

    const at = (name) => order.indexOf(name);
    check('обзор: маска рисуется до всего, что видно всегда', at('drawFog') >= 0, order.join(' → '));
    check(
      'комета смерти видна всегда — она поверх обзора',
      at('drawComets') > at('drawFog'),
      order.join(' → ')
    );
    check('телевизор виден всегда — он поверх обзора', at('drawTv') > at('drawFog'), order.join(' → '));
    check('сущность видна всегда — она поверх обзора', at('drawEntity') > at('drawFog'), order.join(' → '));
    check(
      'их тексты тоже поверх обзора',
      at('drawTvMessage') > at('drawFog') && at('drawEntityText') > at('drawFog'),
      order.join(' → ')
    );
    check(
      'плиты — наоборот, под обзором: их видно только в круге зрения',
      at('drawPlates') >= 0 && at('drawPlates') < at('drawFog'),
      order.join(' → ')
    );
    check(
      'мебель снова уходит в тьму обзора — виден только её видимый кусок',
      at('shadeFurniture') > at('drawRadio') && at('shadeFurniture') > at('drawLockPad'),
      order.join(' → ')
    );
    check(
      '…а знак «?» остаётся поверх тьмы',
      at('drawFurnitureMarks') > at('shadeFurniture'),
      order.join(' → ')
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length) {
  console.log(failures.map((name) => ` - ${name}`).join('\n'));
  process.exitCode = 1;
}
