/**
 * Бюджет кадра игрового полотна.
 *
 * Запуск: node scripts/perf-render.mjs [--frames 60] [--json]
 *
 * Рендерер комнаты (`src/components/game/gameRenderer.ts`) собирается esbuild'ом
 * и прогоняется на «считающем» 2D-контексте: растеризация не нужна — важны
 * сами вызовы. Полноэкранное размытие, тени (`shadowBlur`) и градиенты на
 * каждую клетку — это то, что съедает кадр на слабых устройствах, и именно они
 * проверяются бюджетом. Скрипт падает (exit 1), если бюджет нарушен.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const asJson = args.includes('--json');
/**
 * `--effect` меряет кадр в момент вспышки вселения: там больше всего света —
 * молнии, ударные волны, каустика. Это транзиентное состояние (1.1 с), поэтому
 * у него свой бюджет: дороже спокойного кадра, но всё равно без размытий.
 */
const effectMode = args.includes('--effect');
/**
 * `--tv` меряет кадр глазами мастера, когда на экране телевизор: у него своя
 * цена — штриховая сцена глаз (печётся один раз) и зрачки, которые рисуются
 * каждый кадр. Без этого режима регрессия ТВ проходила бы мимо бюджета:
 * в кадре игрока корпус обычно за краем экрана.
 */
const tvMode = args.includes('--tv');
const framesArg = args.indexOf('--frames');
const FRAMES = framesArg >= 0 ? Number(args[framesArg + 1]) || 60 : 60;

/** Потолки на кадр. Ниже — лучше; выше — регрессия, которую видно на телефоне. */
const BUDGET = {
  // Полноэкранных размытий в кадре быть не должно вовсе: маска кэшируется,
  // а «блум» вспышки собирается масштабированием, а не фильтром.
  filter: 0,
  // Обводок: сетка собирается в корзины, а не в 80 отдельных линий.
  stroke: 40,
  // Теней Canvas2D: остаются только там, где без них теряется смысл.
  shadowBlur: 60,
  // Градиенты создаются, но не по одному на клетку.
  gradients: 30,
  drawImage: 12,
};

/** Бюджет кадра во время вспышки вселения: света много, но он в маленьком квадрате. */
const EFFECT_BUDGET = {
  filter: 0,
  stroke: 150,
  shadowBlur: 20,
  gradients: 24,
  drawImage: 8,
};

/** Потолки для кадра с телевизором: к кадру мастера добавляются зрачки. */
const TV_BUDGET = {
  filter: 0,
  stroke: 80,
  shadowBlur: 60,
  gradients: 44,
  drawImage: 10,
};

const counters = new Map();
const bump = (key, by = 1) => counters.set(key, (counters.get(key) ?? 0) + by);

