/**
 * E2E-проверка секретной мини-игры «Комната» против локального `wrangler dev`.
 * Запуск: node scripts/e2e-game.mjs (нужен локальный сервер на :8788)
 *
 * Покрывает: авторизацию канала, персональные снапшоты (чужая готовность к
 * шагу не утекает), личный таймер хода (1.5 секунды, стартует после хода, а не по
 * границе минуты), отказ на чужой точке возрождения, свободные ходы мастера за любой
 * кубик, сохранение позиции после переподключения, телевизор (четыре взгляда,
 * голос текущей эмоции, авто-сон, когда мастер ушёл с вкладки), панель мастера
 * у кубика (телепорт на допустимую клетку с отказом на стену/занятую/резерв и
 * убийство разрядом с возвратом на спавн) и чистые правила шага
 * (барьер/стены/диагонали) на общем модуле геометрии.
 *
 * Позиции кубиков живут вечно, поэтому сценарий подстраивается под текущее
 * состояние комнаты: проверяется не «где стоял», а «что произошло оттуда».
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';

const BASE = 'http://127.0.0.1:8788';
const WSBASE = 'ws://127.0.0.1:8788';

let passed = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${extra !== undefined ? ` → ${JSON.stringify(extra)}` : ''}`);
  }
}

async function login(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, cookie, body };
}

function openGame(cookie) {
  const ws = new WebSocket(`${WSBASE}/api/game/ws`, { headers: { cookie } });
  const client = { log: [], ws, closed: false, mark: 0 };
  ws.on('message', (raw) => {
    const receivedAt = Date.now();
    try {
      client.log.push({ ...JSON.parse(raw.toString()), receivedAt });
    } catch {
      client.log.push({ type: 'unparsed', raw: raw.toString(), receivedAt });
    }
  });
  ws.on('close', () => {
    client.closed = true;
  });
  ws.on('error', () => {});
  client.send = (msg) => ws.send(JSON.stringify(msg));
  client.move = (dir) => client.send({ type: 'move', payload: { dir } });
  client.waitFor = async (pred, timeout = 5000) => {
    const started = Date.now();
    let cursor = client.mark;
    while (Date.now() - started < timeout) {
      while (cursor < client.log.length) {
        const msg = client.log[cursor++];
        if (pred(msg)) {
          client.mark = cursor;
          return msg;
        }
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error(`timeout waiting; log=${JSON.stringify(client.log.slice(-6))}`);
  };
  client.close = () => ws.close();
  return client;
}

const waitOpen = (client) =>
  new Promise((resolve, reject) => {
    if (client.ws.readyState === WebSocket.OPEN) return resolve();
    client.ws.once('open', resolve);
    client.ws.once('error', reject);
  });

const byId = (msg, playerId) => msg.payload.players.find((p) => p.playerId === playerId) ?? null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Последний снапшот клиента (sync или players). */
const lastSnapshot = (client) =>
  [...client.log].reverse().find((m) => m.type === 'sync' || m.type === 'players') ?? null;

/** Смещение часов клиента относительно сервера по последнему снапшоту. */
const serverOffset = (client) => {
  const msg = lastSnapshot(client);
  if (!msg) return 0;
  return msg.payload.now - (msg.receivedAt ?? Date.now());
};

/** Сколько миллисекунд осталось до личного шага игрока (0 — уже можно). */
const readyIn = (client, playerId) => {
  const msg = lastSnapshot(client);
  if (!msg) return 0;
  const readyAt = byId(msg, playerId)?.readyAt ?? 0;
  return readyAt === 0 ? 0 : readyAt - (Date.now() + serverOffset(client));
};

/** Первый законный шаг кубика (без пересечения барьера) по снапшоту. */
function pickMove(players, playerId) {
  const me = players.find((p) => p.playerId === playerId);
  if (!me) return null;
  const occupied = (cell) =>
    players.some((o) => o.playerId !== playerId && o.cell.x === cell.x && o.cell.y === cell.y);
  for (const dir of ['n', 'e', 's', 'w']) {
    const outcome = map.evaluateStep(me.cell, dir, playerId, occupied);
    if (outcome.kind === 'move') return { dir, cell: outcome.cell, from: me.cell };
  }
  return null;
}

// ---------------------------------------------------- правила шага (общий модуль)

const outDir = mkdtempSync(path.join(tmpdir(), 'fraith-game-'));
execFileSync(
  process.execPath,
  [
    'node_modules/typescript/bin/tsc',
    'src/lib/gameMap.ts',
    'src/lib/gameProtocol.ts',
    'src/lib/morse.ts',
    '--outDir',
    outDir,
    '--rootDir',
    'src/lib',
    '--module',
    'esnext',
    '--target',
    'es2022',
    '--moduleResolution',
    'bundler',
    '--skipLibCheck',
  ],
  { stdio: 'ignore' }
);
// Секреты живут в воркере: собираем их отдельно, клиенту они не нужны.
execFileSync(
  process.execPath,
  [
    'node_modules/typescript/bin/tsc',
    'workers/secrets.ts',
    '--outDir',
    outDir,
    '--module',
    'esnext',
    '--target',
    'es2022',
    '--moduleResolution',
    'bundler',
    '--skipLibCheck',
  ],
  { stdio: 'ignore' }
);
const map = await import(pathToFileURL(path.join(outDir, 'gameMap.js')).href);
const proto = await import(pathToFileURL(path.join(outDir, 'gameProtocol.js')).href);
const morse = await import(pathToFileURL(path.join(outDir, 'morse.js')).href);
const secrets = await import(pathToFileURL(path.join(outDir, 'secrets.js')).href);

const DIRS = ['n', 'e', 's', 'w'];
const free = () => false;
const occupiedBy = (players, selfId) => (cell) =>
  players.some((p) => p.playerId !== selfId && p.cell.x === cell.x && p.cell.y === cell.y);

// ---------------------------------------------------------------------------

console.log('\nМини-игра «Комната»');

const anon = await fetch(`${BASE}/api/game/ws`);
check('без сессии канал закрыт (401)', anon.status === 401, anon.status);

const dm = await login('dm', 'Kin939');
const p1 = await login('player1', 'Hero1-7394-Blade');
const p2 = await login('player2', 'Hero2-5821-Runes');
const p3 = await login('player3', 'Hero3-6149-Spark');
check('логин трёх игроков', p1.ok && p2.ok && p3.ok, [p1.ok, p2.ok, p3.ok]);
if (!dm.ok) {
  console.log('  note  вход мастера недоступен в этой локальной базе — проверки мастера пропущены');
}

const c1 = openGame(p1.cookie);
await waitOpen(c1);
const sync1 = await c1.waitFor((m) => m.type === 'sync');
const players0 = sync1.payload.players;
const playerCubes = players0.filter((p) => typeof p.playerId === 'number' && p.playerId >= 1);
check(
  'первый снапшот: ровно три кубика игроков',
  playerCubes.length === 3 && players0.length === 3,
  players0.length
);
check(
  'кубика мастера в комнате нет',
  players0.every((p) => p.playerId !== 0 && p.key !== 'dm'),
  players0.map((p) => p.key)
);
check(
  'все кубики на проходимых клетках',
  players0.every((p) => map.isWalkable(p.cell.x, p.cell.y)),
  players0.map((p) => p.cell)
);
check(
  'кубики не делят клетку',
  new Set(players0.map((p) => `${p.cell.x}:${p.cell.y}`)).size === players0.length,
  players0.map((p) => p.cell)
);

const atSpawn = players0.every(
  (p) => p.cell.x === map.GAME_SPAWNS[p.playerId]?.x && p.cell.y === map.GAME_SPAWNS[p.playerId]?.y
);
if (atSpawn) {
  check('стартовые клетки — три центральные слева', true);
} else {
  console.log('  note  комната уже разыграна в этой базе — проверяю текущие позиции');
}

check(
  'чужая готовность к шагу не отдаётся',
  players0.filter((p) => p.playerId !== 1).every((p) => p.readyAt === 0),
  players0
);
check(
  'своя готовность приходит как момент времени',
  typeof players0.find((p) => p.playerId === 1)?.readyAt === 'number',
  players0
);

const c2 = openGame(p2.cookie);
const c3 = openGame(p3.cookie);
await Promise.all([waitOpen(c2), waitOpen(c3)]);
const sync2 = await c2.waitFor((m) => m.type === 'sync');
const sync3 = await c3.waitFor((m) => m.type === 'sync');
check('игрок 3 получает свой снапшот', byId(sync3, 3) !== null);

/* Мастер — только если удалось войти локально. */
let cDm = null;
let dmSync = null;
if (dm.ok) {
  cDm = openGame(dm.cookie);
  await waitOpen(cDm);
  dmSync = await cDm.waitFor((m) => m.type === 'sync');
  check(
    'мастер видит комнату целиком — три кубика игроков',
    dmSync.payload.players.length === 3 && dmSync.payload.players.every((p) => p.playerId >= 1),
    dmSync.payload.players.map((p) => p.key)
  );
  check(
    'мастер не получает чужих таймеров',
    dmSync.payload.players.every((p) => p.readyAt === 0),
    dmSync.payload.players
  );
}

/* --------------------------------------------------- шаг игрока и его таймер */

const cell1 = byId(sync1, 1).cell;
const legal = DIRS.map((dir) => ({ dir, outcome: map.evaluateStep(cell1, dir, 1, occupiedBy(players0, 1)) }));
const preferred = legal.find((d) => d.outcome.kind === 'move') ?? legal.find((d) => d.outcome.kind === 'cross');

const remaining = readyIn(c1, 1);
if (remaining > 1200) {
  const wait = Math.min(remaining + 300, 10_000);
  console.log(`  note  личный таймер игрока 1 ещё идёт, жду ~${Math.ceil(wait / 1000)} c`);
  await sleep(wait);
}

