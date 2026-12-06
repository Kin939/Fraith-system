/**
 * «?» вместо стрелки у мебели.
 *
 * Запуск: node scripts/test-furniture-arrows.mjs
 *
 * Проверяем на живом рендерере (`gameRenderer.ts`), а не на формулах: кубик
 * стоит рядом с радио и рядом с панелью замка, кадр считается на «считающем»
 * 2D-контексте, после чего смотрим, какие стрелки реально нарисованы и что
 * делает клик по ним. Главное: шаг в мебель — не шаг, а открытие интерфейса,
 * и кубик при этом не двигается.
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

/** Тексты, нарисованные за кадр: по ним видно, что именно попало на полотно. */
let texts = [];
const bump = new Map();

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
          bump.set(name, (bump.get(name) ?? 0) + 1);
          // Заливка и обводка одного знака — два вызова, поэтому различаем их:
          // «?» считается по заливке, обводка только утолщает глиф.
          if (name === 'fillText' || name === 'strokeText') {
            texts.push({ call: name, text: String(args[0]) });
          }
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

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-furn-'));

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

  const radio = map.GAME_RADIO_CELL;
  const pad = map.GAME_LOCK_PAD_CELL;

  /** Свободная клетка рядом с радио, откуда кубик может его тронуть. */
  const radioSpots = [
    { x: radio.x - 1, y: radio.y },
    { x: radio.x + 1, y: radio.y },
    { x: radio.x, y: radio.y + 1 },
  ].filter((cell) => map.GAME_DIRS.some(({ dx, dy }) => {
    const to = { x: cell.x + dx, y: cell.y + dy };
    return map.isRadioCell(to.x, to.y) && map.isNearRadio(cell);
  }));

  /** Клетка туннеля, с которой достаётся панель замка. */
  const padSpots = [];
  for (let x = pad.x - 2; x <= pad.x + 2; x += 1) {
    for (let y = pad.y - 2; y <= pad.y + 2; y += 1) {
      if (!map.isNearLockPad({ x, y })) continue;
      const touches = map.GAME_DIRS.some(
        ({ dx, dy }) => x + dx === pad.x && y + dy === pad.y
      );
      if (touches) padSpots.push({ x, y });
    }
  }

  check('у радио есть клетка, с которой его трогают', radioSpots.length > 0, JSON.stringify(radioSpots));
  check('у панели замка есть клетка туннеля, с которой её трогают', padSpots.length > 0, JSON.stringify(padSpots));

  /** Кадр с одним кубиком; возвращает его стрелки и нарисованные знаки. */
  function frame({ cell, isDm = false, playerId = 1, dim = 0, online = true }) {
    const actions = { moves: [], interacts: [] };
    const renderer = new GameRenderer({
      canvas: canvasObj,
      isDm,
      selfPlayerId: isDm ? null : playerId,
      onMove: (moveDir, cube) => actions.moves.push([moveDir, cube ?? null]),
      onInteract: (what, cube) => actions.interacts.push([what, cube]),
    });
    renderer.setPlayers([
      {
        key: `p${playerId}`,
        playerId,
        cell,
        color: '#67e8f9',
        online,
        present: online,
        readyAt: 0,
        dim,
      },
    ]);
    let drawn = [];
    for (let i = 0; i < 120; i += 1) {
      // Тексты считаем за один кадр, а не за все сто двадцать: иначе «?»
      // накопится сто раз и сравнение с числом «?» на карте потеряет смысл.
      texts = [];
      renderer.update?.(1 / 60, 1000 + i * 16);
      renderer.render(1000 + i * 0.016, 1000 + i * 16);
      drawn = texts;
    }
    texts = [];
    return { renderer, actions, drawn, hits: renderer.arrowHits.filter((hit) => hit.playerId === playerId) };
  }

  /** Клик ровно по знаку: так же, как это делает игрок мышью. */
  function click(renderer, hit) {
    renderer.handlePointerDown({ clientX: hit.x, clientY: hit.y, preventDefault() {} });
  }

  const dirName = (dx, dy) => (dy === -1 ? 'n' : dy === 1 ? 's' : dx === 1 ? 'e' : 'w');
  const dirOf = (from, to) => {
    for (const { dir: name, dx, dy } of map.GAME_DIRS) {
      if (from.x + dx === to.x && from.y + dy === to.y) return name;
    }
    return null;
  };

  /* --------------------------------------------------------------- радио */

  for (const spot of radioSpots.slice(0, 1)) {
    const { renderer, actions, drawn, hits } = frame({ cell: spot });
    const expected = dirOf(spot, radio);
    const marks = hits.filter((hit) => hit.furniture === 'radio');
    const plain = hits.filter((hit) => hit.dir === expected && !hit.furniture);

    check(
      `игрок у радио (${spot.x};${spot.y}): вместо стрелки «${expected}» — «?»`,
      marks.length === 1 && marks[0].dir === expected && plain.length === 0,
      hits.map((hit) => `${hit.dir}:${hit.furniture ?? '-'}`).join(' ')
    );
    const filled = drawn.filter((entry) => entry.call === 'fillText' && entry.text === '?');
    check('«?» нарисован в кадре', filled.length > 0);
    check(
      'нарисованных «?» ровно столько, сколько «?» у мебели',
      filled.length === hits.filter((hit) => hit.furniture).length
    );
    check('у «?» поле клика больше, чем у стрелки', marks[0] && marks[0].radius > 20, marks[0]?.radius);

    click(renderer, marks[0]);
    check('клик по «?» у радио открывает интерфейс', JSON.stringify(actions.interacts) === JSON.stringify([['radio', 1]]));
    check('…и не двигает кубик', actions.moves.length === 0, JSON.stringify(actions.moves));

    // Стрелка в другую сторону по-прежнему шагает.
    const arrow = hits.find((hit) => !hit.furniture && hit.dir !== expected);
    if (arrow) {
      click(renderer, arrow);
      check('обычная стрелка там же всё ещё шагает', actions.moves.length === 1 && actions.moves[0][0] === arrow.dir);
    }
  }

  /* --------------------------------------------------------- панель замка */

  for (const spot of padSpots.slice(0, 1)) {
    const { renderer, actions, hits } = frame({ cell: spot, isDm: true });
    const expected = dirOf(spot, pad);
    const marks = hits.filter((hit) => hit.furniture === 'lock');
    const plain = hits.filter((hit) => hit.dir === expected && !hit.furniture);

    check(
      `мастер у панели (${spot.x};${spot.y}): вместо стрелки «${expected}» — «?»`,
      marks.length === 1 && marks[0].dir === expected && plain.length === 0,
      hits.map((hit) => `${hit.dir}:${hit.furniture ?? '-'}`).join(' ')
    );

    click(renderer, marks[0]);
    check('клик мастера по «?» у панели открывает её за этого кубика', JSON.stringify(actions.interacts) === JSON.stringify([['lock', 1]]));
    check('…и не двигает кубик', actions.moves.length === 0, JSON.stringify(actions.moves));

    // Мастер должен видеть «?» и у погасшего куба.
    const dimFrame = frame({ cell: spot, isDm: true, dim: 1, online: false });
    check(
      'у погасшего куба мастер тоже видит «?»',
      dimFrame.hits.some((hit) => hit.furniture === 'lock')
    );
    dimFrame.renderer.handlePointerDown({
      clientX: dimFrame.hits.find((hit) => hit.furniture === 'lock').x,
      clientY: dimFrame.hits.find((hit) => hit.furniture === 'lock').y,
      preventDefault() {},
    });
    check(
      'у погасшего куба «?» тоже открывает панель',
      JSON.stringify(dimFrame.actions.interacts) === JSON.stringify([['lock', 1]])
    );
  }

  /* ---------------------------------------------- клавиатура и обычный шаг */

  const keyboardSpot = radioSpots[0];
  if (keyboardSpot) {
    const { renderer, actions, hits } = frame({ cell: keyboardSpot });
    const mark = hits.find((hit) => hit.furniture === 'radio');
    renderer.press(mark.dir);
    check(
      'клавиша в сторону «?» открывает радио, а не шагает',
      JSON.stringify(actions.interacts) === JSON.stringify([['radio', 1]]) && actions.moves.length === 0
    );
  }

  // Обычная клетка без мебели: все четыре стрелки на месте, «?» нет вовсе.
  const plainCell = { x: 4, y: 3 };
  const plain = frame({ cell: plainCell });
  check(
    'в обычной комнате «?» нет',
    plain.hits.every((hit) => !hit.furniture) &&
      plain.drawn.filter((entry) => entry.text === '?').length === 0
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length) {
  console.log(failures.map((name) => ` - ${name}`).join('\n'));
  process.exitCode = 1;
}
