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
 *  7. Перелёт телевизора: корпус едет за две секунды от старой точки к новой,
 *     а в режиме «Движение» клик отдаёт точку карты (не клетку), клик за краем
 *     карты — отмену.
 *
 * Рендерер собирается esbuild'ом и работает на «считающем» 2D-контексте.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
  // Геометрия мира — тем же модулем, что у клиента: границы и проходимость
  // проверяются по общим правилам, а не по числам в тесте.
  const mapBundle = path.join(dir, 'map.mjs');
  await esbuild.build({
    entryPoints: ['src/lib/gameMap.ts'],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    outfile: mapBundle,
    logLevel: 'error',
  });
  const map = await import(pathToFileURL(mapBundle).href);

  const state = (online = true, present = true) => [
    { key: 'p1', playerId: 1, cell: { x: 2, y: 2 }, color: '#67e8f9', online, present, readyAt: 0 },
    { key: 'p2', playerId: 2, cell: { x: 1, y: 3 }, color: '#fca5a5', online, present, readyAt: 0 },
    { key: 'p3', playerId: 3, cell: { x: 4, y: 4 }, color: '#a7f3d0', online, present, readyAt: 0 },
  ];

  /** Свежий движок мастера со счётчиками колбэков. */
  const makeRenderer = (players, options = {}) => {
    const log = { picks: [], moves: [], targets: [], cancels: 0, tv: 0, tvMoves: [], tvMoveCancels: 0 };
    const renderer = new GameRenderer({
      canvas: canvasObj,
      isDm: options.isDm ?? true,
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
      onTvMoveTarget: (point) => log.tvMoves.push(point),
      onTvMoveCancel: () => {
        log.tvMoveCancels += 1;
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
    // Мир длиннее прежних двух комнат: третья, мост и белый шум входят в него,
    // поэтому границы берём из общей геометрии, а не из чисел на глаз.
    check(
      'в кандидатах нет стен',
      cells.every(
        (cell) =>
          cell.x >= map.GAME_WORLD.minX &&
          cell.x < map.GAME_WORLD.maxX &&
          cell.y >= Math.ceil(map.GAME_WORLD.minY) &&
          cell.y < map.GAME_WORLD.maxY &&
          map.isWalkable(cell.x, cell.y)
      )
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

  // 10. Перелёт телевизора: корпус едет две секунды и слушается клика.
  {
    const { renderer, log } = makeRenderer(state());
    const tvState = (at, move) => ({
      phase: 'on',
      phaseAt: Date.now() - 5000,
      emotion: 'neutral',
      look: { x: 0, y: 0 },
      message: null,
      transitionMs: 0,
      at,
      move,
    });

    // 10.1 Корпус стоит там, где его поставили: рамка считается от `at`.
    renderer.setTv(tvState({ x: 4, y: 2 }, null));
    const rect = renderer.tvRect();
    check(
      'корпус стоит по своей точке, а не по старому месту',
      Math.abs(rect.x + rect.w / 2 - renderer.screenX(4)) < 0.51 &&
        Math.abs(rect.y + rect.h / 2 - renderer.screenY(2)) < 0.51,
      `центр=${(rect.x + rect.w / 2).toFixed(1)},${(rect.y + rect.h / 2).toFixed(1)}`
    );

    // 10.2 Полёт: в начале — у старой точки, в середине — между, в конце — цель.
    const startedAt = Date.now();
    renderer.setTv(tvState({ x: 9, y: 3 }, { fromX: 3, fromY: 3, at: startedAt }));
    renderer.setClockOffset(0);
    const centerAt = () => {
      const r = renderer.tvRect();
      return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
    };
    const start = centerAt();
    renderer.setTv(tvState({ x: 9, y: 3 }, { fromX: 3, fromY: 3, at: startedAt - 1000 }));
    const middle = centerAt();
    renderer.setTv(tvState({ x: 9, y: 3 }, { fromX: 3, fromY: 3, at: startedAt - 2600 }));
    const finish = centerAt();
    check(
      'полёт начинается у старой точки',
      Math.abs(start.x - renderer.screenX(3)) < 1.2,
      `x=${start.x.toFixed(1)}`
    );
    check(
      'полёт проходит середину пути',
      middle.x > renderer.screenX(3) + 1 && middle.x < renderer.screenX(9) - 1,
      `x=${middle.x.toFixed(1)} из ${renderer.screenX(3).toFixed(1)}…${renderer.screenX(9).toFixed(1)}`
    );
    check(
      'через две секунды корпус на месте',
      Math.abs(finish.x - renderer.screenX(9)) < 1.2,
      `x=${finish.x.toFixed(1)}`
    );

    // 10.3 Режим «Движение»: клик отдаёт точку карты, а не клетку.
    renderer.setTv(tvState({ x: 9, y: 3 }, null));
    renderer.setTvMoveMode(true);
    const px = renderer.screenX(4.37);
    const py = renderer.screenY(2.61);
    renderer.handlePointerMove({ clientX: px, clientY: py, pointerId: 1 });
    click(renderer, px, py);
    const picked = log.tvMoves[0];
    check(
      'в режиме движения клик отдаёт точку карты, а не клетку',
      Boolean(picked) &&
        Math.abs(picked.x - 4.37) < 0.05 &&
        Math.abs(picked.y - 2.61) < 0.05,
      `точка=${picked?.x?.toFixed(2)},${picked?.y?.toFixed(2)}`
    );
    check('после клика режим гаснет', renderer.tvMoveMode === false);

    // 10.4 Клик за краем карты — отмена, корпус никуда не летит.
    renderer.setTvMoveMode(true);
    click(renderer, -400, -400);
    check(
      'клик за краем карты отменяет перелёт',
      log.tvMoveCancels === 1 && log.tvMoves.length === 1,
      `отмен=${log.tvMoveCancels}, целей=${log.tvMoves.length}`
    );
  }

  // 11. Перспектива куба: мастер смотрит глазами игрока, не меняя аккаунт.
  {
    const { renderer } = makeRenderer(state(false, false));
    const camera = () => ({ x: renderer.camera.x, y: renderer.camera.y });
    // Время двигаем сами: `update` крутит камеру и обзор, `render` рисует кадр.
    const run = (fromMs, frames) => {
      for (let i = 0; i < frames; i += 1) {
        renderer.update(0.016, fromMs + i * 16);
        renderer.render((fromMs + i * 16) / 1000, fromMs + i * 16);
      }
    };
    const start = 2_000;
    run(start, 6);

    // 11.1 Наблюдатель: маски нет, видно всю карту.
    check('у наблюдателя обзора нет', renderer.fogKey === 'dm' && renderer.visibleCells.size === 0);

    // 11.2 Взгляд из кубика включает свою маску — как у игрока.
    renderer.setPerspective(2);
    run(start + 200, 6);
    check(
      'перспектива куба включает его маску обзора',
      renderer.fogKey.startsWith('2:') && renderer.visibleCells.size > 0,
      `key=${renderer.fogKey}, клеток=${renderer.visibleCells.size}`
    );

    // 11.3 Камера едет к этому кубику.
    run(start + 400, 90);
    const view = renderer.views.get('p2');
    const cam = camera();
    check(
      'камера встаёт на кубик перспективы',
      Math.hypot(cam.x - view.x, cam.y - view.y) < 0.2,
      `камера=${cam.x.toFixed(2)},${cam.y.toFixed(2)}, куб=${view.x.toFixed(2)},${view.y.toFixed(2)}`
    );

    // 11.3a Кадр — как у игрока: крупный план вокруг куба, а не вся карта.
    const wheel = (deltaY) => renderer.handleWheel({ deltaY, preventDefault() {} });
    const playerCell = Math.min(1400 / 7.2, 900 / 6.4);
    check(
      'в перспективе куба кадр как у игрока',
      Math.abs(renderer.baseCell - Math.min(132, Math.max(52, playerCell))) < 0.01,
      `клетка=${renderer.baseCell.toFixed(1)}`
    );

    // 11.3b Отдалить нельзя: колесо вниз упирается в масштаб игрока.
    for (let i = 0; i < 12; i += 1) wheel(1);
    check('в перспективе куба отдалять нельзя', renderer.zoom === 1, `zoom=${renderer.zoom}`);
    wheel(-1);
    wheel(-1);
    check('приблизить в перспективе можно', renderer.zoom > 1, `zoom=${renderer.zoom.toFixed(2)}`);

    // 11.4 Крестик: назад в наблюдателя — маска снимается, камера свободна.
    renderer.setPerspective(null);
    run(start + 2_000, 6);
    check('крестик возвращает в наблюдателя', renderer.fogKey === 'dm' && renderer.visibleCells.size === 0);
    // Наблюдателю возвращается его кадр — вся карта, и отдалять ему снова можно.
    const observerCell = Math.min(
      1400 / (map.GAME_WORLD.maxX - map.GAME_WORLD.minX + 0.8),
      900 / 6.9
    );
    check(
      'у наблюдателя снова кадр всей карты',
      Math.abs(renderer.baseCell - Math.max(34, observerCell)) < 0.05,
      `клетка=${renderer.baseCell.toFixed(1)}`
    );
    for (let i = 0; i < 12; i += 1) wheel(1);
    check('наблюдатель снова может отдалять', renderer.zoom < 1, `zoom=${renderer.zoom.toFixed(2)}`);
    renderer.zoom = 1;

    // 11.5 Пыль есть всегда: пустота не выглядит пустой.
    check('в пустоте летает пыль', renderer.motes.length > 20, `пылинок=${renderer.motes.length}`);

    // 11.6 Глаза живут и в перспективе куба: мастер смотрит глазами игрока, но
    // пустота вокруг комнаты остаётся живой. Раньше здесь их гасили.
    renderer.setPerspective(1);
    const perspectiveEyes = new Set();
    for (let i = 0; i < 400; i += 1) {
      const nowMs = 3_000 + i * 16;
      renderer.update(0.016, nowMs);
      renderer.render(nowMs / 1000, nowMs);
      for (const eye of renderer.eyes) perspectiveEyes.add(eye.startedAt);
    }
    check(
      'в перспективе куба глаза тоже раскрываются',
      perspectiveEyes.size >= 3,
      `глаз=${perspectiveEyes.size}`
    );

    // 11.7 У наблюдателя глаза раскрываются сами — волнами примерно раз в пять секунд.
    renderer.setPerspective(null);
    const seen = new Set();
    let maxOpen = 0;
    let minRadius = Number.POSITIVE_INFINITY;
    let maxRadius = 0;
    for (let i = 0; i < 1_400; i += 1) {
      const nowMs = 4_000 + i * 16;
      renderer.render(nowMs / 1000, nowMs);
      // В списке лежат и ещё не раскрывшиеся глаза: считаем только те, что
      // сейчас действительно открыты.
      const alive = renderer.eyes.filter((eye) => {
        const age = nowMs - eye.startedAt;
        return age >= 0 && age <= 1_000;
      });
      const open = alive.length;
      for (const eye of alive) {
        seen.add(eye.startedAt);
        minRadius = Math.min(minRadius, eye.radius);
        maxRadius = Math.max(maxRadius, eye.radius);
      }
      maxOpen = Math.max(maxOpen, open);
    }
    check('у наблюдателя глаза раскрываются', seen.size >= 8, `глаз=${seen.size}`);
    check(
      'глаза открываются друг за другом, а не все сразу',
      maxOpen >= 2 && maxOpen <= 8,
      `одновременно=${maxOpen}, всего=${seen.size}`
    );
    check('глаза маленькие', minRadius >= 6 && maxRadius <= 16, `r=${minRadius}..${maxRadius.toFixed(1)}`);
    // Интервала больше нет: пустота не замирает без глаз дольше секунды.
    let firstAt = -1;
    let gapStart = -1;
    let maxGap = 0;
    for (let i = 0; i < 1_400; i += 1) {
      const nowMs = 4_000 + i * 16;
      renderer.render(nowMs / 1000, nowMs);
      const open = renderer.eyes.filter((eye) => {
        const age = nowMs - eye.startedAt;
        return age >= 0 && age <= 1_000;
      }).length;
      if (open > 0) {
        if (firstAt < 0) firstAt = nowMs;
        if (gapStart >= 0) maxGap = Math.max(maxGap, nowMs - gapStart);
        gapStart = -1;
      } else if (firstAt >= 0 && gapStart < 0) {
        gapStart = nowMs;
      }
    }
    check('глаза появляются непрерывно, без пауз', firstAt > 0 && maxGap <= 900, `пауза=${maxGap} мс`);
    check('поток не превращается в стену глаз', maxOpen <= 8, `одновременно=${maxOpen}`);

    // 11.8 Пылинки, ставшие глазом, на секунду перестают быть пылью.
    const hidden = renderer.motes.filter((mote) => mote.hiddenUntil > 0).length;
    check('часть пыли ушла в глаза', hidden >= 8, `спрятано=${hidden}`);

    // 11.9 Взгляд: зрачок ведёт к ближайшему кубику, а не просто вбок.
    const toRight = renderer.eyeGaze(200, 200, -0.055, [{ x: 420, y: 200 }]);
    const toLeft = renderer.eyeGaze(200, 200, -0.055, [{ x: -20, y: 200 }]);
    const down = renderer.eyeGaze(200, 200, -0.055, [{ x: 200, y: 600 }]);
    const nearest = renderer.eyeGaze(200, 200, -0.055, [
      { x: 800, y: 200 },
      { x: 130, y: 200 },
    ]);
    const none = renderer.eyeGaze(200, 200, -0.055, []);
    check('глаз смотрит вправо на правый кубик', toRight.x > 0.1, `x=${toRight.x.toFixed(2)}`);
    check('глаз смотрит влево на левый кубик', toLeft.x < -0.1, `x=${toLeft.x.toFixed(2)}`);
    check('глаз смотрит вниз на нижний кубик', down.y > 0.05, `y=${down.y.toFixed(2)}`);
    check('из двух кубиков глаз выбирает ближний', nearest.x < -0.1, `x=${nearest.x.toFixed(2)}`);
    check('без кубиков зрачок смотрит прямо', none.x === 0 && none.y === 0);

    // 11.10 Карта под глазом — не место для глаза: мастер таскает камеру, а
    // нарисованные глаза обязаны оставаться в пустоте и не лезть на пол, стены
    // и мебель.
    {
      renderer.setPerspective(null);
      const drawn = [];
      const original = renderer.drawSketchEye.bind(renderer);
      renderer.drawSketchEye = (ctx, x, y, radius, open, alpha, seed, rot, gaze) => {
        // Камеру запоминаем в момент отрисовки: она едет каждый кадр, и
        // пересчитывать старые глаза по сегодняшней камере бессмысленно.
        drawn.push({
          x,
          y,
          radius,
          camX: renderer.camera.x,
          camY: renderer.camera.y,
          px: renderer.cell * renderer.zoom,
        });
        return original(ctx, x, y, radius, open, alpha, seed, rot, gaze);
      };
      // Время идёт только вперёд: глаза рождаются от `nextEyesAt`, и окно
      // должно быть позже всех предыдущих проверок.
      for (let i = 0; i < 700; i += 1) {
        const nowMs = 60_000 + i * 16;
        renderer.camera.x = 6 + Math.sin(i / 37) * 3.4;
        renderer.camera.y = 2.6 + Math.cos(i / 53) * 1.7;
        renderer.render(nowMs / 1000, nowMs);
      }
      const onMap = drawn.filter((eye) => {
        const wx = eye.camX + (eye.x - renderer.width / 2) / eye.px;
        const wy = eye.camY + (eye.y - renderer.height / 2) / eye.px;
        const r = eye.radius / eye.px;
        for (const dx of [-r, 0, r]) {
          for (const dy of [-r, 0, r]) {
            if (map.isFloorCell(Math.floor(wx + dx), Math.floor(wy + dy))) return true;
          }
        }
        return false;
      });
      check(
        'глаза не залезают на карту при движении камеры',
        drawn.length > 50 && onMap.length === 0,
        `нарисовано=${drawn.length}, на карте=${onMap.length}`
      );
    }

    // 11.11 У игрока глаз нет: он смотрит из кубика и в пустоту не выглядывает.
    {
      const player = makeRenderer(state(), { isDm: false });
      let playerEyes = 0;
      for (let i = 0; i < 300; i += 1) {
        const nowMs = 5_000 + i * 16;
        player.renderer.update(0.016, nowMs);
        player.renderer.render(nowMs / 1000, nowMs);
        playerEyes += player.renderer.eyes.length;
      }
      check('у игрока глаз пустоты нет', playerEyes === 0, `глаз=${playerEyes}`);
    }
  }

  // 12. Панель взгляда на странице: три куба, крестик и запрет занятого куба.
  {
    const page = readFileSync('src/pages/GamePage.tsx', 'utf8');
    check('панель кубов только у мастера', /\{isDm && \(\s*<div className="absolute top-4 left-1\/2/.test(page));
    check('плитка наблюдателя зовёт перспективу', /setPerspectiveCube\(player\.playerId\)/.test(page));
    check(
      'куб игрока в сети выбрать нельзя',
      /const busy = player\.online;/.test(page) && /disabled=\{busy\}/.test(page)
    );
    check('панель сворачивается в плитку с крестиком', /perspectiveCube === null \?/.test(page) && /<X /.test(page));
    check('крестик возвращает в наблюдателя', /onClick=\{\(\) => setPerspectiveCube\(null\)\}/.test(page));
    check(
      'игрок зашёл — мастера перебрасывает в наблюдателя',
      /if \(target\?\.online\) \{\s*setPerspectiveCube\(null\)/.test(page)
    );
    check('перспектива уходит в движок', /rendererRef\.current\?\.setPerspective\(isDm \? perspectiveCube : null\)/.test(page));
    check('Esc снимает перспективу до выхода из комнаты', /perspectiveCubeRef\.current !== null\) \{\s*setPerspectiveCube\(null\)/.test(page));
  }

} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failures.length > 0) {
  console.log(`\n${failures.length} проверок провалено.`);
  process.exit(1);
}
console.log('\nALL OK');