if (preferred) {
  c1.move(preferred.dir);

  if (preferred.outcome.kind === 'move') {
    const target = preferred.outcome.cell;
    const moved = await c1.waitFor(
      (m) => m.type === 'players' && JSON.stringify(byId(m, 1)?.cell) === JSON.stringify(target)
    );
    check(`игрок 1 шагнул на ${preferred.dir} в (${target.x},${target.y})`, Boolean(moved));

    const readyAt = byId(moved, 1).readyAt;
    check(
      'таймер шага стартует после хода',
      Math.abs(readyAt - moved.payload.now - map.GAME_STEP_COOLDOWN_MS) < 1000,
      { readyAt, now: moved.payload.now }
    );

    const seen = await c2.waitFor(
      (m) => m.type === 'players' && JSON.stringify(byId(m, 1)?.cell) === JSON.stringify(target)
    );
    check('игрок 2 видит кубик игрока 1 в реальном времени', Boolean(seen));
    check('чужой таймер шага по-прежнему скрыт', byId(seen, 1).readyAt === 0, byId(seen, 1));

    /* Второй шаг сразу — отказ с моментом, когда шаг вернётся. */
    c1.move(preferred.dir === 'e' ? 'w' : 'e');
    const deniedCooldown = await c1.waitFor((m) => m.type === 'denied');
    check('второй шаг до конца таймера запрещён', deniedCooldown.payload.reason === 'cooldown', deniedCooldown.payload);
    check(
      'отказ называет момент, когда шаг вернётся',
      Math.abs((deniedCooldown.payload.retryAt ?? 0) - readyAt) < 1000,
      { retryAt: deniedCooldown.payload.retryAt, readyAt }
    );

    /* Пауза истекает — шаг возвращается (на этом клиент рисует стрелки). */
    const waitMs = readyIn(c1, 1) + 400;
    if (waitMs > 0 && waitMs < 12_000) {
      await sleep(waitMs);
      const again = pickMove(lastSnapshot(c1).payload.players, 1);
      if (again) {
        c1.move(again.dir);
        const back = await c1.waitFor(
          (m) => m.type === 'players' && JSON.stringify(byId(m, 1)?.cell) === JSON.stringify(again.cell)
        );
        check('пауза в 1.5 секунды истекает — шаг снова доступен', Boolean(back));
        check('новый шаг взводит новый таймер', byId(back, 1).readyAt > readyAt);
      }
    }
  } else {
    const shattered = await c1.waitFor((m) => m.type === 'shatter');
    check('пересечение барьера рассыпает кубик', shattered.payload.playerId === 1, shattered.payload);
    await c1.waitFor(
      (m) => m.type === 'players' && JSON.stringify(byId(m, 1)?.cell) === JSON.stringify(shattered.payload.respawn)
    );
    check('после барьера кубик возвращается на точку возрождения', true);
    check(
      'таймер шага идёт и после рассыпания',
      byId(lastSnapshot(c1), 1).readyAt > 0,
      byId(lastSnapshot(c1), 1)
    );
  }
} else {
  console.log('  skip  шаг игрока 1 проверить нечем: вокруг только стены');
}

/* Отказ на чужой точке возрождения — если игрок 2 стоит рядом с ней. */
const cell2 = byId(sync2, 2).cell;
const reservedDir = DIRS.find(
  (dir) => map.evaluateStep(cell2, dir, 2, occupiedBy(sync2.payload.players, 2)).reason === 'reserved'
);
if (readyIn(c2, 2) <= 0 && reservedDir) {
  c2.move(reservedDir);
  const deniedReserved = await c2.waitFor((m) => m.type === 'denied');
  check(
    'на чужую точку возрождения нельзя',
    deniedReserved.payload.reason === 'reserved',
    deniedReserved.payload
  );
} else {
  console.log('  note  отказ «чужая точка возрождения» проверен юнит-правилами (кубик не рядом)');
}

/* --------------------------------------------------------- ходы мастера */

if (cDm) {
  cDm.move('w');
  const deniedDm = await cDm.waitFor((m) => m.type === 'denied');
  check('мастер не ходит командой игрока', deniedDm.payload.reason === 'spectator', deniedDm.payload);

  const ready1Before = byId(lastSnapshot(c1), 1).readyAt;
  // Клетки берём из последнего снапшота: игрок мог только что сходить.
  const dmStep1 = pickMove(lastSnapshot(cDm).payload.players, 1);

  if (dmStep1) {
    cDm.send({ type: 'dm-move', payload: { playerId: 1, dir: dmStep1.dir } });
    const afterDm = await cDm.waitFor(
      (m) => m.type === 'players' && JSON.stringify(byId(m, 1)?.cell) === JSON.stringify(dmStep1.cell)
    );
    check('мастер двигает чужой кубик', Boolean(afterDm));

    const dmStep2 = pickMove(afterDm.payload.players, 1);
    if (dmStep2) {
      cDm.send({ type: 'dm-move', payload: { playerId: 1, dir: dmStep2.dir } });
      const afterDm2 = await cDm.waitFor(
        (m) => m.type === 'players' && JSON.stringify(byId(m, 1)?.cell) === JSON.stringify(dmStep2.cell)
      );
      check('мастер ходит без ожидания (два шага подряд)', Boolean(afterDm2));
    }

    await sleep(250);
    check(
      'ход мастера не сбрасывает таймер игрока',
      byId(lastSnapshot(c1), 1).readyAt === ready1Before,
      { before: ready1Before, after: byId(lastSnapshot(c1), 1).readyAt }
    );
  } else {
    console.log('  skip  кубик игрока 1 заперт — ходы мастера проверены отказом');
  }
}

/* Позиция переживает переподключение: «сохраняется навсегда». */
const latest = [...c1.log].reverse().find((m) => m.type === 'players');
const expectedCell1 = byId(latest, 1).cell;
c1.close();
const c1again = openGame(p1.cookie);
await waitOpen(c1again);
const resync = await c1again.waitFor((m) => m.type === 'sync');
check(
  'позиция сохраняется после переподключения',
  JSON.stringify(byId(resync, 1).cell) === JSON.stringify(expectedCell1),
  { expected: expectedCell1, actual: byId(resync, 1)?.cell }
);

/* Присутствие: свернул вкладку — остальные видят куб «погасшим». */
c2.send({ type: 'presence', payload: { visible: false } });
const dimmed = await c1again.waitFor(
  (m) => (m.type === 'players' || m.type === 'sync') && byId(m, 2)?.present === false
);
check('скрытая вкладка гасит куб у остальных', byId(dimmed, 2).online === true, byId(dimmed, 2));
c2.send({ type: 'presence', payload: { visible: true } });
const lit = await c1again.waitFor(
  (m) => (m.type === 'players' || m.type === 'sync') && byId(m, 2)?.present === true
);
check('возврат вкладки снова зажигает куб', byId(lit, 2).present === true, byId(lit, 2));
check(
  'без presence клиент считается в комнате',
  byId(lastSnapshot(c1again), 3)?.present === true,
  byId(lastSnapshot(c1again), 3)
);

/* ------------------------------------------- плиты, проход и смерть на пороге */

