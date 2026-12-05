/**
 * Проверка панели Мастера у кубика на уровне рендерера.
 *
 * Запуск: node scripts/test-dm-panel.mjs
 *
 * Что проверяется:
 *  1. Клик по кубику выбирает его — и когда игрок в сети, и когда кубик погас
 *     (не в сети / вкладка свёрнута). Раньше погасший кубик не ловился вовсе,
 *     из-за чего «нажатие на куб ничего не делает».
 *  2. Тело кубика важнее стрелки: клик по краю куба — выбор, а не шаг.
 *  3. Клик по стрелке двигает именно свой кубик, клик по пустоте — ничего.
 *  4. В режиме телепорта клик по допустимой клетке отдаёт цель, по стене —
 *     отмену, а стрелки кубик уже не двигают.
 *  5. Список допустимых клеток не содержит стен, занятых клеток, чужого
 *     резерва и закрытого порога.
 *  6. Перенос убирает куб с карты, пока летит комета, и ставит его на новую
 *     клетку к приземлению.
 *
 * Рендерер собирается esbuild'ом и работает на «считающем» 2D-контексте.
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
        const name = String(key);
        if (name.startsWith('create') && name.endsWith('Gradient')) {
          // Линейные градиенты — это тела кубов и панели; радиальные — ореолы,
          // искры и вспышки. Разделяем, иначе эффект «засвечивает» счётчик.
          const kind = name === 'createLinearGradient' ? 'gradients-linear' : 'gradients-radial';
          return () => {
            bump('gradients');
            bump(kind);
            return { addColorStop() {} };
          };
        }
        return () => {
          bump(name);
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
  width: 1400,
  height: 900,
  style: {},
  getContext: () => makeCtx(),
  getBoundingClientRect: () => ({ width: 1400, height: 900, left: 0, top: 0 }),
  addEventListener() {},
  removeEventListener() {},
  setPointerCapture() {},
  releasePointerCapture() {},
};

globalThis.window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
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

const dir = mkdtempSync(path.join(tmpdir(), 'fraith-dm-panel-'));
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

  const state = (online = true, present = true) => [
    { key: 'p1', playerId: 1, cell: { x: 2, y: 2 }, color: '#67e8f9', online, present, readyAt: 0 },
    { key: 'p2', playerId: 2, cell: { x: 1, y: 3 }, color: '#fca5a5', online, present, readyAt: 0 },
    { key: 'p3', playerId: 3, cell: { x: 4, y: 4 }, color: '#a7f3d0', online, present, readyAt: 0 },
  ];

  /** Свежий движок мастера со счётчиками колбэков. */
  const makeRenderer = (players) => {
    const log = { picks: [], moves: [], targets: [], cancels: 0, tv: 0 };
    const renderer = new GameRenderer({
      canvas: canvasObj,
      isDm: true,
      selfPlayerId: null,
      onMove: (dir, playerId) => log.moves.push({ dir, playerId }),
      onCubeClick: (id) => log.picks.push(id),
      onTeleportTarget: (cell) => log.targets.push(cell),
      onTeleportCancel: () => {
        log.cancels += 1;
      },
      onTvClick: () => {
        log.tv += 1;
      },
    });
    renderer.start();
    renderer.setPlayers(players);
    for (let i = 0; i < 6; i += 1) renderer.render(i * 0.016, 1000 + i * 16);
    return { renderer, log };
  };

  const click = (renderer, x, y) =>
    renderer.handlePointerDown({ clientX: x, clientY: y, pointerId: 1, button: 0 });

  const at = (renderer, view, dx = 0, dy = 0) => ({
    x: renderer.screenX(view.x) + dx,
    y: renderer.screenY(view.y) + dy,
  });

  // 1. Кубик в сети: клик по телу — выбор.
  {
    const { renderer, log } = makeRenderer(state(true, true));
    const point = at(renderer, renderer.views.get('p1'));
    click(renderer, point.x, point.y);
    check('клик по кубику в сети выбирает его', log.picks.join(',') === '1', `picks=${log.picks}`);
  }

  // 2. Погасший кубик — та же цель (регрессия «нажатие ничего не делает»).
  {
    const { renderer, log } = makeRenderer(state(false, false));
    const point = at(renderer, renderer.views.get('p1'));
    click(renderer, point.x, point.y);
    check('клик по погасшему кубику тоже выбирает его', log.picks.join(',') === '1', `picks=${log.picks}`);
  }

  // 3. Тело кубика важнее стрелки: клик у края куба — выбор, а не шаг.
  {
    const { renderer, log } = makeRenderer(state());
    const view = renderer.views.get('p1');
    const cellPx = renderer.cell * renderer.zoom;
    const point = at(renderer, view, cellPx * 0.3, 0);
    click(renderer, point.x, point.y);
    check(
      'клик у края куба — выбор, а не шаг',
      log.picks.join(',') === '1' && log.moves.length === 0,
      `picks=${log.picks} moves=${log.moves.length}`
    );
  }

  // 4. Стрелка в полклетки от центра — это шаг за своего кубика.
  {
    const { renderer, log } = makeRenderer(state());
    const view = renderer.views.get('p1');
    const hit = renderer.arrowHits.find((entry) => entry.playerId === 1);
    if (!hit) {
      console.log('  skip  у кубика 1 нет законного шага — стрелку проверить нечем');
    } else {
      click(renderer, hit.x, hit.y);
      check(
        'клик по стрелке двигает кубик',
        log.moves.length === 1 && log.moves[0].playerId === 1 && log.picks.length === 0,
        `moves=${JSON.stringify(log.moves)} picks=${log.picks}`
      );
    }
  }

  // 5. Пустота: ни выбора, ни шага.
  {
    const { renderer, log } = makeRenderer(state());
    click(renderer, 8, 8);
    check('клик по пустоте ничего не выбирает', log.picks.length === 0 && log.moves.length === 0);
  }

  // 6. Режим телепорта: допустимая клетка — цель, стена — отмена.
  {
    const { renderer, log } = makeRenderer(state());
    const view = renderer.views.get('p1');
    const cellPx = renderer.cell * renderer.zoom;
    renderer.setSelectedCube(1);
    renderer.setTeleportMode(true);
    click(renderer, at(renderer, view, cellPx, 0).x, at(renderer, view, cellPx, 0).y);
    check('клик по свободной клетке отдаёт цель переноса', log.targets.length === 1, `targets=${JSON.stringify(log.targets)}`);
    check('и не двигает кубик', log.moves.length === 0 && log.picks.length === 0, `moves=${log.moves.length} picks=${log.picks.length}`);
    const wall = { x: renderer.screenX(0) + cellPx * 0.5, y: renderer.screenY(0) - cellPx * 3 };
    click(renderer, wall.x, wall.y);
    check('клик мимо допустимой клетки отменяет режим', log.cancels >= 1, `cancels=${log.cancels}`);
  }

  // 7. Кандидаты: только свободные проходимые клетки, без резерва и порога.
  {
    const { renderer } = makeRenderer(state());
    renderer.setSelectedCube(1);
    renderer.setTeleportMode(true);
    const cells = renderer.teleportCandidates();
    const players = state();
    const occupied = new Set(players.filter((p) => p.playerId !== 1).map((p) => `${p.cell.x}:${p.cell.y}`));
    check('кандидаты есть', cells.length > 20, `cells=${cells.length}`);
    check(
      'в кандидатах нет стен',
      cells.every((cell) => cell.x >= 0 && cell.x <= 12 && cell.y >= 0 && cell.y <= 4)
    );
    check('в кандидатах нет занятых клеток', cells.every((cell) => !occupied.has(`${cell.x}:${cell.y}`)));
    check(
      'в кандидатах нет чужих резервов',
      cells.every((cell) => !['0:2', '0:3'].includes(`${cell.x}:${cell.y}`)),
      cells.slice(0, 3)
    );
    check('в кандидатах нет закрытого порога', cells.every((cell) => !(cell.x === 6 && cell.y === 2)));
  }

  // 8. Перенос: куб скрыт, пока летит комета, и встаёт на новую клетку.
  {
    const { renderer } = makeRenderer(state());
    renderer.triggerTeleport({ playerId: 1, color: '#67e8f9', from: { x: 2, y: 2 }, to: { x: 4, y: 2 }, serverNow: Date.now() });
    const flight = renderer.flights[0];
    check('перенос ставит комету в полёт', Boolean(flight) && flight.landed === false, flight);
    renderer.setPlayers([
      { key: 'p1', playerId: 1, cell: { x: 4, y: 2 }, color: '#67e8f9', online: true, present: true, readyAt: 0 },
      { key: 'p2', playerId: 2, cell: { x: 1, y: 3 }, color: '#fca5a5', online: true, present: true, readyAt: 0 },
      { key: 'p3', playerId: 3, cell: { x: 4, y: 4 }, color: '#a7f3d0', online: true, present: true, readyAt: 0 },
    ]);
    // Пока комета в полёте, тело кубика не рисуется: линейный градиент корпуса
    // появляется только после приземления, поэтому кадров с кометой на один
    // «корпус» меньше. Считаем именно линейные градиенты — искры и вспышки
    // пользуются радиальными и счётчик не засоряют.
    counters.clear();
    renderer.render(3.0, 5000);
    const bodiesInFlight = counters.get('gradients-linear') ?? 0;
    check('пока летит комета, тело куба не рисуется', renderer.flightFor('p1')?.landed === false, renderer.flights[0]);
    flight.startedAt = performance.now() - 900;
    renderer.update(1 / 60, 5100);
    const landed = renderer.views.get('p1');
    check(
      'к приземлению куб стоит на новой клетке',
      Math.abs(landed.x - 4.5) < 0.01 && Math.abs(landed.y - 2.5) < 0.01,
      `view=${landed.x},${landed.y}`
    );
    counters.clear();
    renderer.render(3.2, 5300);
    const bodiesLanded = counters.get('gradients-linear') ?? 0;
    check(
      'после приземления куб снова в кадре',
      bodiesLanded === bodiesInFlight + 1,
      `в полёте ${bodiesInFlight}, после ${bodiesLanded}`
    );
  }

  // 9. Разряд: смерть помечена молнией и бьёт в центр клетки кубика.
  {
    const { renderer } = makeRenderer(state());
    // Сервер присылает центр кубика — renderer не должен сдвигать его ни на
    // полклетки: позиция смерти совпадает с позицией куба.
    renderer.triggerShatter({
      playerId: 2,
      color: '#fca5a5',
      at: { x: 1.5, y: 3.5 },
      respawn: { x: 0, y: 2 },
      serverNow: Date.now(),
      kind: 'lightning',
    });
    const death = renderer.deaths.get('p2');
    check('разряд помечен молнией', death?.kind === 'lightning', death?.kind);
    check(
      'разряд бьёт в центр кубика',
      death?.at.x === 1.5 && death?.at.y === 3.5,
      `at=${death?.at.x},${death?.at.y}`
    );
    counters.clear();
    death.startedAt = 6000;
    renderer.render(4.0, 6120);
    check('молния рисуется', (counters.get('stroke') ?? 0) > 3, `stroke=${counters.get('stroke')}`);
  }

} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.log(`\n${failures.length} проверок провалено.`);
  process.exit(1);
}
console.log('\nALL OK');
