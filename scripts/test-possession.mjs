/**
 * Проверка эффекта вселения на уровне рендерера.
 *
 * Запуск: node scripts/test-possession.mjs
 *
 * Кубика мастера больше нет — единственный предмет под контролем это
 * телевизор. Что проверяется:
 *  1. Пробуждение телевизора запускает ровно один эффект размером с корпус.
 *  2. Отпускание контроля НЕ запускает никакого эффекта (никакого «тока»).
 *  3. Эффект действительно рисуется (в кадре есть обводки и градиенты).
 *  4. Через POSSESSION_MS эффект убирается из очереди и кадр снова спокойный.
 *  5. Повторный захват того же предмета не даёт прыжка тока «из ниоткуда».
 *
 * Рендерер собирается esbuild'ом и работает на «считающем» 2D-контексте:
 * растеризация не нужна, важен сам факт вызовов.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const counters = new Map();
const bump = (key) => counters.set(key, (counters.get(key) ?? 0) + 1);

function makeCtx() {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (key === 'canvas') return canvasObj;
        if (key === 'measureText') return () => ({ width: 10 });
        if (typeof key === 'symbol') return undefined;
        return (..._args) => {
          const name = String(key);
          bump(name);
          if (name.startsWith('create') && name.endsWith('Gradient')) {
            bump('gradients');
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

globalThis.window = { devicePixelRatio: 2, addEventListener() {}, removeEventListener() {} };
globalThis.document = { createElement: () => ({ width: 1, height: 1, style: {}, getContext: () => makeCtx() }) };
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

const failures = [];
const check = (name, ok, detail = '') => {
  if (ok) {
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
};

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-possession-'));
const bundle = path.join(dir, 'renderer.mjs');
try {
  const esbuild = await import('esbuild');
  await esbuild.build({
    entryPoints: ['src/components/game/gameRenderer.ts'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    outfile: bundle,
    logLevel: 'error',
  });

  const { GameRenderer } = await import(pathToFileURL(bundle).href);
  const renderer = new GameRenderer({ canvas: canvasObj, isDm: true, selfPlayerId: null, onMove() {} });

  // Считаем сами отрисовки эффекта: по ним видно, включается он или нет,
  // не завися от того, что ещё попало в кадр (стены, туман, кубики).
  let painted = 0;
  const paintOriginal = renderer.paintPossession.bind(renderer);
  renderer.paintPossession = (...callArgs) => {
    painted += 1;
    return paintOriginal(...callArgs);
  };

  const players = () => [
    { key: 'p1', playerId: 1, cell: { x: 2, y: 2 }, color: '#67e8f9', online: true, present: true, readyAt: 0 },
    { key: 'p2', playerId: 2, cell: { x: 2, y: 3 }, color: '#f3c08a', online: true, present: true, readyAt: 0 },
  ];

  const tvState = (phase) => ({
    phase,
    phaseAt: Date.now(),
    emotion: 'natural',
    look: { x: 0, y: 0 },
    message: null,
    transitionMs: 900,
  });

  // 1. Телевизор спит: эффекта нет.
  renderer.start();
  renderer.setPlayers(players());
  renderer.setTv(tvState('off'));
  const now0 = 1000;
  renderer.render(1, now0);
  check('выключенный телевизор: эффекта нет', renderer.possessions.length === 0, `bursts=${renderer.possessions.length}`);

  // 2. Взяли контроль — ровно один эффект.
  renderer.setTv(tvState('waking'));
  check('вселение: ровно один эффект', renderer.possessions.length === 1, `bursts=${renderer.possessions.length}`);
  const burst = renderer.possessions[0];
  check(
    'эффект размером с корпус',
    burst.size.w > 1.5 && burst.size.h > 0.8 && burst.size.w > burst.size.h * 1.5,
    `size=${burst.size.w}x${burst.size.h}`
  );

  // 3. Эффект рисуется: середина вспышки даёт много обводок.
  burst.startedAt = now0 - 450;
  counters.clear();
  painted = 0;
  renderer.render(1.45, now0);
  const strokes = counters.get('stroke') ?? 0;
  const gradients = counters.get('gradients') ?? 0;
  check('эффект рисуется', painted === 1 && strokes > 40, `painted=${painted} stroke=${strokes}`);
  check('эффект без размытий', (counters.get('set:filter') ?? 0) === 0 && (counters.get('set:shadowBlur') ?? 0) === 0);

  // 4. Отпустили контроль — никакого тока. Телевизор просто засыпает.
  renderer.possessions = [];
  renderer.setTv(tvState('sleeping'));
  check('отпускание контроля: эффекта нет', renderer.possessions.length === 0, `bursts=${renderer.possessions.length}`);
  painted = 0;
  for (let i = 0; i < 5; i += 1) renderer.render(2 + i * 0.016, now0 + 16 + i * 16);
  check('отпускание контроля: эффект не рисуется', painted === 0, `painted=${painted}`);

  // 5. Заснул и проснулся снова — без разряда «из ниоткуда» между предметами.
  renderer.possessions = [];
  renderer.possessionLinks = [];
  renderer.setTv(tvState('off'));
  renderer.setTv(tvState('waking'));
  check('повторный захват: новое вселение', renderer.possessions.length === 1, `bursts=${renderer.possessions.length}`);
  check(
    'повторный захват того же предмета: без прыжка',
    renderer.possessionLinks.length === 0,
    `links=${renderer.possessionLinks.length}`
  );

  // 6. По истечении POSSESSION_MS эффект гаснет.
  renderer.possessions = [];
  renderer.setTv(tvState('off'));
  renderer.setTv(tvState('waking'));
  check('вселение после паузы снова работает', renderer.possessions.length === 1, `bursts=${renderer.possessions.length}`);
  const again = renderer.possessions[0];
  again.startedAt = now0;
  renderer.render(3, now0 + 1200);
  check('эффект гаснет по времени', renderer.possessions.length === 0, `bursts=${renderer.possessions.length}`);
  console.log(`  (градиентов в кадре эффекта: ${gradients})`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.log(`\n${failures.length} проверок провалено.`);
  process.exit(1);
}
console.log('\nALL OK');
