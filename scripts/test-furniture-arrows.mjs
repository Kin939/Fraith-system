/**
 * «?» поверх мебели.
 *
 * Запуск: node scripts/test-furniture-arrows.mjs
 *
 * Проверяем на живом рендерере (`gameRenderer.ts`), а не на формулах: кубик
 * стоит рядом с радио и у панели замка, кадр считается на «считающем»
 * 2D-контексте, после чего смотрим, где нарисован знак и что делает клик.
 *
 * Главное: знак висит на самой мебели (поэтому его не закрашивает корпус и не
 * обрезает край клетки), шаг в мебель — не шаг, а открытие интерфейса, и кубик
 * при этом не двигается. У панели замка знак есть и тогда, когда кубик стоит
 * прямо под ней (мастер жаловался, что у пин-кода «?» не было вовсе).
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
          // Заливка и обводка одного знака — два вызова, поэтому различаем их.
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

  /** Куда встать, чтобы дотянуться до радио. */
  const radioSpot = { x: radio.x - 1, y: radio.y };
  /** Кубик стоит под панелью замка — самый частый случай. */
  const padUnder = { x: pad.x, y: pad.y };
  /** Комната у выхода: панель видно, но трогать нельзя. */
  const roomSpot = { x: pad.x - 1, y: pad.y };

  check('клетка под панелью — туннель', map.isNearLockPad(padUnder), JSON.stringify(padUnder));
  check('из комнаты панель не достать', !map.isNearLockPad(roomSpot), JSON.stringify(roomSpot));

  /**
   * Кадр с одним кубиком (и, если надо, соседями); возвращает знаки, стрелки и
   * нарисованные тексты. Держателей мебели можно задать явно — так проверяется
   * правило «один знак на объект».
   */
  function frame({
    cell,
    isDm = false,
    playerId = 1,
    dim = 0,
    online = true,
    radioNearBy,
    lockNearBy,
    others = [],
  }) {
    const actions = { moves: [], interacts: [] };
    const renderer = new GameRenderer({
      canvas: canvasObj,
      isDm,
      selfPlayerId: isDm ? null : playerId,
      onMove: (moveDir, cube) => actions.moves.push([moveDir, cube ?? null]),
      onInteract: (what, cube) => actions.interacts.push([what, cube]),
    });
    // Полотно в тесте есть, но размер ему никто не сообщал: без этого знак
    // считается уехавшим за кадр и не рисуется.
    renderer.resize?.();
    if (radioNearBy !== undefined) {
      renderer.setRadio({
        active: false,
        startedAt: 0,
        untilAt: 0,
        by: null,
        channel: 0,
        epoch: 0,
        nearBy: radioNearBy,
      });
    }
    if (lockNearBy !== undefined) {
      renderer.setLock({ nearBy: lockNearBy, solved: false, owner: null, entry: [], length: 10 });
    }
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
      ...others.map((other, index) => ({
        key: `p${other.playerId}`,
        playerId: other.playerId,
        cell: other.cell,
        color: ['#f9a8d4', '#fbbf24', '#a3e635'][index % 3],
        online: true,
        present: true,
        readyAt: 0,
        dim: 0,
      })),
    ]);
    let drawn = [];
    for (let i = 0; i < 120; i += 1) {
      // Тексты считаем за один кадр: иначе «?» накопится сто раз.
      texts = [];
      renderer.update?.(1 / 60, 1000 + i * 16);
      renderer.render(1000 + i * 0.016, 1000 + i * 16);
      drawn = texts;
    }
    texts = [];
    return {
      renderer,
      actions,
      drawn,
      marks: renderer.furnitureMarks,
      own: renderer.furnitureMarks.filter((mark) => mark.playerId === playerId),
      arrows: renderer.arrowHits.filter((hit) => hit.playerId === playerId),
    };
  }

  /** Клик ровно по знаку: так же, как это делает игрок мышью. */
  function click(renderer, mark) {
    renderer.handlePointerDown({ clientX: mark.x, clientY: mark.y, preventDefault() {} });
  }

  const dirName = (from, to) => {
    for (const { dir: name, dx, dy } of map.GAME_DIRS) {
      if (from.x + dx === to.x && from.y + dy === to.y) return name;
    }
    return null;
  };

  /* ---------------------------------------------------------------- радио */

  {
    const { renderer, actions, drawn, marks, arrows } = frame({ cell: radioSpot });
    const mark = marks.find((entry) => entry.what === 'radio');
    const cellPx = renderer.cell * renderer.zoom;
    // Знак стоит на корпусе радио — на динамике внизу слева, чтобы не закрывать
    // шкалу и экранчик.
    const centerX = renderer.screenX(radio.x) + cellPx * 0.27;
    const centerY = renderer.screenY(radio.y) + cellPx * 0.76;

    check('у радио есть «?»', Boolean(mark), JSON.stringify(marks));
    check(
      'знак стоит на самом корпусе, а не на линии клеток',
      mark && Math.abs(mark.x - centerX) < 1 && Math.abs(mark.y - centerY) < 1,
      mark && `${mark.x.toFixed(1)};${mark.y.toFixed(1)} вместо ${centerX.toFixed(1)};${centerY.toFixed(1)}`
    );
    check(
      'в сторону радио стрелки нет — только знак',
      !arrows.some((hit) => hit.dir === dirName(radioSpot, radio)),
      arrows.map((hit) => hit.dir).join(' ')
    );
    check(
      '«?» нарисован в кадре, и ровно по числу знаков',
      drawn.filter((entry) => entry.call === 'fillText' && entry.text === '?').length === marks.length,
      drawn.filter((entry) => entry.text === '?').length
    );
    check('у знака крупное поле клика', mark && mark.radius >= 24, mark?.radius);

    click(renderer, mark);
    check('клик по «?» у радио открывает интерфейс', JSON.stringify(actions.interacts) === JSON.stringify([['radio', 1]]));
    check('…и не двигает кубик', actions.moves.length === 0, JSON.stringify(actions.moves));

    const arrow = arrows.find((hit) => hit.dir !== dirName(radioSpot, radio));
    if (arrow) {
      click(renderer, arrow);
      check('обычная стрелка рядом по-прежнему шагает', actions.moves.length === 1 && actions.moves[0][0] === arrow.dir);
    }
  }

  /* ---------------------------------------------------------- панель замка */

  // Второй клетки туннеля (14;2) здесь нет намеренно: из неё панель уже вне
  // света — её самой не видно, и подсказки тоже быть не должно.
  for (const [label, spot] of [['стоит под панелью', padUnder]]) {
    const { renderer, actions, marks } = frame({ cell: spot });
    const mark = marks.find((entry) => entry.what === 'lock');
    const rect = renderer.lockPadRect();
    check(
      `игрок ${label} (${spot.x};${spot.y}): у пин-кода есть «?»`,
      Boolean(mark),
      JSON.stringify(marks)
    );
    check(
      'знак висит на панели, а не под ногами',
      mark &&
        mark.x > rect.x &&
        mark.x < rect.x + rect.w &&
        mark.y > rect.y &&
        mark.y < rect.y + rect.h,
      mark && `${mark.x.toFixed(1)};${mark.y.toFixed(1)} при панели ${rect.x.toFixed(1)};${rect.y.toFixed(1)}`
    );

    click(renderer, mark);
    check(
      'клик по «?» у пин-кода открывает панель',
      JSON.stringify(actions.interacts) === JSON.stringify([['lock', 1]])
    );
    check('…и не двигает кубик', actions.moves.length === 0, JSON.stringify(actions.moves));
  }

  {
    const { marks } = frame({ cell: roomSpot });
    check('из комнаты у выхода «?» у пин-кода нет', !marks.some((entry) => entry.what === 'lock'), JSON.stringify(marks));
  }

  /* -------------------------------------------- один знак на объект */

  {
    // Кубик 1 стоит у радио, но радио держит кубик 2 — знака у первого нет.
    const { marks } = frame({ cell: radioSpot, radioNearBy: 2 });
    check('у второго подошедшего знака нет', !marks.some((mark) => mark.what === 'radio'), JSON.stringify(marks));
  }

  {
    // Смотрит мастер: знак «?» видит только держатель, и он на карте один.
    const { marks } = frame({
      cell: radioSpot,
      isDm: true,
      radioNearBy: 2,
      others: [{ playerId: 2, cell: { x: radio.x, y: radio.y + 1 } }],
    });
    check(
      'знак висит у того, кто держит радио',
      marks.some((mark) => mark.what === 'radio' && mark.playerId === 2),
      JSON.stringify(marks)
    );
    check(
      'на объект ровно один «?»',
      marks.filter((mark) => mark.what === 'radio').length === 1,
      JSON.stringify(marks)
    );
  }

  {
    // Держатель отошёл: сервер отдаёт знак соседу — и тот видит «?» сразу.
    const { marks } = frame({ cell: radioSpot, radioNearBy: 1 });
    check(
      'знак достаётся тому, кто остался рядом',
      marks.some((mark) => mark.what === 'radio' && mark.playerId === 1),
      JSON.stringify(marks)
    );
  }

  {
    // Игрок у панели, а держит её сосед: у этого кубика знака нет.
    const { marks } = frame({ cell: padUnder, lockNearBy: 2 });
    check('у панели знак тоже только у держателя', !marks.some((mark) => mark.what === 'lock'), JSON.stringify(marks));
  }

  {
    // Мастер видит знак только у держателя: второй кубик у той же мебели — без «?».
    const { marks } = frame({
      cell: padUnder,
      isDm: true,
      lockNearBy: 2,
      others: [{ playerId: 2, cell: padUnder }, { playerId: 3, cell: padUnder }],
    });
    check(
      'мастер видит «?» только у держателя',
      marks.filter((mark) => mark.what === 'lock').length === 1 &&
        marks.find((mark) => mark.what === 'lock')?.playerId === 2,
      JSON.stringify(marks)
    );
  }

  /* --------------------------------------------------------- мастер и «?» */

  {
    const { renderer, actions, marks } = frame({ cell: padUnder, isDm: true });
    const mark = marks.find((entry) => entry.what === 'lock');
    check('мастер видит «?» у панели', Boolean(mark));
    click(renderer, mark);
    check(
      'клик мастера открывает панель за этого кубика',
      JSON.stringify(actions.interacts) === JSON.stringify([['lock', 1]])
    );
  }

  {
    // Погасший и офлайн куб: мастер всё равно должен видеть знак.
    const { renderer, actions, marks } = frame({ cell: padUnder, isDm: true, dim: 1, online: false });
    const mark = marks.find((entry) => entry.what === 'lock');
    check('у погасшего куба мастер тоже видит «?»', Boolean(mark));
    click(renderer, mark);
    check(
      'у погасшего куба «?» тоже открывает панель',
      JSON.stringify(actions.interacts) === JSON.stringify([['lock', 1]])
    );
  }

  {
    // Мастер стоит далеко: знаков у чужих кубов нет, если те не у мебели.
    const { marks } = frame({ cell: { x: 4, y: 3 }, isDm: true });
    check('в обычной комнате «?» нет', marks.length === 0, JSON.stringify(marks));
  }

  /* ------------------------------------------------- порядок слоёв: знак сверху */

  {
    // Мастер видит всё сразу: и реплику сущности, и знак, и разряд. Знак должен
    // лечь поверх реплики, а разряд — поверх знака: молния бьёт уже по всему.
    const { renderer } = frame({ cell: padUnder, isDm: true });
    const order = [];
    for (const name of ['drawTvMessage', 'drawEntityText', 'drawFurnitureMarks', 'drawLightning']) {
      const original = renderer[name].bind(renderer);
      renderer[name] = (...args) => {
        order.push(name);
        return original(...args);
      };
    }
    renderer.update?.(1 / 60, 5000);
    renderer.render(5000, 5000);

    const text = order.indexOf('drawEntityText');
    const marks = order.indexOf('drawFurnitureMarks');
    const bolt = order.indexOf('drawLightning');
    check('«?» рисуется поверх реплики и телевизора', marks > text && text >= 0, order.join(' → '));
    check('разряд мастера — самый верхний слой', bolt > marks && marks >= 0, order.join(' → '));
  }

  /* ------------------------------------------------------- радио: только «?» */

  {
    // У радио знак висит на корпусе — панель замка в это время далеко.
    const { marks } = frame({ cell: radioSpot });
    check(
      'у радио только один знак — радио',
      marks.length === 1 && marks[0].what === 'radio',
      JSON.stringify(marks)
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