if (cDm) {
  const dm = cDm;
  const cellsNow = () =>
    map.GAME_PLAYER_IDS.map((pid) => ({ playerId: pid, cell: byId(lastSnapshot(dm), pid).cell }));
  const gateOpenNow = () => map.isGateOpen(cellsNow().map((entry) => ({ cell: entry.cell })));

  /** Путь кубика до цели по тем же правилам, что и на сервере. */
  const pathTo = (from, to, playerId, gateOpen, cells) => {
    const key = (c) => `${c.x}:${c.y}`;
    const occupied = (target) =>
      cells.some((o) => o.playerId !== playerId && o.cell.x === target.x && o.cell.y === target.y);
    const queue = [{ cell: from, dirs: [] }];
    const seen = new Set([key(from)]);
    while (queue.length > 0) {
      const node = queue.shift();
      if (node.cell.x === to.x && node.cell.y === to.y) return node.dirs;
      for (const dir of ['n', 'e', 's', 'w']) {
        const outcome = map.evaluateStep(node.cell, dir, playerId, occupied, gateOpen);
        if (outcome.kind !== 'move') continue;
        if (seen.has(key(outcome.cell))) continue;
        seen.add(key(outcome.cell));
        queue.push({ cell: outcome.cell, dirs: [...node.dirs, dir] });
      }
    }
    return null;
  };

  const dmStep = async (playerId, dir) => {
    const before = cellsNow().find((entry) => entry.playerId === playerId)?.cell;
    dm.send({ type: 'dm-move', payload: { playerId, dir } });
    const msg = await dm
      .waitFor((m) => {
        if (m.type !== 'players') return false;
        const cell = byId(m, playerId)?.cell;
        return cell && (cell.x !== before?.x || cell.y !== before?.y);
      }, 4000)
      .catch(() => null);
    return Boolean(msg);
  };

  const walkTo = async (playerId, target) => {
    for (let guard = 0; guard < 40; guard += 1) {
      const cells = cellsNow();
      const me = cells.find((entry) => entry.playerId === playerId)?.cell;
      if (!me) return false;
      if (me.x === target.x && me.y === target.y) return true;
      const dirs = pathTo(me, target, playerId, gateOpenNow(), cells);
      if (!dirs || dirs.length === 0) return false;
      if (!(await dmStep(playerId, dirs[0]))) return false;
    }
    return false;
  };

  const a1 = map.GAME_PLATES.a1;
  const a2 = map.GAME_PLATES.a2;
  const gate = map.GAME_GATE_CELL;

  const p1OnPlate = await walkTo(1, a1);
  const p2OnPlate = await walkTo(2, a2);
  check('мастер довёл игроков на обе плиты', p1OnPlate && p2OnPlate, cellsNow());
  check('две плиты открыли барьер', gateOpenNow() === true);

  const p3Through = await walkTo(3, gate);
  check('третий кубик прошёл на порог через открытый барьер', p3Through, cellsNow());
  const shatterWhileOpen = dm.log.filter((m) => m.type === 'shatter' && m.payload.playerId === 3).length;
  check('пока барьер открыт, никто не умирает', shatterWhileOpen === 0, shatterWhileOpen);

  // Снимаем одного игрока с плиты — ворота закрываются, а третий стоит на пороге.
  const leftPlate = await dmStep(1, 'w');
  const crushed = leftPlate
    ? await dm.waitFor((m) => m.type === 'shatter' && m.payload.playerId === 3, 4000).catch(() => null)
    : null;
  check('плита отпущена — барьер закрылся', gateOpenNow() === false);
  check('кубик на пороге в момент закрытия умирает', Boolean(crushed), crushed);
  check('смерть случилась на плоскости барьера', crushed?.payload.at?.x === 6.5, crushed?.payload?.at);
  await dm
    .waitFor(
      (m) =>
        m.type === 'players' &&
        JSON.stringify(byId(m, 3)?.cell) === JSON.stringify(crushed?.payload?.respawn)
    )
    .catch(() => null);
  check(
    'после смерти кубик вернулся на свою точку возрождения',
    JSON.stringify(byId(lastSnapshot(dm), 3)?.cell) === JSON.stringify(map.GAME_SPAWNS[3]),
    byId(lastSnapshot(dm), 3)
  );

  /* ------------------------------------------------- телевизор и голос */

  check('телевизор виден мастеру из снапшота', dmSync.payload.tv !== null, dmSync.payload.tv);
  check(
    'состояние телевизора — одна из фаз',
    ['off', 'waking', 'on', 'sleeping'].includes(dmSync.payload.tv?.phase),
    dmSync.payload.tv?.phase
  );
  check(
    'телевизор приходит и игрокам первой комнаты — обзор его не прячет',
    sync1.payload.tv !== null &&
      sync2.payload.tv !== null &&
      typeof sync1.payload.tv?.at?.x === 'number' &&
      typeof sync1.payload.tv?.at?.y === 'number' &&
      ['off', 'waking', 'on', 'sleeping'].includes(sync1.payload.tv?.phase),
    [sync1.payload.tv?.phase, sync1.payload.tv?.at]
  );
  check(
    'взгляд глаз в пределах нормированного вектора',
    Math.abs(dmSync.payload.tv?.look.x ?? 0) <= 1 && Math.abs(dmSync.payload.tv?.look.y ?? 0) <= 1,
    dmSync.payload.tv?.look
  );

  // Локальная база помнит прошлые прогоны: приводим телевизор к «выключен».
  if (dmSync.payload.tv?.phase !== 'off') {
    dm.send({ type: 'tv-release' });
    await sleep(map.GAME_TV_SLEEP_MS + 200);
    dm.send({ type: 'hello' });
    const reset = await dm
      .waitFor((m) => (m.type === 'sync' ? m.payload.tv?.phase === 'off' : false), 5000)
      .catch(() => null);
    check('телевизор усыпляется перед проверкой', Boolean(reset), reset?.payload?.tv);
  }

  // Игрок не может взять телевизор: это существо мастера.
  c1again.send({ type: 'tv-claim' });
  const notMaster = await c1again.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('игроку телевизор не подчиняется', notMaster?.payload?.reason === 'spectator', notMaster?.payload);

  dm.send({ type: 'tv-claim' });
  const waking = await dm
    .waitFor((m) => (m.type === 'players' ? m.payload.tv?.phase === 'waking' : false), 4000)
    .catch(() => null);
  check('клик мастера разбудил телевизор', Boolean(waking), waking?.payload?.tv);
  await sleep(map.GAME_TV_WAKE_MS + 150);
  dm.send({ type: 'hello' });
  const awake = await dm
    .waitFor((m) => (m.type === 'sync' ? m.payload.tv?.phase === 'on' : false), 4000)
    .catch(() => null);
  check('пробуждение переходит в рабочий экран', Boolean(awake), awake?.payload?.tv);
  check('пробуждение длится меньше секунды', map.GAME_TV_WAKE_MS <= 1000);

  check(
    'по умолчанию корпус висит над комнатой B, вне сетки',
    map.isRoomBCell(10, 1) === true &&
      map.isRoomBCell(2, 2) === false &&
      map.isRoomBCell(map.GAME_GATE_CELL.x, map.GAME_GATE_CELL.y) === false &&
      map.GAME_TV_CENTER.y < 0 &&
      map.GAME_TV_CENTER.x >= map.GAME_ROOM_B_X &&
      map.GAME_TV_CENTER.x <= map.GAME_ROOM_B_X + map.GAME_ROOM_SIZE,
    map.GAME_TV_CENTER
  );

  // Взгляд: мастер ведёт глаза, сервер рассылает его зрителям.
  dm.send({ type: 'tv-look', payload: { x: 0.6, y: -0.4 } });
  const look = await dm
    .waitFor((m) => m.type === 'tv-look' && m.payload.x === 0.6, 3000)
    .catch(() => null);
  check('глаза следят за курсором мастера', Boolean(look), look?.payload);
  dm.send({ type: 'hello' });
  const lookSnapshot = await dm
    .waitFor((m) => (m.type === 'sync' ? m.payload.tv?.look?.x === 0.6 : false), 4000)
    .catch(() => null);
  check('взгляд сохраняется в снапшоте', Boolean(lookSnapshot));

  /* Перелёт корпуса: мастер указывает точку карты, а не клетку. Позицию
     хранит сервер, а плавный ход клиент считает по «откуда + когда». */
  dm.send({ type: 'tv-move', payload: { x: 4.37, y: 2.61 } });
  const moved = await dm
    .waitFor((m) => (m.type === 'players' ? Math.abs(m.payload.tv?.at?.x - 4.37) < 0.001 : false), 4000)
    .catch(() => null);
  check('мастер уводит телевизор в точку карты', Boolean(moved), moved?.payload?.tv?.at);
  check(
    'точка не округляется до клетки',
    Math.abs(moved?.payload?.tv?.at?.y - 2.61) < 0.001,
    moved?.payload?.tv?.at
  );
  check(
    'перелёт отдан как «откуда и когда»',
    typeof moved?.payload?.tv?.move?.fromX === 'number' &&
      typeof moved?.payload?.tv?.move?.at === 'number' &&
      moved.payload.tv.move.at > 0,
    moved?.payload?.tv?.move
  );
  check('полёт длится ровно две секунды', map.GAME_TV_MOVE_MS === 2000, map.GAME_TV_MOVE_MS);

  // За край карты корпус не уезжает: точка подрезается по границе мира.
  // Сначала уводим его в середину — проверка не должна зависеть от прошлых
  // запусков, где корпус уже мог остаться у самого края.
  dm.send({ type: 'tv-move', payload: { x: 4.5, y: 2 } });
  await dm
    .waitFor((m) => (m.type === 'players' ? Math.abs(m.payload.tv?.at?.x - 4.5) < 0.001 : false), 4000)
    .catch(() => null);
  const edgeX = map.GAME_WORLD.maxX - map.GAME_TV_RECT.w / 2;
  dm.send({ type: 'tv-move', payload: { x: 999, y: 999 } });
  const clampedMove = await dm
    .waitFor((m) => (m.type === 'players' ? Math.abs(m.payload.tv?.at?.x - edgeX) < 0.001 : false), 4000)
    .catch(() => null);
  check('за край карты корпус не уезжает', Boolean(clampedMove), clampedMove?.payload?.tv?.at);
  // Подрезка точки — чистая функция на общем модуле: проверяем её напрямую,
  // чтобы правило не зависело от того, куда корпус уехал в прошлый раз.
  const clamped = map.clampTvPoint({ x: 999, y: -999 });
  check(
    'точка подрезается по границам мира',
    Math.abs(clamped.x - edgeX) < 1e-9 &&
      Math.abs(clamped.y - (map.GAME_WORLD.minY + map.GAME_TV_RECT.h / 2)) < 1e-9,
    clamped
  );

  // Мусор в координатах и чужой клик отклоняются.
  dm.send({ type: 'tv-move', payload: { x: 'туда', y: 1 } });
  const badMove = await dm.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('нечисловая точка отклоняется', badMove?.payload?.reason === 'bad-message', badMove?.payload);
  c1again.send({ type: 'tv-move', payload: { x: 1, y: 1 } });
  const playerMove = await c1again.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('игроку телевизор не подвинуть', playerMove?.payload?.reason === 'spectator', playerMove?.payload);

  // Позиция не сбрасывается ни засыпанием, ни переподключением.
  dm.send({ type: 'tv-move', payload: { x: 5.5, y: 1.25 } });
  await dm
    .waitFor((m) => (m.type === 'players' ? Math.abs(m.payload.tv?.at?.x - 5.5) < 0.001 : false), 4000)
    .catch(() => null);

  // Эмоция: панель мастера. Сначала уводим с текущей — сервер не рассылает
  // снапшот, если эмоция не изменилась.
  if (awake?.payload?.tv?.emotion === 'angry') {
    dm.send({ type: 'tv-emote', payload: { emotion: 'neutral' } });
    await dm
      .waitFor((m) => (m.type === 'players' ? m.payload.tv?.emotion === 'neutral' : false), 4000)
      .catch(() => null);
  }
  dm.send({ type: 'tv-emote', payload: { emotion: 'angry' } });
  const angry = await dm
    .waitFor((m) => (m.type === 'players' ? m.payload.tv?.emotion === 'angry' : false), 4000)
    .catch(() => null);
  check('эмоция меняется у всех зрителей', Boolean(angry), angry?.payload?.tv?.emotion);

  // Четыре взгляда: каждый принимается, выдуманный — нет.
  const packEmotions = proto.GAME_TV_EMOTIONS;
  check('в паке четыре взгляда', packEmotions.length === 4, packEmotions);
  for (const emotion of packEmotions) {
    if (emotion === 'angry') continue;
    dm.send({ type: 'tv-emote', payload: { emotion } });
    const applied = await dm
      .waitFor((m) => (m.type === 'players' ? m.payload.tv?.emotion === emotion : false), 4000)
      .catch(() => null);
    check(`эмоция «${emotion}» из пака`, Boolean(applied), applied?.payload?.tv?.emotion);
  }
  dm.send({ type: 'tv-emote', payload: { emotion: 'haunted' } });
  const bogus = await dm.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('выдуманная эмоция отклоняется', bogus?.payload?.reason === 'bad-message', bogus?.payload);
  // Возвращаем злость: дальше проверяется, что голос сообщения берётся у текущего взгляда.
  dm.send({ type: 'tv-emote', payload: { emotion: 'angry' } });
  await dm
    .waitFor((m) => (m.type === 'players' ? m.payload.tv?.emotion === 'angry' : false), 4000)
    .catch(() => null);

  const said = 'Привет, жители комнаты';
  dm.send({
    type: 'tv-say',
    payload: {
      runs: [
        { text: 'Привет', color: '#ff5d5d' },
        { text: ', жители комнаты', color: '#7cf0a8' },
      ],
    },
  });
  const tvSay = await dm.waitFor((m) => m.type === 'tv-say', 4000).catch(() => null);
  check('телевизор заговорил', Boolean(tvSay), tvSay?.payload);
  check('куски текста дошли с своими цветами', tvSay?.payload?.runs?.length === 2, tvSay?.payload?.runs);
  check('длина сообщения посчитана по буквам', tvSay?.payload?.chars === said.length, tvSay?.payload?.chars);
  check(
    'текст висит 5 с плюс 0.5 с за букву после 15-й',
    tvSay?.payload?.expiresAt - tvSay?.payload?.startedAt ===
      map.GAME_TV_TEXT_BASE_MS + Math.max(0, said.length - map.GAME_TV_TEXT_FREE_CHARS) * map.GAME_TV_TEXT_PER_CHAR_MS,
    tvSay?.payload?.expiresAt - tvSay?.payload?.startedAt
  );
  check('сообщение говорит голосом текущей эмоции', tvSay?.payload?.emotion === 'angry', tvSay?.payload?.emotion);

  // Текст получают все: игрок в первой комнате видит и глаза, и сообщение.
  const crossRoom = await c1again
    .waitFor((m) => m.type === 'tv-say' && m.payload.chars === said.length, 4000)
    .catch(() => null);
  check(
    'сообщение телевизора видят и из первой комнаты',
    crossRoom !== null && crossRoom.payload.runs?.length > 0,
    crossRoom?.payload?.runs
  );
  check(
    'отдельного «голоса сквозь стены» больше нет',
    c1again.log.every((m) => m.type !== 'tv-voice')
  );

  // Новое сообщение сразу перебивает предыдущее.
  dm.send({ type: 'tv-say', payload: { runs: [{ text: 'новое', color: 'не цвет' }] } });
  const second = await dm
    .waitFor((m) => m.type === 'tv-say' && m.payload.id > (tvSay?.payload?.id ?? 0), 4000)
    .catch(() => null);
  check('новое сообщение заменяет старое', Boolean(second), second?.payload?.id);
  check('чужой цвет приводится к белому', second?.payload?.runs?.[0]?.color === '#f4f8ff', second?.payload?.runs);

  // Освобождение контроля: засыпание, затем белый шум.
  dm.send({ type: 'tv-release' });
  const sleeping = await dm
    .waitFor((m) => (m.type === 'players' ? m.payload.tv?.phase === 'sleeping' : false), 4000)
    .catch(() => null);
  check('крестик усыпляет телевизор', Boolean(sleeping), sleeping?.payload?.tv);
  check('на засыпании текст снимается', sleeping?.payload?.tv?.message === null);
  await sleep(map.GAME_TV_SLEEP_MS + 150);
  dm.send({ type: 'hello' });
  const offline = await dm
    .waitFor((m) => (m.type === 'sync' ? m.payload.tv?.phase === 'off' : false), 5000)
    .catch(() => null);
  check('после засыпания — белый шум', Boolean(offline), offline?.payload?.tv);
  dm.send({ type: 'hello' });
  const savedPos = await dm
    .waitFor(
      (m) => (m.type === 'sync' ? Math.abs(m.payload.tv?.at?.x - 5.5) < 0.001 : false),
      4000
    )
    .catch(() => null);
  check(
    'позиция корпуса переживает засыпание',
    Boolean(savedPos) && Math.abs(savedPos.payload.tv.at.y - 1.25) < 0.001,
    savedPos?.payload?.tv?.at ??
      dm.log.slice(-4).map((m) => [m.type, m.payload?.tv?.at ?? m.payload?.tv?.phase])
  );

  // Мастер ушёл с вкладки — телевизор остаётся без хозяина и засыпает сам.
  dm.send({ type: 'tv-claim' });
  await dm
    .waitFor((m) => (m.type === 'players' ? ['waking', 'on'].includes(m.payload.tv?.phase) : false), 4000)
    .catch(() => null);
  dm.send({ type: 'presence', payload: { visible: false } });
  const abandoned = await dm
    .waitFor((m) => (m.type === 'players' ? m.payload.tv?.phase === 'sleeping' : false), 4000)
    .catch(() => null);
  check('ушёл с вкладки — телевизор засыпает сама', Boolean(abandoned), abandoned?.payload?.tv);
  dm.send({ type: 'presence', payload: { visible: true } });
  await sleep(map.GAME_TV_SLEEP_MS + 150);

  // Управлять выключенным телевизором нельзя.
  dm.send({ type: 'tv-say', payload: { runs: [{ text: 'эй', color: '#f4f8ff' }] } });
  const muted = await dm.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('выключенный телевизор не говорит', muted?.payload?.reason === 'spectator', muted?.payload);

  /* ------------------------------------------------- реплики игроков */

  c1again.send({ type: 'say', payload: { text: '  я тут  ' } });
  const chat = await c3.waitFor((m) => m.type === 'say', 4000).catch(() => null);
  const chatText = (chat?.payload?.runs ?? []).map((run) => run.text).join('');
  check('реплика игрока видна остальным', chatText === 'я тут', chatText);
  check('реплика подписана цветом игрока', chat?.payload?.color === byId(lastSnapshot(dm), 1).color, chat?.payload?.color);
  check(
    'реплика живёт ровно три секунды',
    chat?.payload?.expiresAt - chat?.payload?.startedAt === map.GAME_CHAT_MS && map.GAME_CHAT_MS === 3000,
    chat?.payload?.expiresAt - chat?.payload?.startedAt
  );
  check('реплика привязана к клетке игрока', JSON.stringify(chat?.payload?.cell) === JSON.stringify(byId(lastSnapshot(dm), 1).cell));

  // Реплика игрока режется на ста символах: сервер не даёт писать простыни.
  await sleep(map.GAME_CHAT_COOLDOWN_MS + 120);
  c1again.send({ type: 'say', payload: { text: 'я'.repeat(160) } });
  const long = await c3.waitFor((m) => m.type === 'say' && (m.payload.runs ?? []).length > 0, 4000).catch(() => null);
  const longText = (long?.payload?.runs ?? []).map((run) => run.text).join('');
  check('длинная реплика обрезается до ста символов', longText.length === map.GAME_CHAT_MAX_CHARS && longText.length === 100, longText.length);

  c1again.send({ type: 'say', payload: { text: '   ' } });
  const empty = await c3
    .waitFor((m) => m.type === 'say' && (m.payload.runs ?? []).every((run) => run.text === ''), 1500)
    .catch(() => null);
  check('пустая реплика никуда не уходит', empty === null);

  /* ------------------------------------------ панель мастера: телепорт и разряд */

  const occupiedFrom = (players, playerId) => (cell) =>
    players.some((o) => o.playerId !== playerId && o.cell.x === cell.x && o.cell.y === cell.y);

  /** Допустимая свободная клетка для переноса — ищем по всей карте. */
  const pickTeleportTarget = (players, playerId) => {
    const me = players.find((p) => p.playerId === playerId);
    if (!me) return null;
    const occupied = occupiedFrom(players, playerId);
    // Границы мира дробные (полоса под телевизор сверху) — идём по целым клеткам.
    for (let y = Math.ceil(map.GAME_WORLD.minY); y <= Math.floor(map.GAME_WORLD.maxY); y += 1) {
      for (let x = Math.ceil(map.GAME_WORLD.minX); x <= Math.floor(map.GAME_WORLD.maxX); x += 1) {
        const outcome = map.evaluateTeleport(playerId, me.cell, { x, y }, occupied, false);
        if (outcome.kind === 'ok') return { cell: outcome.cell, from: me.cell };
      }
    }
    return null;
  };

  // Панель есть только у мастера: игроку переносить чужие кубики нельзя.
  c3.send({ type: 'dm-teleport', payload: { playerId: 1, cell: { x: 1, y: 1 } } });
  const playerTeleportDenied = await c3.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check(
    'игрок не может переносить чужой кубик',
    playerTeleportDenied?.payload?.reason === 'spectator',
    playerTeleportDenied?.payload
  );

  // Перенос на допустимую клетку: все видят телепорт, кубик стоит на новой клетке.
  const snapBefore = lastSnapshot(dm).payload.players;
  const target = pickTeleportTarget(snapBefore, 1);
  check('мастеру есть куда перенести кубик 1', Boolean(target), target);
  if (target) {
    dm.send({ type: 'dm-teleport', payload: { playerId: 1, cell: target.cell } });
    const teleported = await c3.waitFor((m) => m.type === 'teleport' && m.payload.playerId === 1, 4000).catch(() => null);
    check('перенос виден всем', Boolean(teleported), teleported?.payload);
    check(
      'в событии есть старая и новая клетка',
      JSON.stringify(teleported?.payload?.from) === JSON.stringify(target.from) &&
        JSON.stringify(teleported?.payload?.to) === JSON.stringify(target.cell),
      teleported?.payload
    );
    check(
      'цвет кубика в событии — его собственный',
      teleported?.payload?.color === byId({ payload: { players: snapBefore } }, 1)?.color
    );
    const afterTeleport = await c3
      .waitFor(
        (m) => m.type === 'players' && JSON.stringify(byId(m, 1)?.cell) === JSON.stringify(target.cell),
        4000
      )
      .catch(() => null);
    check('кубик стоит на клетке переноса', Boolean(afterTeleport), afterTeleport?.payload?.players);
    check(
      'остальные кубики перенос не сдвинул',
      afterTeleport !== null &&
        ['2', '3'].every(
          (id) =>
            JSON.stringify(byId(afterTeleport, Number(id))?.cell) ===
            JSON.stringify(snapBefore.find((p) => p.playerId === Number(id))?.cell)
        ),
      afterTeleport?.payload?.players
    );
  }

  // Стена: в пустоту переносить нечего.
  let wallCell = null;
  for (let y = Math.ceil(map.GAME_WORLD.minY); y <= Math.floor(map.GAME_WORLD.maxY) && !wallCell; y += 1) {
    for (let x = Math.ceil(map.GAME_WORLD.minX); x <= Math.floor(map.GAME_WORLD.maxX) && !wallCell; x += 1) {
      if (!map.isWalkable(x, y)) wallCell = { x, y };
    }
  }
  dm.send({ type: 'dm-teleport', payload: { playerId: 1, cell: wallCell } });
  const wallDenied = await dm.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('перенос в стену отклонён', wallDenied?.payload?.reason === 'wall', wallDenied?.payload);

  // Занятая клетка: два кубика в одной клетке не стоят.
  const snapNow = lastSnapshot(dm).payload.players;
  const other = snapNow.find((p) => p.playerId === 2)?.cell;
  dm.send({ type: 'dm-teleport', payload: { playerId: 1, cell: other } });
  const occupiedDenied = await dm.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('перенос на занятую клетку отклонён', occupiedDenied?.payload?.reason === 'occupied', occupiedDenied?.payload);

  // Чужая точка возрождения — резерв владельца.
  dm.send({ type: 'dm-teleport', payload: { playerId: 1, cell: map.GAME_SPAWNS[2] } });
  const reservedDenied = await dm.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('перенос на чужой резерв отклонён', reservedDenied?.payload?.reason === 'reserved', reservedDenied?.payload);

  // Закрытый барьер: клетка порога — не место для переноса.
  const gateClosed = !map.isGateOpen(lastSnapshot(dm).payload.players);
  dm.send({ type: 'dm-teleport', payload: { playerId: 1, cell: map.GAME_GATE_CELL } });
  const gateDenied = await dm.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  if (gateClosed) {
    check('перенос в закрытый порог отклонён', gateDenied?.payload?.reason === 'gate', gateDenied?.payload);
  } else {
    console.log('  note  барьер открыт — правило порога проверено юнит-правилами');
  }

  // Разряд: молния, смерть и возврат на точку возрождения.
  const killTarget = lastSnapshot(dm).payload.players.find((p) => p.playerId === 3);
  check('кубик 3 на карте — есть кого убить', Boolean(killTarget), killTarget);
  if (killTarget) {
    c3.mark = c3.log.length;
    dm.send({ type: 'dm-kill', payload: { playerId: 3 } });
    const killed = await c3
      .waitFor((m) => m.type === 'shatter' && m.payload.playerId === 3, 4000)
      .catch(() => null);
    check('разряд рассыпает кубик', Boolean(killed), killed?.payload);
    check('эффект помечен молнией', killed?.payload?.kind === 'lightning', killed?.payload);
    check(
      'разряд бьёт в центр клетки кубика',
      killed?.payload?.at?.x === killTarget.cell.x + 0.5 && killed?.payload?.at?.y === killTarget.cell.y + 0.5,
      killed?.payload?.at
    );
    check(
      'возврат — на свою точку возрождения',
      JSON.stringify(killed?.payload?.respawn) === JSON.stringify(map.GAME_SPAWNS[3]),
      killed?.payload?.respawn
    );
    const respawned = await c3
      .waitFor(
        (m) => m.type === 'players' && JSON.stringify(byId(m, 3)?.cell) === JSON.stringify(map.GAME_SPAWNS[3]),
        4000
      )
      .catch(() => null);
    check('кубик вернулся на спавн', Boolean(respawned), respawned?.payload?.players);
  }

  // Игроку убивать некого.
  c3.send({ type: 'dm-kill', payload: { playerId: 2 } });
  const playerKillDenied = await c3.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('игрок не может убивать кубики', playerKillDenied?.payload?.reason === 'spectator', playerKillDenied?.payload);
}

