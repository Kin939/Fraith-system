/**
 * Рукописный текст НПС и голые реплики игроков.
 *
 * Запуск: node scripts/test-npc-text.mjs
 *
 * Проверяем на живом рендерере, а не на константах: кадр считается за мастера
 * (он видит и сущность, и телевизор), а контекст записывает, каким шрифтом и в
 * каком порядке рисовались буквы.
 *
 * Правила, которые держим:
 *   • сущность, телевизор и надпись «Доступ / заблокирован» пишутся рукописной
 *     гарнитурой (Neucha) — как штрихи кокона, а не машинным Inter;
 *   • у реплики игрока шрифт остаётся прежним (Inter), но никакой плашки,
 *     обводки и полоски сверху нет — только буквы его цвета и тень;
 *   • рукописный шрифт не протекает в интерфейс карты (замок, радио, «?»).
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

/* ------------------------------------------------------ записывающий контекст */

/** Всё, что контекст сделал за кадр: имя вызова, аргументы и состояние. */
let ops = [];
let state = { font: '', fillStyle: '', strokeStyle: '', globalAlpha: 1, shadowBlur: 0, textAlign: 'start' };

/** Кегль из строки шрифта — чтобы мерить текст без настоящего канваса. */
const fontPx = () => {
  const found = /(\d+(?:\.\d+)?)px/.exec(state.font);
  return found ? Number(found[1]) : 12;
};

