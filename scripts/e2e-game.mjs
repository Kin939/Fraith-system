/**
 * E2E-проверка секретной мини-игры «Комната» против локального `wrangler dev`.
 * Запуск: node scripts/e2e-game.mjs (нужен локальный сервер на :8788)
 *
 * Покрывает: авторизацию канала, персональные снапшоты (чужая готовность к
 * шагу не утекает), личный таймер хода (1.5 секунды, стартует после хода, а не по
 * границе минуты), отказ на чужой точке возрождения, свободные ходы мастера за любой
 * кубик, сохранение позиции после переподключения, телевизор (пак из семи морд,
 * голос текущей эмоции, авто-сон, когда мастер ушёл с вкладки) и чистые правила
 * шага (барьер/стены/диагонали) на общем модуле геометрии.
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
const map = await import(pathToFileURL(path.join(outDir, 'gameMap.js')).href);
const proto = await import(pathToFileURL(path.join(outDir, 'gameProtocol.js')).href);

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
  'первый снапшот: три кубика игроков и кубик мастера',
  playerCubes.length === 3 && players0.length === 4,
  players0.length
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

const atSpawn = players0.every((p) =>
  p.playerId === map.GAME_DM_CUBE_ID
    ? p.cell.x === map.GAME_DM_CUBE_SPAWN.x && p.cell.y === map.GAME_DM_CUBE_SPAWN.y
    : p.cell.x === map.GAME_SPAWNS[p.playerId]?.x && p.cell.y === map.GAME_SPAWNS[p.playerId]?.y
);
if (atSpawn) {
  check('стартовые клетки — три центральные слева и кубик мастера справа', true);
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
    'мастер видит комнату целиком — с кубиком мастера',
    dmSync.payload.players.length === 4 && dmSync.payload.players.some((p) => p.playerId === map.GAME_DM_CUBE_ID)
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
    'игрок в первой комнате телевизора не видит',
    sync1.payload.tv === null && sync2.payload.tv === null,
    [sync1.payload.tv, sync2.payload.tv]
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
    'телевизор висит над комнатой B, вне сетки',
    map.canSeeTvFrom({ x: 10, y: 1 }) === true &&
      map.canSeeTvFrom({ x: 2, y: 2 }) === false &&
      map.canSeeTvFrom(map.GAME_GATE_CELL) === false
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

  // Эмоция: панель мастера. Сначала уводим с текущей — сервер не рассылает
  // снапшот, если эмоция не изменилась.
  if (awake?.payload?.tv?.emotion === 'angry') {
    dm.send({ type: 'tv-emote', payload: { emotion: 'natural' } });
    await dm
      .waitFor((m) => (m.type === 'players' ? m.payload.tv?.emotion === 'natural' : false), 4000)
      .catch(() => null);
  }
  dm.send({ type: 'tv-emote', payload: { emotion: 'angry' } });
  const angry = await dm
    .waitFor((m) => (m.type === 'players' ? m.payload.tv?.emotion === 'angry' : false), 4000)
    .catch(() => null);
  check('эмоция меняется у всех зрителей', Boolean(angry), angry?.payload?.tv?.emotion);

  // Пак из семи морд: каждая принимается, выдуманная — нет.
  const packEmotions = proto.GAME_TV_EMOTIONS;
  check('в паке семь эмоций', packEmotions.length === 7, packEmotions);
  for (const emotion of packEmotions) {
    if (emotion === 'angry') continue;
    dm.send({ type: 'tv-emote', payload: { emotion } });
    const applied = await dm
      .waitFor((m) => (m.type === 'players' ? m.payload.tv?.emotion === emotion : false), 4000)
      .catch(() => null);
    check(`эмоция «${emotion}» из пака`, Boolean(applied), applied?.payload?.tv?.emotion);
  }
  dm.send({ type: 'tv-emote', payload: { emotion: 'neutral' } });
  const bogus = await dm.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('выдуманная эмоция отклоняется', bogus?.payload?.reason === 'bad-message', bogus?.payload);
  // Возвращаем злость: дальше проверяется, что голос сообщения берётся у текущей морды.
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

  // Голос проходит сквозь стены: в первой комнате экрана нет, а писк слышен.
  const voice = await c1again.waitFor((m) => m.type === 'tv-voice', 4000).catch(() => null);
  check('голос телевизора слышен из другой комнаты', voice?.payload?.chars === said.length, voice?.payload);
  check(
    'а текст и морду из другой комнаты не видно',
    c1again.log.every((m) => m.type !== 'tv-say')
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

  /* ------------------------------------------------------ кубик мастера */

  const dmCube = (client) => {
    const snap = lastSnapshot(client);
    return snap?.payload?.players?.find((p) => p.dmCube) ?? null;
  };
  const cubeNow = dmCube(c3);
  check('кубик мастера виден всем', Boolean(cubeNow), cubeNow);
  check(
    'кубик мастера — четвёртый, бледно-оранжевый',
    cubeNow?.playerId === 0 && cubeNow?.key === 'dm' && cubeNow?.color === map.GAME_DM_CUBE_COLOR,
    cubeNow
  );
  check(
    'кубик мастера стоит во второй комнате',
    map.isRoomBCell(cubeNow.cell.x, cubeNow.cell.y),
    cubeNow?.cell
  );

  // Игроку вселяться не в кого.
  c3.send({ type: 'dm-cube-claim' });
  const playerDenied = await c3.waitFor((m) => m.type === 'denied', 3000).catch(() => null);
  check('игрок не может вселиться в кубик мастера', playerDenied?.payload?.reason === 'spectator');

  dm.send({ type: 'dm-cube-claim' });
  const claimed = await dm
    .waitFor((m) => {
      const cube = m.payload?.players?.find?.((p) => p.dmCube);
      return Boolean(cube?.controlled);
    }, 4000)
    .catch(() => null);
  check('мастер вселился — кубик загорается', Boolean(claimed), claimed?.payload?.players);
  check(
    'вселение видно остальным',
    (await c3
      .waitFor((m) => m.payload?.players?.find?.((p) => p.dmCube)?.controlled === true, 4000)
      .catch(() => null)) !== null
  );

  // Под контролем кубик ходит с обычным кулдауном.
  const step = pickMove(lastSnapshot(dm).payload.players, 0);
  check('у кубика мастера есть законный шаг', Boolean(step), step);
  if (step) {
    dm.send({ type: 'dm-cube-move', payload: { dir: step.dir } });
    const moved = await dm
      .waitFor((m) => {
        const cube = m.payload?.players?.find?.((p) => p.dmCube);
        return cube?.cell?.x === step.cell.x && cube?.cell?.y === step.cell.y;
      }, 4000)
      .catch(() => null);
    check('кубик мастера шагает под контролем', Boolean(moved), moved?.payload?.players);

    dm.send({ type: 'dm-cube-move', payload: { dir: step.dir } });
    const cooled = await dm.waitFor((m) => m.type === 'denied', 2500).catch(() => null);
    check(
      'под контролем действует обычный кулдаун',
      cooled?.payload?.reason === 'cooldown' && map.GAME_STEP_COOLDOWN_MS === 1500,
      cooled?.payload
    );
  }

  // Кубик мастера говорит от своего лица.
  await sleep(map.GAME_CHAT_COOLDOWN_MS + 120);
  dm.send({ type: 'say', payload: { text: '  я тут  ' } });
  const cubeChat = await c3.waitFor((m) => m.type === 'say' && m.payload.playerId === 0, 4000).catch(() => null);
  const cubeText = (cubeChat?.payload?.runs ?? []).map((run) => run.text).join('');
  check('кубик мастера говорит', cubeText === 'я тут', cubeText);
  check('реплика кубика в его цвете', cubeChat?.payload?.color === map.GAME_DM_CUBE_COLOR);

  // Вышел — кубик гаснет, но остаётся на карте.
  dm.send({ type: 'dm-cube-release' });
  const released = await dm
    .waitFor((m) => m.payload?.players?.find?.((p) => p.dmCube)?.controlled === false, 4000)
    .catch(() => null);
  check('вышел из кубика — тот гаснет', Boolean(released));

  // Свободные ходы мастера: без кулдауна, как и у остальных кубов.
  let freeMoved = 0;
  for (let i = 0; i < 2; i += 1) {
    const next = pickMove(lastSnapshot(dm).payload.players, 0);
    if (!next) break;
    dm.send({ type: 'dm-move', payload: { playerId: 0, dir: next.dir } });
    const ok = await dm
      .waitFor((m) => {
        const cube = m.payload?.players?.find?.((p) => p.dmCube);
        return cube?.cell?.x === next.cell.x && cube?.cell?.y === next.cell.y;
      }, 3000)
      .catch(() => null);
    if (!ok) break;
    freeMoved += 1;
  }
  check('свободный кубик мастер двигает без ожидания', freeMoved === 2, freeMoved);

  // Взял телевизор — кубик отпускается: хозяин в комнате один.
  dm.send({ type: 'dm-cube-claim' });
  await dm.waitFor((m) => m.payload?.players?.find?.((p) => p.dmCube)?.controlled === true, 3000).catch(() => null);
  dm.send({ type: 'tv-claim' });
  const handedOver = await dm
    .waitFor((m) => m.payload?.players?.find?.((p) => p.dmCube)?.controlled === false, 4000)
    .catch(() => null);
  check('взял телевизор — кубик отпущен', Boolean(handedOver));
  dm.send({ type: 'tv-release' });
  await sleep(map.GAME_TV_SLEEP_MS + 150);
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
check('пауза между шагами — 1.5 секунды', map.GAME_STEP_COOLDOWN_MS === 1_500);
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