/* --------------------------------------------- радио, кодовый замок, сущность */

if (dm.ok && cDm) {
  /** Мастер ставит кубик в клетку и ждёт, пока снапшот это подтвердит. */
  const put = async (client, playerId, cell) => {
    cDm.mark = cDm.log.length;
    cDm.send({ type: 'dm-teleport', payload: { playerId, cell } });
    const done = await client
      .waitFor(
        (m) => m.type === 'players' && JSON.stringify(byId(m, playerId)?.cell) === JSON.stringify(cell),
        4000
      )
      .catch(() => null);
    if (done === null) {
      const deny = cDm.log.slice(cDm.mark ?? 0).find((m) => m.type === 'denied');
      console.log(`  note  перенос ${playerId} в ${JSON.stringify(cell)} отклонён: ${JSON.stringify(deny?.payload)}`);
    }
    return done !== null;
  };

  /* ---------------------------------------------------------------- радио */

  // Издалека радио не слушается — проверяем, пока оно ещё молчит.
  const awayFromRadio = { x: 0, y: 2 };
  check('кубик 2 стоит далеко от радио', await put(c2, 2, awayFromRadio));
  c2.mark = c2.log.length;
  c2.send({ type: 'radio-use' });
  const radioReach = await c2.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('издалека радио не слушается', radioReach?.payload?.reason === 'reach', radioReach?.payload);

  // Радио могло остаться открытым с прошлого запуска — закрываем и идём дальше.
  const radioSnap = lastSnapshot(cDm)?.payload?.radio;
  if (radioSnap?.active) {
    console.log('  note  радио открыто с прошлого запуска — закрываю');
    cDm.send({ type: 'radio-close' });
    await sleep(300);
  }

  const nearRadio = { x: 11, y: 1 };
  check('кубик 1 подошёл к радио', await put(c1again, 1, nearRadio));

  c1again.send({ type: 'radio-use' });
  const radioOn = await c1again
    .waitFor((m) => (m.type === 'players' ? m.payload.radio?.active === true : false), 4000)
    .catch(() => null);
  check('взаимодействие открывает радио', Boolean(radioOn), radioOn?.payload?.radio);
  check(
    'сессия радио не кончается сама — её закрывает игрок',
    radioOn !== null && radioOn.payload.radio.untilAt === 0,
    radioOn?.payload?.radio
  );
  check('радио помнит, кто за ним сидит', radioOn?.payload?.radio?.by === 1, radioOn?.payload?.radio);
  check(
    'поиск волны стартует вместе с сессией',
    radioOn !== null && Math.abs(radioOn.payload.radio.epoch - radioOn.payload.radio.startedAt) < 5,
    radioOn?.payload?.radio
  );

  // Шкала: игрок крутит её из интерфейса, канал тут же виден всем.
  c1again.send({ type: 'radio-tune', payload: { channel: 4 } });
  const tuned = await c1again
    .waitFor((m) => (m.type === 'players' ? m.payload.radio?.channel === 4 : false), 4000)
    .catch(() => null);
  check('игрок настраивает канал, и его видно всем', Boolean(tuned), tuned?.payload?.radio);

  c1again.mark = c1again.log.length;
  c1again.send({ type: 'radio-tune', payload: { channel: 40 } });
  const badChannel = await c1again.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('канала вне шкалы не существует', badChannel?.payload?.reason === 'bad-message', badChannel?.payload);

  // За радио сидит кубик 1: второму туда нельзя, даже если он подошёл.
  check('кубик 2 тоже подошёл к радио', await put(c2, 2, { x: 11, y: 0 }));
  c2.mark = c2.log.length;
  c2.send({ type: 'radio-use' });
  const radioBusy = await c2.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('пока один сидит за радио, второй ждёт', radioBusy?.payload?.reason === 'busy', radioBusy?.payload);

  c2.mark = c2.log.length;
  c2.send({ type: 'radio-tune', payload: { channel: 2 } });
  const tuneStranger = await c2.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('чужой не крутит шкалу', tuneStranger?.payload?.reason === 'spectator', tuneStranger?.payload);

  // Вышел — радио гаснет и замолкает.
  c1again.mark = c1again.log.length;
  c1again.send({ type: 'radio-close' });
  const radioOff = await c1again
    .waitFor((m) => (m.type === 'players' ? m.payload.radio?.active === false : false), 4000)
    .catch(() => null);
  check('выход из интерфейса гасит радио', Boolean(radioOff), radioOff?.payload?.radio);
  check('за радио снова никто не сидит', radioOff?.payload?.radio?.by === null, radioOff?.payload?.radio);

  // И снова включаем: дальше по сценарию радио должно быть открыто.
  c1again.send({ type: 'radio-use' });
  await c1again
    .waitFor((m) => (m.type === 'players' ? m.payload.radio?.active === true : false), 4000)
    .catch(() => null);

  // Мастер своего кубика не имеет: он называет, чей кубик действует. Так же
  // работает кнопка взаимодействия у него в интерфейсе.
  // Далёкая клетка — любой свободный спавн: позиции кубиков живут между прогонами.
  const busyCells = (lastSnapshot(cDm)?.payload?.players ?? []).map((p) => `${p.cell.x}:${p.cell.y}`);
  const farCell = [0, 1, 2, 3, 4]
    .flatMap((y) => [0, 1, 2, 3, 4].map((x) => ({ x, y })))
    .find((cell) => !busyCells.includes(`${cell.x}:${cell.y}`));
  check('кубик 3 стоит далеко от радио', farCell ? await put(c3, 3, farCell) : true);
  cDm.mark = cDm.log.length;
  cDm.send({ type: 'radio-use', payload: { playerId: 3 } });
  const dmFar = await cDm.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('мастер за далёкий кубик радио не включает', dmFar?.payload?.reason === 'reach', dmFar?.payload);

  // За радио уже сидит кубик 1 — мастер за него просто продолжает сессию.
  cDm.mark = cDm.log.length;
  cDm.send({ type: 'radio-use', payload: { playerId: 1 } });
  const dmSame = await cDm
    .waitFor((m) => (m.type === 'players' ? m.payload.radio?.by === 1 : false), 3000)
    .catch(() => null);
  check('мастер действует тем кубиком, который назвал', Boolean(dmSame), dmSame?.payload?.radio);

  cDm.send({ type: 'radio-tune', payload: { channel: 7 } });
  const dmTune = await cDm
    .waitFor((m) => (m.type === 'players' ? m.payload.radio?.channel === 7 : false), 3000)
    .catch(() => null);
  check('мастер крутит шкалу за того, кто за радио', Boolean(dmTune), dmTune?.payload?.radio);

  // Клик по радио на карте: мастер ничего не выбирал, но у радио стоит кубик 1.
  cDm.mark = cDm.log.length;
  cDm.send({ type: 'radio-use' });
  const dmAuto = await cDm
    .waitFor((m) => (m.type === 'players' ? m.payload.radio?.by === 1 : false), 3000)
    .catch(() => null);
  check('мастер без имени кубика действует тем, кто у радио', Boolean(dmAuto), dmAuto?.payload?.radio);

  // Сессия держится за тем, кто её открыл, а не за тем, кто ближе: кубик 1
  // отошёл — интерфейс всё ещё его, и второй подошедший его не отбирает.
  // Клетка в первой комнате: не спавн (те «зарезервированы») и далеко от радио.
  const awayCell = { x: 2, y: 2 };
  check('кубик 1 отошёл от радио', await put(c1again, 1, awayCell));
  await sleep(250);
  check(
    'ушёл, а сессия осталась за ним',
    lastSnapshot(cDm)?.payload?.radio?.by === 1,
    lastSnapshot(cDm)?.payload?.radio
  );
  check('кубик 2 встал к радио', await put(c2, 2, nearRadio));
  c2.mark = c2.log.length;
  c2.send({ type: 'radio-use' });
  const noTakeover = await c2.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('у второго нажатие сессию не отбирает', noTakeover?.payload?.reason === 'busy', noTakeover?.payload);
  check(
    'сессия так и осталась за кубиком 1',
    lastSnapshot(cDm)?.payload?.radio?.by === 1,
    lastSnapshot(cDm)?.payload?.radio
  );
  check('кубик 2 отходит от радио', await put(c2, 2, awayFromRadio));
  check('кубик 1 вернулся к радио', await put(c1again, 1, nearRadio));

  // Освобождаем радио перед сценарием с замком.
  cDm.send({ type: 'radio-close' });
  await sleep(200);

  /* ----------------------------------------------------------- кодовый замок */

  const padCell = { x: 13, y: 2 };
  check('кубик 1 дошёл до кодового замка', await put(c1again, 1, padCell));

  c1again.send({ type: 'pin-open' });
  const pinOpened = await c1again
    .waitFor((m) => (m.type === 'players' ? m.payload.lock?.owner === 1 : false), 4000)
    .catch(() => null);
  check('замок открывает матрицу только этому игроку', Boolean(pinOpened), pinOpened?.payload?.lock);
  check('ввод начинается с пустого журнала', pinOpened?.payload?.lock?.entry?.length === 0);

  // Панель занята кубиком 1: второй подошедший может нажать «?» сколько угодно —
  // матрица ему не откроется и чужой ввод не сбросится. Соседняя клетка панели
  // (14;2) — порог барьера, туда не встать, поэтому первый кубик отходит сам.
  check('кубик 1 отошёл от панели', await put(c1again, 1, awayCell));
  check('кубик 2 встал к панели', await put(c2, 2, padCell));
  c2.send({ type: 'pin-open' });
  await sleep(400);
  check(
    'второму панель молчит — журнал остаётся за первым',
    lastSnapshot(cDm)?.payload?.lock?.owner === 1,
    lastSnapshot(cDm)?.payload?.lock
  );
  check('кубик 2 отходит от панели', await put(c2, 2, awayFromRadio));
  check('кубик 1 вернулся к панели', await put(c1again, 1, padCell));

  for (const value of [1, 2, 3]) c1again.send({ type: 'pin-press', payload: { value } });
  const wrongEntry = await c1again
    .waitFor((m) => (m.type === 'players' ? m.payload.lock?.entry?.length === 3 : false), 4000)
    .catch(() => null);
  check(
    'нажатия копятся, а дверь закрыта',
    wrongEntry !== null && wrongEntry.payload.lock.solved === false,
    wrongEntry?.payload?.lock
  );
  check(
    'журнал нажатий виден мастеру в реальном времени',
    JSON.stringify(lastSnapshot(cDm)?.payload?.lock?.entry ?? null) === JSON.stringify([1, 2, 3]),
    lastSnapshot(cDm)?.payload?.lock
  );

  for (const value of secrets.GAME_LOCK_CODE) c1again.send({ type: 'pin-press', payload: { value } });
  const pinSolved = await c1again
    .waitFor((m) => (m.type === 'players' ? m.payload.lock?.solved === true : false), 4000)
    .catch(() => null);
  check('код из десяти чисел открывает дверь', Boolean(pinSolved), pinSolved?.payload?.lock);
  check('после решения ввод закрыт', pinSolved?.payload?.lock?.owner === null);

  // Порог второго барьера теперь проходим: шаг с клетки перед ним.
  await sleep(map.GAME_STEP_COOLDOWN_MS + 200);
  c1again.send({ type: 'move', payload: { dir: 'e' } });
  const walked = await c1again
    .waitFor(
      (m) => m.type === 'players' && JSON.stringify(byId(m, 1)?.cell) === JSON.stringify(map.GAME_LOCK_GATE_CELL),
      4000
    )
    .catch(() => null);
  check('открытый кодом барьер пропускает на порог', Boolean(walked), walked?.payload?.players);

  // Мастер сбрасывает головоломку: барьер возвращается прямо сквозь кубик.
  c1again.mark = c1again.log.length;
  cDm.send({ type: 'lock-reset' });
  const reCrushed = await c1again
    .waitFor((m) => m.type === 'shatter' && m.payload.playerId === 1, 4000)
    .catch(() => null);
  check('сброс кода возвращает барьер', Boolean(reCrushed), reCrushed?.payload);
  check('закрывшееся стекло убивает стоящего на пороге', reCrushed?.payload?.kind === 'barrier');
  check(
    'второй барьер бьёт в свою плоскость',
    Math.abs((reCrushed?.payload?.at?.x ?? 0) - map.GAME_LOCK_BARRIER_X) < 0.001,
    reCrushed?.payload?.at
  );
  await sleep(200);
  check(
    'после сброса дверь снова заперта',
    lastSnapshot(cDm)?.payload?.lock?.solved === false,
    lastSnapshot(cDm)?.payload?.lock
  );

  /* ------------------------------------------- мастер за кубик у замка */

  // Кубик 1 после сброса улетел на спавн: мастер за него замок не откроет.
  cDm.mark = cDm.log.length;
  cDm.send({ type: 'pin-open', payload: { playerId: 1 } });
  const dmPinFar = await cDm.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('мастер не открывает замок за далёкий кубик', dmPinFar?.payload?.reason === 'reach', dmPinFar?.payload);

  // А за тот, что стоит у панели, — открывает, даже если игрок офлайн.
  check('кубик 2 подведён к панели', await put(c2, 2, padCell));
  cDm.mark = cDm.log.length;
  cDm.send({ type: 'pin-open', payload: { playerId: 2 } });
  const dmPinOpen = await cDm
    .waitFor((m) => (m.type === 'players' ? m.payload.lock?.owner === 2 : false), 4000)
    .catch(() => null);
  check('мастер открывает матрицу за названный кубик', Boolean(dmPinOpen), dmPinOpen?.payload?.lock);

  cDm.send({ type: 'pin-press', payload: { value: secrets.GAME_LOCK_CODE[0] } });
  const dmPressed = await cDm
    .waitFor((m) => (m.type === 'players' ? m.payload.lock?.entry?.length === 1 : false), 4000)
    .catch(() => null);
  check('мастер жмёт числа за игрока', dmPressed?.payload?.lock?.entry?.[0] === secrets.GAME_LOCK_CODE[0], dmPressed?.payload?.lock);

  c3.mark = c3.log.length;
  c3.send({ type: 'pin-press', payload: { value: secrets.GAME_LOCK_CODE[1] } });
  const strangerPress = await c3.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('чужой кубик в матрицу не лезет', strangerPress?.payload?.reason === 'spectator', strangerPress?.payload);

  // И то же самое без имени кубика: мастер ткнул в панель на карте.
  cDm.mark = cDm.log.length;
  cDm.send({ type: 'pin-open' });
  const dmAutoPin = await cDm
    .waitFor((m) => (m.type === 'players' ? m.payload.lock?.owner === 2 : false), 4000)
    .catch(() => null);
  check(
    'мастер без имени кубика открывает замок тем, кто у панели',
    Boolean(dmAutoPin),
    dmAutoPin?.payload?.lock
  );

  cDm.send({ type: 'pin-close' });
  await sleep(200);
  check(
    'мастер закрыл ввод за игрока',
    lastSnapshot(cDm)?.payload?.lock?.owner === null,
    lastSnapshot(cDm)?.payload?.lock
  );

  /* --------------------------------------------------------- белый шум */

  c3.mark = c3.log.length;
  const toNoise = await put(c3, 3, map.GAME_NOISE_CELL);
  check('мастер ставит кубик на клетку белого шума', toNoise);
  const noiseDeath = await c3
    .waitFor((m) => m.type === 'shatter' && m.payload.playerId === 3, 4000)
    .catch(() => null);
  check('белый шум растворяет кубик', Boolean(noiseDeath), noiseDeath?.payload);
  check('смерть помечена шумом', noiseDeath?.payload?.kind === 'noise', noiseDeath?.payload);
  check(
    'из шума кубик возвращается на точку возрождения',
    JSON.stringify(noiseDeath?.payload?.respawn) === JSON.stringify(map.GAME_SPAWNS[3]),
    noiseDeath?.payload?.respawn
  );

  /* ----------------------------------------------------------- сущность */

  c2.mark = c2.log.length;
  const toBridge = await put(c2, 2, map.GAME_ENTITY_TRIGGER_CELL);
  check('кубик 2 встал на вторую клетку моста', toBridge);
  const entitySays = await c2
    .waitFor((m) => (m.type === 'players' ? Boolean(m.payload.entity?.message) : false), 4000)
    .catch(() => null);
  const entityMessage = entitySays?.payload?.entity?.message ?? null;
  check('сущность замечает кубик и говорит', Boolean(entityMessage), entityMessage);
  check(
    'первая реплика — та, что нужна',
    entityMessage?.text === map.GAME_ENTITY_TEXTS[0] && entityMessage?.stage === 1,
    entityMessage
  );
  check(
    'реплика живёт дольше своей печати',
    entityMessage !== null && entityMessage.expiresAt - entityMessage.startedAt > entityMessage.text.length * map.GAME_ENTITY_TYPE_MS
  );

  c2.mark = c2.log.length;
  c2.send({ type: 'move', payload: { dir: 'n' } });
  const frozen = await c2.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('взгляд держит кубик: уйти с моста нельзя', frozen?.payload?.reason === 'frozen', frozen?.payload);

  const beamMark = c2.log.length;
  const beam = await c2
    .waitFor((m) => (m.type === 'players' ? Boolean(m.payload.entity?.shot) : false), 9000)
    .catch(() => null);
  check('после реплики из глаза уходит луч', Boolean(beam), beam?.payload?.entity?.shot);
  check(
    'луч бьёт в кубик на мосту',
    Array.isArray([beam?.payload?.entity?.shot?.at?.x]) &&
      Math.abs((beam?.payload?.entity?.shot?.at?.x ?? 0) - (map.GAME_ENTITY_TRIGGER_CELL.x + 0.5)) < 0.001,
    beam?.payload?.entity?.shot
  );

  // Кубик не гибнет от самого выстрела: пока узкий луч дошёл и по нему бежит
  // широкая волна, он ещё стоит на мосту — иначе анимацию не увидеть.
  const beamSeenAt = beam?.receivedAt ?? Date.now();
  await sleep(map.GAME_ENTITY_BEAM_MS + 120);
  const earlyDeath = c2.log
    .slice(beamMark)
    .find((m) => m.type === 'shatter' && m.payload.playerId === 2);
  check('от выстрела кубик ещё жив — его добивает вторая волна', !earlyDeath, earlyDeath?.payload);

  const eyeDeath = await c2
    .waitFor((m) => m.type === 'shatter' && m.payload.playerId === 2, 4000)
    .catch(() => null);
  check('луч убивает кубик', Boolean(eyeDeath), eyeDeath?.payload);
  const strikeDelay = (eyeDeath?.receivedAt ?? 0) - beamSeenAt;
  check(
    'смерть наступает в конце второй волны, а не на выстреле',
    strikeDelay >= map.GAME_ENTITY_BEAM_MS + map.GAME_ENTITY_WAVE_MS - 120,
    `${strikeDelay} мс`
  );
  check('смерть помечена глазом', eyeDeath?.payload?.kind === 'eye', eyeDeath?.payload);
  check(
    'до белого шума кубик не доходит — возврат на спавн',
    JSON.stringify(eyeDeath?.payload?.respawn) === JSON.stringify(map.GAME_SPAWNS[2]),
    eyeDeath?.payload?.respawn
  );

  // Второй смертный, пока реплика ещё висит: текст резко меняется.
  check('кубик 3 встал на мост, пока реплика висит', await put(c3, 3, map.GAME_ENTITY_TRIGGER_CELL));
  const secondText = await c3
    .waitFor(
      (m) => (m.type === 'players' ? m.payload.entity?.message?.stage === 2 : false),
      4000
    )
    .catch(() => null);
  check('второй раз сущность пишет «(бесполезно)»', Boolean(secondText), secondText?.payload?.entity?.message);
  check(
    'реплика заменяется, а не копится',
    secondText?.payload?.entity?.message?.text === map.GAME_ENTITY_TEXTS[1],
    secondText?.payload?.entity?.message
  );

  // Казни не теряются: второй в очереди получает свой луч и свою смерть.
  const secondDeath = await c3
    .waitFor((m) => m.type === 'shatter' && m.payload.playerId === 3, 9000)
    .catch(() => null);
  check('второй в очереди тоже умирает от глаза', secondDeath?.payload?.kind === 'eye', secondDeath?.payload);
  check(
    'и возвращается на свой спавн',
    JSON.stringify(secondDeath?.payload?.respawn) === JSON.stringify(map.GAME_SPAWNS[3]),
    secondDeath?.payload?.respawn
  );

  // Третий подряд, пока висит «(бесполезно)»: текст уходит в капс.
  // Клетка моста к этому моменту свободна — третий куб стоит на своём спавне.
  check('кубик 1 тоже вышел на мост', await put(c1again, 1, map.GAME_ENTITY_TRIGGER_CELL));
  const thirdText = await c1again
    .waitFor((m) => (m.type === 'players' ? m.payload.entity?.message?.stage === 3 : false), 4000)
    .catch(() => null);
  check(
    'третий получает «(БЕСПОЛЕЗНО)» капсом',
    thirdText?.payload?.entity?.message?.text === map.GAME_ENTITY_TEXTS[2],
    thirdText?.payload?.entity?.message
  );
}