function makeCtx() {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (key === 'canvas') return canvasObj;
        if (key === 'measureText') return () => ({ width: 10 });
        if (key === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
        if (typeof key === 'symbol') return undefined;
        return (...callArgs) => {
          const name = String(key);
          bump(name);
          if (name === 'roundRect') return undefined;
          if (name === 'createRadialGradient' || name === 'createLinearGradient' || name === 'createConicGradient') {
            bump('gradients');
            return { addColorStop() {} };
          }
          if (name === 'createPattern') return {};
          return undefined;
        };
      },
      set(_target, key, value) {
        const name = String(key);
        bump(`set:${name}`);
        if (name === 'filter' && value !== 'none') bump('filter');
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

function makeCanvasStub() {
  return { width: 1, height: 1, style: {}, getContext: () => makeCtx() };
}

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

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-perf-'));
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

  const renderer = new GameRenderer({
    canvas: canvasObj,
    // Мастер видит всю комнату: только так телевизор попадает в кадр.
    isDm: tvMode,
    selfPlayerId: 1,
    onMove() {},
  });

  // Три кубика, реплика, разряды вселения и пробуждённый телевизор — то есть
  // самый насыщенный кадр, а не пустая комната.
  renderer.setPlayers([
    { key: 'p1', playerId: 1, cell: { x: tvMode ? 9 : 2, y: tvMode ? 0 : 2 }, color: '#67e8f9', online: true, present: true, readyAt: 0 },
    { key: 'p2', playerId: 2, cell: { x: tvMode ? 10 : 1, y: tvMode ? 0 : 2 }, color: '#fca5a5', online: true, present: true, readyAt: 0 },
    { key: 'p3', playerId: 3, cell: { x: 3, y: 2 }, color: '#a7f3d0', online: true, present: true, readyAt: 0 },
  ]);
  if (typeof renderer.setTv === 'function') {
    renderer.setTv({
      phase: 'on',
      phaseAt: Date.now() - 5000,
      emotion: 'angry',
      look: { x: 0, y: 0 },
      // В режиме `--tv` корпус стоит там, где его видно мастеру, и рядом с ним
      // ходят кубики — глаза ведут зрачки за ближайшим.
      ...(tvMode ? { at: { x: 9.59, y: -0.59 } } : {}),
      message: { id: 1, runs: [{ text: 'проверка', color: '#ffffff' }], chars: 9, startedAt: Date.now(), expiresAt: Date.now() + 9000, emotion: 'angry' },
      transitionMs: 900,
    });
  }
  if (typeof renderer.spawnPossession === 'function') renderer.spawnPossession(12.5, 0.5, '#f3c08a');

  // Прогрев: камера доезжает до куба, туман и плиты должны устояться.
  // Иначе замер попадает на первые кадры, где всё ещё «догоняет».
  for (let i = 0; i < 240; i += 1) {
    renderer.update?.(1 / 60, i * 16);
    renderer.render(i * 0.016, i * 16);
  }

  // Вспышка вселения и прыжок тока между предметами: в тяжёлом кадре должно
  // быть и то, и другое — переключение кубик → телевизор даёт разряд.
  if (effectMode) {
    if (typeof renderer.spawnPossession === 'function') {
      renderer.spawnPossession(12.5, 0.45, '#f3c08a');
      renderer.spawnPossession(9.59, -0.59, '#cfd9e8', { w: 1.78, h: 0.94 });
    }
    // Перенос мастером: комета с хвостом в полёте — тоже тяжёлый кадр.
    if (typeof renderer.triggerTeleport === 'function') {
      renderer.triggerTeleport({ playerId: 1, color: '#67e8f9', from: { x: 2, y: 2 }, to: { x: 4, y: 2 }, serverNow: Date.now() });
    }
    renderer.possessions = renderer.possessions.slice(-1);
  }

  counters.clear();
  const started = process.hrtime.bigint();
  for (let i = 0; i < FRAMES; i += 1) {
    if (effectMode) {

      // Середина вспышки: волны уже разошлись, молнии бьют.
      // Часы здесь синтетические (`nowMs = 1000 + i * 16`), поэтому момент
      // старта задаётся на той же шкале, а не по `performance.now()`.
      renderer.possessions = [];
      renderer.spawnPossession(12.5, 0.45, '#f3c08a');
      renderer.possessions[0].startedAt = 1000 + i * 16 - 320;
      // Прыжок тока держим в полёте: он живёт меньше вспышки.
      for (const link of renderer.possessionLinks ?? []) link.startedAt = 1000 + i * 16 - 210;
    }
    renderer.update?.(1 / 60, 1000 + i * 16);
    renderer.render(1000 + i * 0.016, 1000 + i * 16);
  }
  const jsMs = Number(process.hrtime.bigint() - started) / 1e6 / FRAMES;

  const perFrame = {};
  for (const [key, value] of counters) perFrame[key] = value / FRAMES;

  const limits = tvMode ? TV_BUDGET : effectMode ? EFFECT_BUDGET : BUDGET;
  const checks = [
    ['filter', perFrame.filter ?? 0, limits.filter],
    ['stroke', perFrame.stroke ?? 0, limits.stroke],
    ['shadowBlur', perFrame['set:shadowBlur'] ?? 0, limits.shadowBlur],
    ['gradients', perFrame.gradients ?? 0, limits.gradients],
    ['drawImage', perFrame.drawImage ?? 0, limits.drawImage],
  ];
  const failures = checks.filter(([, value, limit]) => value > limit);

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          frames: FRAMES,
          jsMsPerFrame: Number(jsMs.toFixed(3)),
          counters: Object.fromEntries(Object.entries(perFrame).map(([k, v]) => [k, Number(v.toFixed(2))])),
          mode: tvMode ? 'tv' : effectMode ? 'effect' : 'idle',
          budget: limits,
          failures: failures.map(([name, value, limit]) => ({ name, value, limit })),
        },
        null,
        2
      )
    );
  } else {
    console.log(
      `\nРежим: ${tvMode ? 'телевизор в кадре мастера' : effectMode ? 'вспышка вселения' : 'спокойный кадр'}, кадров: ${FRAMES}, JS без растеризации: ${jsMs.toFixed(2)} мс/кадр\n`
    );
    console.log('  вызовов на кадр                          значение   бюджет');
    for (const [name, value, limit] of checks) {
      const mark = value > limit ? 'FAIL' : 'ok  ';
      console.log(`  ${mark} ${name.padEnd(34)} ${String(Number(value.toFixed(1))).padStart(8)}   ${String(limit).padStart(6)}`);
    }
    console.log('');
  }

  if (failures.length > 0) {
    console.error(`Бюджет кадра нарушен: ${failures.map(([name, value, limit]) => `${name} ${value.toFixed(1)} > ${limit}`).join(', ')}`);
    process.exitCode = 1;
  } else if (!asJson) {
    console.log('Бюджет кадра соблюдён.\n');
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