function makeCtx() {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (key === 'canvas') return canvasObj;
        if (key === 'measureText') {
          return (text) => ({ width: String(text).length * fontPx() * 0.52 });
        }
        if (key === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
        if (typeof key === 'symbol') return undefined;
        return (...args) => {
          const name = String(key);
          if (name === 'createRadialGradient' || name === 'createLinearGradient' || name === 'createConicGradient') {
            return { addColorStop() {} };
          }
          if (name === 'createPattern') return {};
          if (name !== 'measureText') {
            ops.push({ name, args, ...state, owner: null });
          }
          return undefined;
        };
      },
      set(_target, key, value) {
        const name = String(key);
        if (name in state) state[name] = value;
        if (name === 'font') state.font = String(value);
        if (name === 'fillStyle') state.fillStyle = String(value);
        if (name === 'strokeStyle') state.strokeStyle = String(value);
        if (name === 'globalAlpha') state.globalAlpha = Number(value);
        if (name === 'shadowBlur') state.shadowBlur = Number(value);
        if (name === 'textAlign') state.textAlign = String(value);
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

let fakeNow = 0;
globalThis.window = { devicePixelRatio: 2, addEventListener() {}, removeEventListener() {} };
globalThis.document = { createElement: () => makeCanvasStub() };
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

/* --------------------------------------------------------------------- кадры */

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-npc-text-'));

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

  const NOW = 5_000_000;
  const cell = map.GAME_ENTITY_TRIGGER_CELL;
  const target = { x: cell.x + 0.5, y: cell.y + 0.5 };

  /**
   * Кадр за мастера: часы сервера подделаны, чтобы все надписи жили в одном
   * времени, а тайминги печати были предсказуемы.
   */
  function makeRenderer() {
    fakeNow = NOW;
    const renderer = new GameRenderer({
      canvas: canvasObj,
      isDm: true,
      selfPlayerId: null,
      onMove() {},
      onInteract() {},
    });
    renderer.resize?.();
    renderer.serverNow = () => NOW;
    renderer.setPlayers([
      { key: 'p1', playerId: 1, cell, color: '#67e8f9', online: true, present: true, readyAt: 0, dim: 0 },
    ]);
    return renderer;
  }

  /** Помечаем вызовы конкретного метода: чей это текст — видно по `owner`. */
  function tag(renderer, name) {
    const fn = renderer[name].bind(renderer);
    renderer[name] = (...args) => {
      const from = ops.length;
      const result = fn(...args);
      for (let i = from; i < ops.length; i += 1) ops[i].owner = name;
      return result;
    };
    return renderer;
  }

  function frame(renderer, nowMs = NOW) {
    fakeNow = nowMs;
    ops = [];
    renderer.update?.(1 / 60, nowMs);
    renderer.render(nowMs / 1000, nowMs);
    return ops;
  }

  const texts = (records, owner) =>
    records.filter((op) => op.owner === owner && op.name === 'fillText');

  /* ---------------------------------------------------------- реплика сущности */

  {
    const renderer = makeRenderer();
    tag(renderer, 'drawEntityText');
    renderer.setEntity({
      message: {
        id: 1,
        text: 'Сгиньте смертные, я не чувствую в вас божественности',
        startedAt: NOW - 4_000,
        expiresAt: NOW + 4_000,
        stage: 1,
      },
      shot: null,
    });
    const records = frame(renderer);
    const entityChars = texts(records, 'drawEntityText');
    check('сущность говорит буквами, а не одной строкой', entityChars.length > 8, entityChars.length);
    check(
      'реплика сущности — рукописной гарнитурой',
      entityChars.length > 0 && entityChars.every((op) => /Neucha/.test(op.font)),
      entityChars[0]?.font
    );
    check(
      'рукописный текст просим обычным начертанием, без синтетического жира',
      entityChars.length > 0 && entityChars.every((op) => /^400 /.test(op.font)),
      entityChars[0]?.font
    );
    check(
      'буквы сущности по-прежнему красные и с дрожью',
      entityChars.every((op) => op.fillStyle === '#ff4a4a') &&
        entityChars.every((op) => op.shadowBlur > 0)
    );
  }

  /* --------------------------------------------------------- реплика телевизора */

  {
    const renderer = makeRenderer();
    tag(renderer, 'drawTvMessage');
    renderer.setTv({
      phase: 'on',
      phaseAt: NOW,
      emotion: 'neutral',
      look: { x: 0, y: 0 },
      message: {
        id: 7,
        runs: [{ text: 'Я вижу тебя', color: '#e9f4ff' }],
        chars: 12,
        startedAt: NOW - 3_000,
        expiresAt: NOW + 3_000,
        emotion: 'neutral',
      },
      transitionMs: 0,
      at: { ...map.GAME_TV_CENTER },
      move: null,
    });
    // Просыпание считаем завершённым: проверяем шрифт, а не анимацию.
    renderer.tvAwake = 1;
    const records = frame(renderer);
    const tvChars = texts(records, 'drawTvMessage');
    check('телевизор печатает сообщение по букве', tvChars.length > 5, tvChars.length);
    check(
      'реплика телевизора — той же рукописной гарнитурой',
      tvChars.length > 0 && tvChars.every((op) => /Neucha/.test(op.font)),
      tvChars[0]?.font
    );
  }

  /* ------------------------------------------------ надпись на стекле барьера */

  {
    const renderer = makeRenderer();
    tag(renderer, 'drawDeathLabels');
    renderer.triggerShatter({
      playerId: 1,
      kind: 'barrier',
      at: { x: 3.5, y: 1.5 },
      respawn: cell,
      color: '#e9f4ff',
    });
    // Надпись включается не сразу: ищем кадр, где она уже печатается.
    let labelChars = [];
    for (let step = 1; step <= 8 && labelChars.length === 0; step += 1) {
      const records = frame(renderer, NOW + step * 200);
      labelChars = texts(records, 'drawDeathLabels');
    }
    check('надпись «Доступ / заблокирован» появляется у барьера', labelChars.length > 0, labelChars.length);
    check(
      'надпись на стекле — тем же рукописным шрифтом',
      labelChars.length > 0 && labelChars.every((op) => /Neucha/.test(op.font)),
      labelChars[0]?.font
    );
    check(
      'надпись на стекле осталась красной',
      labelChars.length > 0 && labelChars.every((op) => /255,\s*104,\s*110/.test(op.fillStyle)),
      labelChars[0]?.fillStyle
    );
  }

  /* ------------------------------------------------------- реплика игрока */

  {
    const renderer = makeRenderer();
    tag(renderer, 'drawChats');
    renderer.pushChat({
      id: 3,
      playerId: 1,
      color: '#67e8f9',
      runs: [{ text: 'тут дверь не открывается', color: '#67e8f9' }],
      chars: 23,
      cell,
      startedAt: NOW - 200,
      expiresAt: NOW + 3_000,
    });
    const records = frame(renderer);
    const chatOps = records.filter((op) => op.owner === 'drawChats');
    const chatChars = texts(records, 'drawChats');
    check('реплика игрока видна над кубиком', chatChars.length > 0, chatChars.length);
    check(
      'у игрока шрифт не менялся',
      chatChars.length > 0 && chatChars.every((op) => /Inter/.test(op.font) && !/Neucha/.test(op.font)),
      chatChars[0]?.font
    );
    check(
      'рамки нет: ни плашки, ни обводки, ни полоски сверху',
      chatOps.every((op) => op.name === 'fillText' || op.name === 'save' || op.name === 'restore'),
      chatOps.map((op) => op.name).join(',')
    );
    check(
      'буквы игрока — его цвета и с тенью для читаемости',
      chatChars.some((op) => op.fillStyle === '#67e8f9') && chatChars.every((op) => op.shadowBlur > 0)
    );
  }

  /* --------------------------------------- рукописный шрифт не утёк в интерфейс */

  {
    const renderer = makeRenderer();
    // Помечаем «рукописные» методы, иначе их же буквы попадут в «остальные».
    tag(renderer, 'drawEntityText');
    tag(renderer, 'drawTvMessage');
    tag(renderer, 'drawDeathLabels');
    renderer.setEntity({
      message: {
        id: 2,
        text: 'Сгиньте',
        startedAt: NOW - 2_000,
        expiresAt: NOW + 4_000,
        stage: 1,
      },
      shot: null,
    });
    renderer.pushChat({
      id: 4,
      playerId: 1,
      color: '#67e8f9',
      runs: [{ text: 'эй', color: '#67e8f9' }],
      chars: 2,
      cell,
      startedAt: NOW - 200,
      expiresAt: NOW + 3_000,
    });
    const records = frame(renderer);
    const npc = new Set(['drawEntityText', 'drawTvMessage', 'drawDeathLabels']);
    const others = records.filter((op) => op.name === 'fillText' && !npc.has(op.owner));
    check(
      'рукописный шрифт не протёк в остальные надписи карты',
      others.every((op) => !/Neucha/.test(op.font)),
      others.filter((op) => /Neucha/.test(op.font)).map((op) => op.font)[0]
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