const pingAt = Date.now();
c1again.send({ type: 'ping' });
const pong = await c1again.waitFor((m) => m.type === 'pong');
check('сервер отдаёт время для синхронизации тика', Math.abs(pong.payload.now - pingAt) < 5000, pong.payload);

[c1again, c2, c3, cDm].filter(Boolean).forEach((client) => client.close());

/* --------------------------------------------------------------- правила */

check('стена: из комнаты в пустоту', map.evaluateStep({ x: 0, y: 0 }, 'n', 1, free).kind === 'blocked');
check(
  'барьер: шаг в клетку барьера = пересечение',
  map.evaluateStep({ x: 5, y: 2 }, 'e', 1, free).kind === 'cross'
);
check('барьер: плоскость на x=6.5', map.evaluateStep({ x: 5, y: 2 }, 'e', 1, free).at?.x === 6.5);
check(
  'за плоскостью — вторая комната',
  map.evaluateStep({ x: 7, y: 2 }, 'e', 1, free, true).cell?.x === 8 &&
    map.isWalkable(12, 4) === true &&
    map.isWalkable(13, 4) === false
);

/* Телепорт мастера: правила те же, что и на сервере. */
check(
  'телепорт: свободная клетка принимается',
  map.evaluateTeleport(1, { x: 2, y: 2 }, { x: 3, y: 2 }, free, false).kind === 'ok'
);
check(
  'телепорт: стена не принимается',
  map.evaluateTeleport(1, { x: 2, y: 2 }, { x: 13, y: 4 }, free, false).reason === 'wall'
);
check(
  'телепорт: занятая клетка не принимается',
  map.evaluateTeleport(1, { x: 2, y: 2 }, { x: 3, y: 2 }, (cell) => cell.x === 3, false).reason === 'occupied'
);
check(
  'телепорт: на свою же клетку нельзя',
  map.evaluateTeleport(1, { x: 2, y: 2 }, { x: 2, y: 2 }, free, false).reason === 'occupied'
);
check(
  'телепорт: чужой резерв не принимается',
  map.evaluateTeleport(1, { x: 2, y: 2 }, map.GAME_SPAWNS[2], free, false).reason === 'reserved'
);
check(
  'телепорт: свой резерв можно',
  map.evaluateTeleport(1, { x: 2, y: 2 }, map.GAME_SPAWNS[1], free, false).kind === 'ok'
);
check(
  'телепорт: закрытый порог не принимается',
  map.evaluateTeleport(1, { x: 2, y: 2 }, map.GAME_GATE_CELL, free, false).reason === 'gate'
);
check(
  'телепорт: открытый порог можно',
  map.evaluateTeleport(1, { x: 2, y: 2 }, map.GAME_GATE_CELL, free, true).kind === 'ok'
);
check(
  'телепорт: дробная клетка не принимается',
  map.evaluateTeleport(1, { x: 2, y: 2 }, { x: 1.5, y: 2 }, free, false).reason === 'wall'
);