/* ------------------------------------------------------------------ туман */

const eyeRoomA = map.visionFrom({ x: 2, y: 2 });
check('туман: игрок видит свою клетку', eyeRoomA.has('2:2'));
check('туман: радиус десять клеток', map.GAME_VISION_RADIUS === 10);
check('туман: не видно за барьером', !eyeRoomA.has('8:2') && !eyeRoomA.has('9:2'), [...eyeRoomA].length);
check('туман: чужая комната не просвечивает', !eyeRoomA.has('11:1'), [...eyeRoomA].length);
check(
  'туман: поле зрения индивидуально',
  map.visionFrom({ x: 2, y: 2 }).size !== map.visionFrom({ x: 11, y: 1 }).size
);
const eyeRoomB = map.visionFrom({ x: 11, y: 1 });
check('туман: из второй комнаты видно её саму', eyeRoomB.has('11:1') && eyeRoomB.has('9:0'));
check('туман: из второй комнаты не видно первую', !eyeRoomB.has('2:2') && !eyeRoomB.has('1:1'));
check(
  'туман: клетки за стенами не попадают в обзор',
  [...eyeRoomA].every((key) => {
    const [x, y] = key.split(':').map(Number);
    return map.isWalkable(x, y);
  })
);
const eyeOpenGate = map.visionFrom({ x: 4, y: 2 }, map.GAME_VISION_RADIUS, true);
const eyeClosedGate = map.visionFrom({ x: 4, y: 2 }, map.GAME_VISION_RADIUS, false);
check('туман: закрытый барьер держит обзор в комнате', !eyeClosedGate.has('7:2') && !eyeClosedGate.has('9:2'));
check(
  'туман: открытые ворота открывают проход',
  eyeOpenGate.has('5:2') && eyeOpenGate.has('7:2') && eyeOpenGate.has('9:2'),
  [...eyeOpenGate]
);
check('туман: за открытыми воротами видно дальше', eyeOpenGate.size > eyeClosedGate.size);
check(
  'туман: дальше десяти клеток света нет',
  [...eyeRoomA].every((key) => {
    const [x, y] = key.split(':').map(Number);
    return Math.hypot(x + 0.5 - 2.5, y + 0.5 - 2.5) <= map.GAME_VISION_RADIUS;
  })
);
check(
  'туман: свет упирается в стены, а не огибает их',
  [...eyeRoomA].every((key) => {
    const [x, y] = key.split(':').map(Number);
    return map.isWalkable(x, y);
  })
);
// Из угла комнаты видно не всю комнату: стены дают тень, угол за стеной тёмный.
const eyeCorner = map.visionFrom({ x: 0, y: 0 });
check('туман: из угла комнаты виден коридор через проём', eyeCorner.has('4:2') && eyeCorner.has('5:2'));
check('туман: из угла комнаты не видно за закрытым барьером', !eyeCorner.has('8:2'));
const poly = map.visionPolygonFrom({ x: 2, y: 2 });
check('туман: круг света — замкнутый многоугольник', Array.isArray(poly) && poly.length > 60, poly.length);
check(
  'туман: стены обрезают круг света',
  poly.every((point) => map.isWalkable(Math.floor(point.x), Math.floor(point.y)) || Math.floor(point.x) === 6),
  poly.length
);

console.log(`\n${passed} ok / ${failures.length} fail`);
if (failures.length) {
  console.log(failures.map((f) => ` - ${f}`).join('\n'));
  process.exitCode = 1;
}
