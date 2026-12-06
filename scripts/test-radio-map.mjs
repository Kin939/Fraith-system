/**
 * Радио на карте.
 *
 * Запуск: node scripts/test-radio-map.mjs
 *
 * Проверяем то, что видно игроку: морзянкой мигает только лампочка (экран не
 * дёргается вместе с передачей), тому, кто сидит в интерфейсе, она не мигает
 * вовсе, а число на экранчике появляется только на живой частоте — и это ровно
 * то число, которое показывает интерфейс.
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

let texts = [];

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
          if (name === 'fillText') texts.push(String(args[0]));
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

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-radio-'));

try {
  const esbuild = await import('esbuild');
  const bundle = path.join(dir, 'renderer.mjs');
  const entry = path.join(dir, 'entry.ts');
  const root = process.cwd();
  writeFileSync(
    entry,
    `export * from '${path.join(root, 'src/components/game/gameRenderer.ts')}';\n` +
      `export { GAME_RADIO_CHANNELS, radioSignalAt, GAME_RADIO_SIGNAL_MS } from '${path.join(root, 'src/lib/morse.ts')}';\n` +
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

  const { GameRenderer, map, radioSignalAt, GAME_RADIO_CHANNELS } = await import(pathToFileURL(bundle).href);
  const radioCell = map.GAME_RADIO_CELL;

  /** Кубик стоит слева от радио — радио видно вместе с комнатой. */
  function makeRenderer() {
    const renderer = new GameRenderer({
      canvas: canvasObj,
      isDm: false,
      selfPlayerId: 1,
      onMove() {},
      onInteract() {},
    });
    renderer.resize?.();
    renderer.setPlayers([
      {
        key: 'p1',
        playerId: 1,
        cell: { x: radioCell.x - 1, y: radioCell.y },
        color: '#67e8f9',
        online: true,
        present: true,
        readyAt: 0,
      },
    ]);
    return renderer;
  }

  /** Кадр: возвращает нарисованные тексты именно за последний кадр. */
  function render(renderer, nowMs) {
    texts = [];
    renderer.update?.(1 / 60, nowMs);
    renderer.render(nowMs / 1000, nowMs);
    return texts;
  }

  // Эпоха сигнала — десять секунд назад: индекс сигнала сейчас стабилен.
  const epoch = Date.now() - 1_000;
  const signal = radioSignalAt(epoch, Date.now());
  const otherChannel = (signal.channel + 1) % GAME_RADIO_CHANNELS;

  /* --------------------------------------------------------- лампочка Морзе */

  {
    const renderer = makeRenderer();
    renderer.setRadio({ active: true, startedAt: Date.now() - 500, untilAt: 0, by: 1, channel: 0, epoch });
    // Мигание — это смена состояния во времени. Время сдвигаем сдвигом часов:
    // в цикле на микросекундах фаза передачи не меняется вовсе.
    const sample = (stepMs) => {
      let on = 0;
      let off = 0;
      for (let i = 0; i < 120; i += 1) {
        renderer.setClockOffset(i * stepMs);
        if (renderer.radioLampOn()) on += 1;
        else off += 1;
      }
      renderer.setClockOffset(0);
      return { on, off };
    };

    const blinking = sample(40);
    check(
      'лампочка морзянки мигает: есть и вспышки, и паузы',
      blinking.on > 0 && blinking.off > 0,
      `on=${blinking.on} off=${blinking.off}`
    );

    // А вот тому, кто сидит в интерфейсе, она не мигает вообще.
    renderer.setRadioFocus(true);
    const focused = sample(40);
    check('в интерфейсе лампочка не мигает вовсе', focused.on === 0, `on=${focused.on}`);

    renderer.setRadioFocus(false);
    const back = sample(40);
    check('вышел из интерфейса — передача снова видна', back.on > 0, `on=${back.on}`);
  }

  {
    // Радио молчит — лампочка не горит даже без фокуса.
    const renderer = makeRenderer();
    renderer.setRadio({ active: false, startedAt: 0, untilAt: 0, by: null, channel: 0, epoch });
    let on = 0;
    for (let i = 0; i < 120; i += 1) {
      renderer.setClockOffset(i * 40);
      if (renderer.radioLampOn()) on += 1;
    }
    check('выключенное радио не мигает', on === 0, on);
  }

  /* --------------------------------------------- экранчик: шум и число */

  {
    const renderer = makeRenderer();
    renderer.setRadio({ active: true, startedAt: Date.now() - 500, untilAt: 0, by: 1, channel: signal.channel, epoch });
    const drawn = render(renderer, 2000);
    check(
      'на живой частоте на экранчике проступает число',
      drawn.includes(String(signal.value).padStart(2, '0')),
      drawn.join(' ')
    );
    check(
      'шкала и наклейка на месте',
      drawn.includes('A1Z26'),
      drawn.join(' ')
    );
  }

  {
    const renderer = makeRenderer();
    renderer.setRadio({ active: true, startedAt: Date.now() - 500, untilAt: 0, by: 1, channel: otherChannel, epoch });
    const drawn = render(renderer, 2000);
    check(
      'на чужом канале числа нет — только шум',
      !drawn.includes(String(signal.value).padStart(2, '0')),
      drawn.join(' ')
    );
  }

  {
    // Радио выключено: числа нет даже при «правильном» канале.
    const renderer = makeRenderer();
    renderer.setRadio({ active: false, startedAt: 0, untilAt: 0, by: null, channel: signal.channel, epoch });
    const drawn = render(renderer, 2000);
    check(
      'выключенное радио числа не показывает',
      !drawn.includes(String(signal.value).padStart(2, '0')),
      drawn.join(' ')
    );
  }

  {
    // В темноте радио не видно вовсе: кубик далеко, туман закрывает комнату.
    const renderer = makeRenderer();
    renderer.setPlayers([
      { key: 'p1', playerId: 1, cell: { x: 2, y: 2 }, color: '#67e8f9', online: true, present: true, readyAt: 0 },
    ]);
    renderer.setRadio({ active: true, startedAt: Date.now() - 500, untilAt: 0, by: 1, channel: signal.channel, epoch });
    const drawn = render(renderer, 2000);
    check('из темноты радио не светит числом', !drawn.includes(String(signal.value).padStart(2, '0')), drawn.join(' '));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length) {
  console.log(failures.map((name) => ` - ${name}`).join('\n'));
  process.exitCode = 1;
}