/* Плиты: две в первой комнате открывают барьер вдвоём, одна во второй — в одиночку. */
const onCells = (...cells) => cells.map((cell) => ({ cell }));
check('барьер закрыт, пока плиты пусты', map.isGateOpen([]) === false);
check(
  'две плиты первой комнаты открывают барьер',
  map.isGateOpen(onCells(map.GAME_PLATES.a1, map.GAME_PLATES.a2)) === true
);
check(
  'одна плита первой комнаты не открывает',
  map.isGateOpen(onCells(map.GAME_PLATES.a1)) === false
);
check(
  'плита второй комнаты открывает в одиночку',
  map.isGateOpen(onCells(map.GAME_PLATES.b1)) === true
);
check('плиты стоят там, где задумано', 
  map.plateAt(4, 0) === 'a1' && map.plateAt(4, 4) === 'a2' && map.plateAt(8, 4) === 'b1');
check(
  'открытый барьер пускает на порог',
  map.evaluateStep({ x: 5, y: 2 }, 'e', 1, free, true).kind === 'move'
);
check(
  'закрытый барьер убивает на пороге',
  map.crushedByGate([
    { playerId: 1, cell: { x: 4, y: 0 } },
    { playerId: 2, cell: { x: 6, y: 2 } },
    { playerId: 3, cell: { x: 4, y: 4 } },
  ]) === null
);
check(
  'без плит порог убивает',
  map.crushedByGate([
    { playerId: 1, cell: { x: 1, y: 1 } },
    { playerId: 2, cell: { x: 6, y: 2 } },
    { playerId: 3, cell: { x: 1, y: 3 } },
  ]) === 2
);
check('коридор проходим', map.evaluateStep({ x: 4, y: 2 }, 'e', 1, free).kind === 'move');
check(
  'чужой спавн закрыт',
  map.evaluateStep({ x: 1, y: 1 }, 'w', 2, free).kind === 'blocked' &&
    map.evaluateStep({ x: 1, y: 1 }, 'w', 2, free).reason === 'reserved'
);
check('свой спавн открыт', map.evaluateStep({ x: 1, y: 2 }, 'w', 2, free).kind === 'move');
check(
  'занятая клетка',
  map.evaluateStep({ x: 1, y: 1 }, 'e', 1, (cell) => cell.x === 2 && cell.y === 1).kind === 'blocked'
);
check(
  'диагонали отсутствуют',
  map.GAME_DIRS.every((d) => Math.abs(d.dx) + Math.abs(d.dy) === 1) && map.GAME_DIRS.length === 4
);
check('пауза между шагами — одна секунда', map.GAME_STEP_COOLDOWN_MS === 1_000);
const CD = map.GAME_STEP_COOLDOWN_MS;
check('таймер шага — личный, от момента хода', map.moveReadyAt(1_000) === 1_000 + CD);
check('кубик, который ещё не ходил, готов сразу', map.moveReadyAt(0) === 0);
check('готовность шага до конца таймера', map.isMoveReady(1_000 + CD - 1, 1_000) === false);
check('готовность шага после таймера', map.isMoveReady(1_000 + CD, 1_000) === true);
check(
  'прогресс кольца: половина паузы — половина кольца',
  Math.abs(map.readyProgress(1_000 + CD / 2, 1_000 + CD) - 0.5) < 1e-9
);
check(
  'три точки возрождения слева',
  map.GAME_SPAWNS[1].x === 0 && map.GAME_SPAWNS[2].y === 2 && map.GAME_SPAWNS[3].y === 3
);

/* ------------------------------------------------------------------ обзор */

const eyeRoomA = map.visionFrom({ x: 2, y: 2 });
check('обзор: игрок видит свою клетку', eyeRoomA.has('2:2'));
check('обзор: радиус десять клеток', map.GAME_VISION_RADIUS === 10);
check('обзор: не видно за барьером', !eyeRoomA.has('8:2') && !eyeRoomA.has('9:2'), [...eyeRoomA].length);
check('обзор: чужая комната не просвечивает', !eyeRoomA.has('11:1'), [...eyeRoomA].length);
check(
  'обзор: поле зрения индивидуально',
  map.visionFrom({ x: 2, y: 2 }).size !== map.visionFrom({ x: 11, y: 1 }).size
);
const eyeRoomB = map.visionFrom({ x: 11, y: 1 });
check('обзор: из второй комнаты видно её саму', eyeRoomB.has('11:1') && eyeRoomB.has('9:0'));
check('обзор: из второй комнаты не видно первую', !eyeRoomB.has('2:2') && !eyeRoomB.has('1:1'));
check(
  'обзор: клетки за стенами не попадают в обзор',
  [...eyeRoomA].every((key) => {
    const [x, y] = key.split(':').map(Number);
    return map.isWalkable(x, y);
  })
);
const eyeOpenGate = map.visionFrom({ x: 4, y: 2 }, map.GAME_VISION_RADIUS, true);
const eyeClosedGate = map.visionFrom({ x: 4, y: 2 }, map.GAME_VISION_RADIUS, false);
check('обзор: закрытый барьер держит обзор в комнате', !eyeClosedGate.has('7:2') && !eyeClosedGate.has('9:2'));
check(
  'обзор: открытые ворота открывают проход',
  eyeOpenGate.has('5:2') && eyeOpenGate.has('7:2') && eyeOpenGate.has('9:2'),
  [...eyeOpenGate]
);
check('обзор: за открытыми воротами видно дальше', eyeOpenGate.size > eyeClosedGate.size);
check(
  'обзор: дальше десяти клеток света нет',
  [...eyeRoomA].every((key) => {
    const [x, y] = key.split(':').map(Number);
    return Math.hypot(x + 0.5 - 2.5, y + 0.5 - 2.5) <= map.GAME_VISION_RADIUS;
  })
);
check(
  'обзор: свет упирается в стены, а не огибает их',
  [...eyeRoomA].every((key) => {
    const [x, y] = key.split(':').map(Number);
    return map.isWalkable(x, y);
  })
);
// Из угла комнаты видно не всю комнату: стены дают тень, угол за стеной тёмный.
const eyeCorner = map.visionFrom({ x: 0, y: 0 });
check('обзор: из угла комнаты виден коридор через проём', eyeCorner.has('4:2') && eyeCorner.has('5:2'));
check('обзор: из угла комнаты не видно за закрытым барьером', !eyeCorner.has('8:2'));
const poly = map.visionPolygonFrom({ x: 2, y: 2 });
check('обзор: круг света — замкнутый многоугольник', Array.isArray(poly) && poly.length > 60, poly.length);
check(
  'обзор: стены обрезают круг света',
  poly.every((point) => map.isWalkable(Math.floor(point.x), Math.floor(point.y)) || Math.floor(point.x) === 6),
  poly.length
);

/* --------------------------------------------------- новая часть локации */

check(
  'радио стоит в правом верхнем углу второй комнаты',
  map.GAME_RADIO_CELL.x === 12 && map.GAME_RADIO_CELL.y === 0,
  map.GAME_RADIO_CELL
);
check('на клетку радио не встать', !map.isWalkable(12, 0) && map.isRadioCell(12, 0));
check(
  'радио стоит на полу комнаты, а не в вырезе стены',
  map.isFloorCell(12, 0) && map.isFloorCell(11, 0) && !map.isFloorCell(13, 0)
);
check(
  'мебель не держит свет: клетка радио в поле зрения',
  map.blocksVision(12, 0) === false && map.blocksVision(13, 1) === true
);
check(
  'из второй комнаты видно клетку с радио',
  map.visionFrom({ x: 11, y: 1 }, map.GAME_VISION_RADIUS, true, true).has('12:0')
);
check(
  'поле зрения считается и из точки мира (смерть кубика)',
  map.visionFromPoint({ x: 0.5, y: 2.5 }, map.GAME_VISION_RADIUS, false, false).has('0:2') &&
    map.visionPolygonFromPoint({ x: 0.5, y: 2.5 }, map.GAME_VISION_RADIUS, false, false).length === 240
);
check(
  'рядом с радио — только соседние клетки',
  map.isNearRadio({ x: 11, y: 1 }) && !map.isNearRadio({ x: 9, y: 1 }) && !map.isNearRadio({ x: 12, y: 2 })
);
check(
  'второй коридор идёт по центру второй комнаты',
  map.isWalkable(13, 2) && map.isWalkable(14, 2) && map.isWalkable(15, 2) && !map.isWalkable(13, 1)
);
check('третья комната — три на три', map.isRoomCCell(16, 1) && map.isRoomCCell(18, 3) && !map.isRoomCCell(15, 2));
check(
  'мост — шесть клеток вверх, шестая — белый шум',
  map.GAME_BRIDGE_YS.length === 6 &&
    map.isWalkable(17, 0) &&
    map.isWalkable(17, -5) &&
    map.isNoiseCell(17, -5) &&
    !map.isWalkable(17, -6)
);
check(
  'вторая клетка моста будит сущность',
  map.GAME_ENTITY_TRIGGER_CELL.x === 17 && map.GAME_ENTITY_TRIGGER_CELL.y === -1
);
check(
  'до белого шума от сущности — четыре клетки',
  map.GAME_ENTITY_TRIGGER_CELL.y - map.GAME_NOISE_CELL.y === 4
);
check(
  'сущность висит по другую сторону моста',
  map.GAME_ENTITY_CENTER.x - 0.9 > map.GAME_BRIDGE_X + 0.5 && map.GAME_ENTITY_CENTER.x >= map.GAME_BRIDGE_X + 2
);
check(
  'реплика печатается вдвое быстрее, а казнь идёт вдвое медленнее',
  map.GAME_ENTITY_TYPE_MS === 46 && map.GAME_ENTITY_BEAM_MS === 520 && map.GAME_ENTITY_DEATH_SPEED === 2
);
check(
  'второй барьер стоит в центре своего порога',
  map.GAME_LOCK_BARRIER_X === map.GAME_LOCK_GATE_CELL.x + 0.5 &&
    map.isLockGateCell(14, 2) &&
    !map.isLockGateCell(6, 2)
);
check(
  'закрытый кодом порог — смерть, открытый — шаг',
  map.evaluateStep({ x: 13, y: 2 }, 'e', 1, free, false, false).kind === 'cross' &&
    map.evaluateStep({ x: 13, y: 2 }, 'e', 1, free, false, true).kind === 'move'
);
check(
  'пересечение второго барьера бьёт в его плоскость',
  map.evaluateStep({ x: 13, y: 2 }, 'e', 1, free, false, false).at.x === map.GAME_LOCK_BARRIER_X
);
check(
  'телепорт в закрытый замком порог запрещён',
  map.evaluateTeleport(1, { x: 13, y: 2 }, { x: 14, y: 2 }, free, false, false).kind === 'blocked' &&
    map.evaluateTeleport(1, { x: 13, y: 2 }, { x: 14, y: 2 }, free, false, true).kind === 'ok'
);
check(
  'на клетку радио мастер тоже не переносит',
  map.evaluateTeleport(1, { x: 11, y: 1 }, { x: 12, y: 0 }, free, false, false).reason === 'wall'
);
check(
  'стекло второго барьера убивает стоящего на пороге',
  map.crushedByLock([{ playerId: 1, cell: { x: 14, y: 2 } }], false) === 1 &&
    map.crushedByLock([{ playerId: 1, cell: { x: 14, y: 2 } }], true) === null
);
check(
  'закрытый второй барьер держит обзор',
  !map.visionFrom({ x: 13, y: 2 }, map.GAME_VISION_RADIUS, false, false).has('17:2') &&
    map.visionFrom({ x: 13, y: 2 }, map.GAME_VISION_RADIUS, false, true).has('17:2')
);
check(
  'мир вырос до третьей комнаты и белого шума',
  map.GAME_WORLD.maxX >= 19 && map.GAME_WORLD.minY <= -5
);
check(
  'панель замка трогают только из туннеля',
  !map.isNearLockPad({ x: 12, y: 2 }) &&
    !map.isNearLockPad({ x: 12, y: 1 }) &&
    map.isTunnelCell({ x: 13, y: 2 }) &&
    map.isNearLockPad({ x: 13, y: 2 }) &&
    map.isNearLockPad({ x: 14, y: 2 }) &&
    !map.isNearLockPad({ x: 11, y: 2 })
);
check(
  'поиск волны: сигнал детерминирован и живёт в шкале',
  (() => {
    const a = morse.radioSignalAt(1_700_000_000_000, 1_700_000_003_000);
    const b = morse.radioSignalAt(1_700_000_000_000, 1_700_000_003_000);
    const c = morse.radioSignalAt(1_700_000_000_000, 1_700_000_013_000);
    const inside = (s) =>
      Number.isInteger(s.channel) && s.channel >= 0 && s.channel < morse.GAME_RADIO_CHANNELS &&
      Number.isInteger(s.value) && s.value >= 1 && s.value <= 99;
    return (
      a.channel === b.channel &&
      a.value === b.value &&
      inside(a) &&
      inside(c) &&
      c.index === a.index + 1 &&
      c.untilAt - a.untilAt === morse.GAME_RADIO_SIGNAL_MS &&
      (a.channel !== c.channel || a.value !== c.value)
    );
  })()
);
check(
  'код замка — ровно тот, что просил мастер',
  JSON.stringify(secrets.GAME_LOCK_CODE) === JSON.stringify([13, 12, 4, 30, 9, 17, 6, 15, 16, 30]) &&
    map.GAME_LOCK_CODE === undefined &&
    map.GAME_LOCK_LENGTH === secrets.GAME_LOCK_CODE.length
);
check(
  'текст морзянки в клиенте только зашифрованным, а в воркере — открытым',
  typeof morse.radioText === 'function' &&
    morse.radioText() === secrets.GAME_RADIO_TEXT &&
    !JSON.stringify(map).includes('учцсмо')
);
check(
  'все числа кода есть в матрице',
  secrets.GAME_LOCK_CODE.every((value) => value >= 1 && value <= map.GAME_LOCK_MAX_VALUE)
);

/* ------------------------------------------------------------- морзянка */

const signals = morse.radioSignals();
check('морзянка: сигналов много', signals.length > 150, signals.length);
check(
  'морзянка: передача идёт десятки секунд',
  morse.radioTransmissionMs() > 30_000 && morse.radioTransmissionMs() < 90_000,
  morse.radioTransmissionMs()
);
check(
  'морзянка: сигналы идут по порядку и не накладываются',
  signals.every((signal, index) => index === 0 || signal.at >= signals[index - 1].at + signals[index - 1].dur)
);
check(
  'морзянка: тире ровно втрое длиннее точки',
  signals.find((s) => s.tone === 'dash').dur === signals.find((s) => s.tone === 'dot').dur * 3
);
check('морзянка: первая буква «Т» — это тире', signals[0].tone === 'dash' && signals[0].at === 0);
check(
  'морзянка: лампочка горит в начале сигнала и гаснет в паузе',
  morse.morseLampOn(10) === true &&
    morse.morseLampOn(signals[0].dur + 10) === false &&
    morse.morseLampOn(-5) === false
);
check(
  'морзянка: номер сигнала растёт со временем',
  morse.morseSignalIndexAt(0) === 0 &&
    morse.morseSignalIndexAt(signals[1].at) === 2 &&
    morse.morseSignalIndexAt(morse.radioTransmissionMs()) === signals.length
);
check(
  'текст радио передан без правок',
  morse.radioText().startsWith('Т учцсмо, ихпм ця ымцдиьа') &&
    morse.radioText().endsWith('Удфтпа: пожалуиста'),
  morse.radioText()
);

/*
 * Экранчик радио: число видно только на живой частоте. Сигнал ушёл — на экране
 * остаётся ПРЕЖНЕЕ число, а не значение следующего канала: раньше оно
 * проступало на полсекунды, пока гасло.
 */
let screen = morse.stepRadioScreen(null, { channel: 3, value: 42 }, 3);
check('радио: на живой частоте число видно', screen.tuned && screen.shown === 42, screen);
screen = morse.stepRadioScreen(screen.shown, { channel: 7, value: 88 }, 3);
check(
  'радио: сигнал ушёл — на экране прежнее число, а не следующее',
  !screen.tuned && screen.shown === 42,
  screen
);
screen = morse.stepRadioScreen(screen.shown, { channel: 7, value: 88 }, 7);
check('радио: настроился на новый канал — видно его число', screen.tuned && screen.shown === 88, screen);
screen = morse.stepRadioScreen(null, { channel: 1, value: 5 }, 4);
check('радио: пока ничего не нашёл — экран пуст', !screen.tuned && screen.shown === null, screen);

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length) {
  console.log(failures.map((f) => ` - ${f}`).join('\n'));
  process.exitCode = 1;
}
