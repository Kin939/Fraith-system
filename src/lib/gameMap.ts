/**
 * Секретная мини-игра «Комната» — общая геометрия и правила шага.
 *
 * Модуль импортируется и клиентом (canvas-рендер), и Durable Object (GameRoom),
 * поэтому правила движения описаны в одном месте: клиент рисует стрелки только
 * там, где сервер действительно разрешит шаг.
 *
 * Карта выросла в цепочку: две комнаты 5×5 с барьером на плитах, за второй
 * комнатой — коридор с кодовым замком и второй барьер, за ним комната 3×3, а
 * из неё мост через пустоту на шесть клеток вверх, в белый шум.
 *
 *   y=-5                                            ▓  (белый шум)
 *   y=-4                                            │
 *   y=-3                                            │       ✷  (сущность в пустоте)
 *   y=-2                                            │
 *   y=-1                                            │
 *   y=0  ┌───┬───┬───┬───┬─▣─┐           ┌───┬───┬───┬─▤─┐           ┌───┬───┬───┐
 *   y=1  │ ● │   │   │   │   │           │   │   │   │   │           │   │   │   │
 *   y=2  │ ● │   │   │   │   ├───│─┊─│───┤   │   │   │   ├───│─┊─│───┤   │   │   │───┐
 *   y=3  │ ● │   │   │   │   │           │   │   │   │   │           │   │   │   │
 *   y=4  └───┴───┴───┴───┴─▣─┘           └─▣─┴───┴───┴───┘           └───┴───┴───┘
 *         0   1   2   3   4   5   6   7   8   9   10  11  12  13  14  15  16  17  18
 *
 *   ●  — точки возрождения трёх игроков (левая колонка, центральные три клетки);
 *   5–7 — коридор шириной в одну клетку; 6 — порог, в центре которого стоит
 *        плоскость барьера (x = 6.5) на весь экран;
 *   ▣  — нажимные плиты: две в первой комнате перед туннелем (верхняя и нижняя)
 *        и одна во второй комнате в нижней левой клетке;
 *   ▤  — радио: правый верхний угол второй комнаты. На его клетку не встать —
 *        это мебель, а не пол;
 *   13–15 — второй коридор по центру второй комнаты; 14 — порог второго
 *        барьера (x = 14.5), он открывается кодовым замком, а не плитами;
 *   16…18 × 1…3 — третья комната; 17 — мост вверх через пустоту, его шестая
 *        клетка (y = −5) — белый шум, за которым уже ничего нет.
 *
 * Первый барьер закрыт всегда, пока его не откроют плиты: две плиты первой
 * комнаты вместе или одна плита второй. Пока барьер закрыт, шаг в клетку
 * порога — смерть; если он закрывается, когда игрок уже стоит на пороге, игрок
 * умирает. Второй барьер держится, пока не решён код, и не возвращается сам:
 * его закрывает только мастер.
 */

export type GameDir = 'n' | 'e' | 's' | 'w';
export type GamePlayerId = 1 | 2 | 3;
/** Кубик в комнате — только игроки: своего кубика у мастера нет. */
export type GameCubeId = GamePlayerId;

/** Ключ кубика в снапшотах: `p1`…`p3`. */
export function cubeKeyOf(playerId: GameCubeId): string {
  return `p${playerId}`;
}

/** Спавн/возрождение любого кубика. */
export function respawnCellFor(playerId: GameCubeId): GameCell {
  return spawnCellFor(playerId);
}

export interface GameCell {
  x: number;
  y: number;
}

/**
 * Пауза между шагами — одна секунда, и таймер личный: он стартует в момент,
 * когда кубик встал на новую клетку, а не на общей границе минуты. По той же
 * паузе живёт и кнопка взаимодействия у мебели: знак «?» появляется ровно
 * тогда, когда кубик снова готов, — совсем как «?» у барьера.
 */
export const GAME_STEP_COOLDOWN_MS = 1_000;
/** Сторона комнаты в клетках. */
export const GAME_ROOM_SIZE = 5;
/** Первая комната — клетки 0…4. */
export const GAME_ROOM_A_X = 0;
/** Вторая комната — зеркальная копия первой, клетки 8…12. */
export const GAME_ROOM_B_X = 8;
export const GAME_CORRIDOR_Y = 2;
/** Коридор между комнатами: 5 — от первой, 6 — порог, 7 — за барьером. */
export const GAME_CORRIDOR_XS = [5, 6, 7] as const;
/** Порог: клетка, в центре которой стоит плоскость барьера. */
export const GAME_GATE_CELL: GameCell = { x: 6, y: 2 };
/** Вертикальная плоскость барьера — через центр клетки порога, на весь экран. */
export const GAME_BARRIER_X = 6.5;

/**
 * Радио. Стоит в правом верхнем углу второй комнаты — на клетке, а не на полу:
 * это мебель, и встать на неё нельзя. Взаимодействовать можно с соседней
 * клетки, поэтому рядом с ним всегда есть где стоять.
 */
export const GAME_RADIO_CELL: GameCell = { x: GAME_ROOM_B_X + GAME_ROOM_SIZE - 1, y: 0 };

/** Второй коридор — по центру второй комнаты: 13 — до замка, 14 — порог, 15 — за ним. */
export const GAME_LOCK_CORRIDOR_XS = [13, 14, 15] as const;
/** Порог второго барьера: клетка, в центре которой стоит его плоскость. */
export const GAME_LOCK_GATE_CELL: GameCell = { x: 14, y: 2 };
/** Плоскость второго барьера — та же геометрия, что у первого, только дальше. */
export const GAME_LOCK_BARRIER_X = 14.5;
/**
 * Клетка перед вторым барьером. Над ней, в пустоте, висит полуклетка с
 * кодовым замком: это не пол и не стена, а панель — её видно, но по ней нельзя
 * ходить.
 */
export const GAME_LOCK_PAD_CELL: GameCell = { x: 13, y: 2 };
/** Высота панели замка: полклетки над клеткой-подставкой. */
export const GAME_LOCK_PAD_HEIGHT = 0.5;

/** Третья комната 3×3 за вторым барьером. */
export const GAME_ROOM_C = { x: 16, y: 1, w: 3, h: 3 } as const;
/** Колонка моста: он идёт от третьей комнаты вверх, в пустоту. */
export const GAME_BRIDGE_X = 17;
/** Мост длиной в шесть клеток: y = 0…−5. */
export const GAME_BRIDGE_YS = [0, -1, -2, -3, -4, -5] as const;
/** Шестая клетка моста — белый шум. Дальше пути нет. */
export const GAME_NOISE_CELL: GameCell = { x: GAME_BRIDGE_X, y: -5 };
/**
 * Вторая клетка моста: сюда доходит кубик, и отсюда его уже не отпускают.
 * Раньше белого шума, но так, чтобы текст сущности успел прочитаться.
 */
export const GAME_ENTITY_TRIGGER_CELL: GameCell = { x: GAME_BRIDGE_X, y: -1 };
/**
 * Сущность — красный сгусток в пустоте справа от моста. Отодвинута от настила
 * на полторы клетки (мастер просил ещё правее): сгусток с осколками доходит
 * влево только до 18.6, а настил кончается на 17.5. Она не стоит на клетке:
 * висит между линиями сетки и чуть покачивается вверх-вниз.
 */
export const GAME_ENTITY_CENTER: GameTvPoint = { x: 19.46, y: -1.55 };
/** Амплитуда покачивания: в пределах одной клетки, как просил мастер. */
export const GAME_ENTITY_BOB = 0.34;
/** Период покачивания, мс. Медленно — это висит, а не дёргается. */
export const GAME_ENTITY_BOB_MS = 5_600;

/**
 * Что говорит сущность. Первая реплика — при первом приближении; если кто-то
 * умирает, пока она ещё висит, текст резко меняется, и на третий раз — капсом.
 * Спам не должен превращаться в очередь одинаковых сообщений.
 */
export const GAME_ENTITY_TEXTS = [
  'Сгиньте смертные, я не чувствую в вас божественности',
  '(бесполезно)',
  '(БЕСПОЛЕЗНО)',
] as const;
/**
 * Печать сущности: вдвое быстрее прежнего (по букве в 46 мс) — мастер просил,
 * чтобы текст успевал появиться раньше, чем начнётся казнь.
 */
export const GAME_ENTITY_TYPE_MS = 46;
/** Сколько реплика висит после того, как допечаталась, мс. */
export const GAME_ENTITY_HOLD_MS = 7_000;
/**
 * Сколько летит луч из глаза. Мастер просил замедлить казнь вдвое: луч
 * растягивается на полсекунды, и только потом кубик вспыхивает.
 */
export const GAME_ENTITY_BEAM_MS = 520;
/**
 * Широкая вторая волна: после тонкого луча по нему бежит расширяющийся свет.
 * Кубик умирает только тогда, когда её передний край дошёл до него, — так
 * казнь видно целиком, а не «выстрел и сразу спавн».
 */
export const GAME_ENTITY_WAVE_MS = 520;
/** Пауза между последней буквой и выстрелом: даёт дочитать реплику. */
export const GAME_ENTITY_KILL_DELAY_MS = 520;
/**
 * Во сколько раз медленнее идёт казнь сущности, чем смерть о барьер или
 * разряд мастера: всё, что после луча, тянется вдвое дольше.
 */
export const GAME_ENTITY_DEATH_SPEED = 2;

/**
 * Кодовый замок: десять чисел, которые вводятся строго по порядку. Подсказок
 * нет — ни галочек, ни крестиков: либо дверь открылась, либо нет.
 *
 * Самого кода здесь больше нет: он лежит в `workers/secrets.ts` и проверяется
 * только на сервере, чтобы его нельзя было вычитать в исходниках страницы.
 * Клиенту достаточно длины.
 */
export const GAME_LOCK_LENGTH = 10;
/** Наибольшее число в матрице: всё двузначное, как просил мастер. */
export const GAME_LOCK_MAX_VALUE = 30;

/** Нажимные плиты. Две в первой комнате (верхняя и нижняя перед туннелем) и одна во второй. */
export type GamePlateId = 'a1' | 'a2' | 'b1';
export const GAME_PLATE_IDS: GamePlateId[] = ['a1', 'a2', 'b1'];
export const GAME_PLATES: Record<GamePlateId, GameCell> = {
  a1: { x: 4, y: 0 },
  a2: { x: 4, y: 4 },
  b1: { x: 8, y: 4 },
};

export const GAME_SPAWNS: Record<GamePlayerId, GameCell> = {
  1: { x: 0, y: 1 },
  2: { x: 0, y: 2 },
  3: { x: 0, y: 3 },
};

export const GAME_PLAYER_IDS: GamePlayerId[] = [1, 2, 3];

/** Цвета по умолчанию — на случай, если тема игрока ещё не пришла с сервера. */
export const GAME_DEFAULT_COLORS: Record<GamePlayerId, string> = {
  1: '#38bdf8',
  2: '#e5a93b',
  3: '#e5484d',
};

export const GAME_DIRS: Array<{ dir: GameDir; dx: number; dy: number }> = [
  { dir: 'n', dx: 0, dy: -1 },
  { dir: 'e', dx: 1, dy: 0 },
  { dir: 's', dx: 0, dy: 1 },
  { dir: 'w', dx: -1, dy: 0 },
];

export const gameCellKey = (x: number, y: number): string => `${x}:${y}`;
export const sameCell = (a: GameCell, b: GameCell): boolean => a.x === b.x && a.y === b.y;

export function isRoomCell(x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < GAME_ROOM_SIZE && y < GAME_ROOM_SIZE;
}

/** Вторая комната — зеркальная копия первой, без спавнов. */
export function isRoomBCell(x: number, y: number): boolean {
  return (
    x >= GAME_ROOM_B_X &&
    x < GAME_ROOM_B_X + GAME_ROOM_SIZE &&
    y >= 0 &&
    y < GAME_ROOM_SIZE
  );
}

export function isCorridorCell(x: number, y: number): boolean {
  return y === GAME_CORRIDOR_Y && (GAME_CORRIDOR_XS as readonly number[]).includes(x);
}

/** Второй коридор — от второй комнаты ко второму барьеру. */
export function isLockCorridorCell(x: number, y: number): boolean {
  return y === GAME_LOCK_GATE_CELL.y && (GAME_LOCK_CORRIDOR_XS as readonly number[]).includes(x);
}

/** Третья комната 3×3 за вторым барьером. */
export function isRoomCCell(x: number, y: number): boolean {
  return (
    x >= GAME_ROOM_C.x &&
    x < GAME_ROOM_C.x + GAME_ROOM_C.w &&
    y >= GAME_ROOM_C.y &&
    y < GAME_ROOM_C.y + GAME_ROOM_C.h
  );
}

/** Мост в пустоту: колонка из шести клеток над третьей комнатой. */
export function isBridgeCell(x: number, y: number): boolean {
  return x === GAME_BRIDGE_X && (GAME_BRIDGE_YS as readonly number[]).includes(y);
}

/** Белый шум — последняя клетка моста. Живым оттуда не выходят. */
export function isNoiseCell(x: number, y: number): boolean {
  return x === GAME_NOISE_CELL.x && y === GAME_NOISE_CELL.y;
}

/** Клетка радио: мебель, а не пол. */
export function isRadioCell(x: number, y: number): boolean {
  return x === GAME_RADIO_CELL.x && y === GAME_RADIO_CELL.y;
}

/**
 * Клетки пола: по ним можно ходить, или на них стоит мебель. Радио — часть
 * второй комнаты: пол под ним есть, стены её не обходят, и в комнате нет
 * вырезанного угла.
 */
export function isFloorCell(x: number, y: number): boolean {
  return isWalkable(x, y) || isRadioCell(x, y);
}

/**
 * Держит ли клетка свет. Мебель свет не держит: радио стоит в комнате, и луч
 * проходит сквозь него, иначе клетка выпадала бы из поля зрения и её угол
 * оставался бы чёрным при полностью освещённой комнате.
 */
export function blocksVision(x: number, y: number): boolean {
  return !isWalkable(x, y) && !isRadioCell(x, y);
}

/** Проходимые клетки: комнаты, оба коридора и мост — всё, кроме мебели. */
export function isWalkable(x: number, y: number): boolean {
  if (isRadioCell(x, y)) return false;
  return (
    isRoomCell(x, y) ||
    isRoomBCell(x, y) ||
    isCorridorCell(x, y) ||
    isLockCorridorCell(x, y) ||
    isRoomCCell(x, y) ||
    isBridgeCell(x, y)
  );
}

/** Клетка порога: проходима только с открытым барьером. */
export function isGateCell(x: number, y: number): boolean {
  return x === GAME_GATE_CELL.x && y === GAME_GATE_CELL.y;
}

/** Порог второго барьера: проходим, только пока решён код. */
export function isLockGateCell(x: number, y: number): boolean {
  return x === GAME_LOCK_GATE_CELL.x && y === GAME_LOCK_GATE_CELL.y;
}

/**
 * Рядом с радио — на соседней клетке, по любой оси: по диагонали тоже
 * считается, встать на клетку радио всё равно нельзя.
 */
export function isNearRadio(cell: GameCell): boolean {
  return (
    Math.abs(cell.x - GAME_RADIO_CELL.x) <= 1 && Math.abs(cell.y - GAME_RADIO_CELL.y) <= 1
  );
}

/**
 * Клетки туннеля — второй коридор за комнатой B. Панель замка трогают только
 * отсюда: из комнаты она видна, но не работает, и подсказки «?» там нет.
 */
export function isTunnelCell(cell: GameCell): boolean {
  if (cell.y !== GAME_GATE_CELL.y) return false;
  const first = GAME_ROOM_B_X + GAME_ROOM_SIZE; // 13 — первая клетка за комнатой
  return cell.x >= first && cell.x < first + 3;
}

/**
 * Рядом с кодовым замком: только из туннеля. Клетка комнаты у выхода (12,2)
 * стоит вплотную к панели, но это ещё комната — оттуда замок не открыть.
 */
export function isNearLockPad(cell: GameCell): boolean {
  if (cell.y !== GAME_LOCK_PAD_CELL.y) return false;
  if (cell.x < GAME_LOCK_PAD_CELL.x || cell.x > GAME_LOCK_PAD_CELL.x + 1) return false;
  return isTunnelCell(cell);
}

/** Плита в этой клетке (null — обычная клетка). */
export function plateAt(x: number, y: number): GamePlateId | null {
  for (const id of GAME_PLATE_IDS) {
    const cell = GAME_PLATES[id];
    if (cell.x === x && cell.y === y) return id;
  }
  return null;
}

/**
 * Кого убивает закрывающийся барьер: тот, кто уже стоит на пороге, когда он
 * закрылся. Открытый барьер не убивает никого, на пороге может быть только один
 * кубик — второй туда не пустит занятость клетки.
 */
export function crushedByGate(
  players: Array<{ playerId: GameCubeId; cell: GameCell }>
): GameCubeId | null {
  if (isGateOpen(players)) return null;
  const victim = players.find((player) => isGateCell(player.cell.x, player.cell.y));
  return victim ? victim.playerId : null;
}

/**
 * Кого убивает второй барьер, когда мастер сбрасывает код: тот, кто стоит на
 * его пороге. Пока код решён, барьера нет и убивать некого.
 */
export function crushedByLock(
  players: Array<{ playerId: GameCubeId; cell: GameCell }>,
  lockOpen: boolean
): GameCubeId | null {
  if (lockOpen) return null;
  const victim = players.find((player) => isLockGateCell(player.cell.x, player.cell.y));
  return victim ? victim.playerId : null;
}

/** Какие плиты сейчас продавлены: на клетке плиты стоит чей-то кубик. */
export function pressedPlates(players: Array<{ cell: GameCell }>): Record<GamePlateId, boolean> {
  const pressed: Record<GamePlateId, boolean> = { a1: false, a2: false, b1: false };
  for (const player of players) {
    const id = plateAt(player.cell.x, player.cell.y);
    if (id) pressed[id] = true;
  }
  return pressed;
}

/**
 * Открыт ли барьер. Две плиты первой комнаты открывают его вдвоём, плита второй
 * комнаты — в одиночку (её игрок уже прошёл, и остальным нужно вернуть проход).
 */
export function isGateOpen(players: Array<{ cell: GameCell }>): boolean {
  const pressed = pressedPlates(players);
  return (pressed.a1 && pressed.a2) || pressed.b1;
}

export function spawnCellFor(playerId: GamePlayerId): GameCell {
  const cell = GAME_SPAWNS[playerId];
  return { x: cell.x, y: cell.y };
}

/** Чья это точка возрождения (null — обычная клетка). */
export function spawnOwnerAt(x: number, y: number): GamePlayerId | null {
  for (const pid of GAME_PLAYER_IDS) {
    if (GAME_SPAWNS[pid].x === x && GAME_SPAWNS[pid].y === y) return pid;
  }
  return null;
}

/** Чья это точка возрождения: на чужую заходить нельзя. */
export function reservedOwnerAt(x: number, y: number): GameCubeId | null {
  return spawnOwnerAt(x, y);
}

/** Клетка, которую нельзя занимать чужому кубику. */
export function isReservedForOther(x: number, y: number, playerId: GameCubeId): boolean {
  const owner = reservedOwnerAt(x, y);
  return owner !== null && owner !== playerId;
}

export function stepFrom(cell: GameCell, dir: GameDir): GameCell | null {
  const delta = GAME_DIRS.find((d) => d.dir === dir);
  if (!delta) return null;
  return { x: cell.x + delta.dx, y: cell.y + delta.dy };
}

export type GameTeleportOutcome =
  | { kind: 'ok'; cell: GameCell }
  | { kind: 'blocked'; reason: 'wall' | 'occupied' | 'reserved' | 'gate' };

/**
 * Может ли мастер перенести кубик в эту клетку. Правила те же, что у шага:
 * стены и пустота за краем комнаты, чужая точка возрождения, занятая клетка.
 * Плюс отдельный запрет на порог, пока барьер закрыт: перенос туда — это
 * мгновенная смерть, а мастеру нужен осмысленный выбор.
 */
export function evaluateTeleport(
  playerId: GamePlayerId,
  from: GameCell,
  target: GameCell,
  isOccupied: (cell: GameCell) => boolean,
  gateOpen = false,
  lockOpen = false
): GameTeleportOutcome {
  if (!Number.isInteger(target.x) || !Number.isInteger(target.y)) {
    return { kind: 'blocked', reason: 'wall' };
  }
  if (!isWalkable(target.x, target.y)) return { kind: 'blocked', reason: 'wall' };
  if (isReservedForOther(target.x, target.y, playerId)) return { kind: 'blocked', reason: 'reserved' };
  if (isGateCell(target.x, target.y) && !gateOpen) return { kind: 'blocked', reason: 'gate' };
  if (isLockGateCell(target.x, target.y) && !lockOpen) return { kind: 'blocked', reason: 'gate' };
  if (isOccupied(target)) return { kind: 'blocked', reason: 'occupied' };
  if (sameCell(from, target)) return { kind: 'blocked', reason: 'occupied' };
  return { kind: 'ok', cell: target };
}

export type GameStepOutcome =
  | { kind: 'move'; cell: GameCell }
  | { kind: 'cross'; cell: GameCell; at: { x: number; y: number } }
  | { kind: 'blocked'; reason: 'wall' | 'occupied' | 'reserved' };

/**
 * Что произойдёт, если игрок шагнёт в направлении `dir`.
 * `isOccupied` — занята ли клетка другим живым кубиком; `gateOpen` — открыт ли
 * барьер (по умолчанию закрыт, как и в жизни).
 */
export function evaluateStep(
  cell: GameCell,
  dir: GameDir,
  playerId: GameCubeId,
  isOccupied: (cell: GameCell) => boolean,
  gateOpen = false,
  lockOpen = false
): GameStepOutcome {
  const target = stepFrom(cell, dir);
  if (!target) return { kind: 'blocked', reason: 'wall' };

  if (isGateCell(target.x, target.y)) {
    // Закрытый барьер: шаг в порог = пересечение плоскости, кубик рассыпается.
    if (!gateOpen) {
      return { kind: 'cross', cell: target, at: { x: GAME_BARRIER_X, y: target.y + 0.5 } };
    }
    // Открытый: порог проходим как обычная клетка.
    if (isOccupied(target)) return { kind: 'blocked', reason: 'occupied' };
    return { kind: 'move', cell: target };
  }

  if (isLockGateCell(target.x, target.y)) {
    // Второй барьер держится на коде, а не на плитах: та же смерть на пороге.
    if (!lockOpen) {
      return { kind: 'cross', cell: target, at: { x: GAME_LOCK_BARRIER_X, y: target.y + 0.5 } };
    }
    if (isOccupied(target)) return { kind: 'blocked', reason: 'occupied' };
    return { kind: 'move', cell: target };
  }

  if (!isWalkable(target.x, target.y)) return { kind: 'blocked', reason: 'wall' };

  const owner = reservedOwnerAt(target.x, target.y);
  if (owner !== null && owner !== playerId) return { kind: 'blocked', reason: 'reserved' };
  if (isOccupied(target)) return { kind: 'blocked', reason: 'occupied' };

  return { kind: 'move', cell: target };
}

/** Занятость клеток другими игроками — для клиента и для проверки на сервере. */
export function makeOccupancyCheck(
  cells: Array<{ key: string; cell: GameCell }>,
  selfKey: string
): (cell: GameCell) => boolean {
  return (cell) => cells.some((entry) => entry.key !== selfKey && sameCell(entry.cell, cell));
}

/** Момент, когда шаг снова доступен: ход + минута (0 — шаг доступен сразу). */
export function moveReadyAt(lastMoveAt: number): number {
  return lastMoveAt > 0 ? lastMoveAt + GAME_STEP_COOLDOWN_MS : 0;
}

/** Доступен ли шаг в момент `now` (серверное время). */
export function isMoveReady(now: number, lastMoveAt: number): boolean {
  return now >= moveReadyAt(lastMoveAt);
}

/** Прогресс восстановления 0..1 — для ненавязчивого кольца вокруг куба. */
export function readyProgress(now: number, readyAt: number): number {
  if (readyAt <= 0) return 1;
  const startedAt = readyAt - GAME_STEP_COOLDOWN_MS;
  const ratio = (now - startedAt) / GAME_STEP_COOLDOWN_MS;
  return ratio < 0 ? 0 : ratio > 1 ? 1 : ratio;
}

/** Центр клетки в мировых координатах. */
export function cellCenter(cell: GameCell): { x: number; y: number } {
  return { x: cell.x + 0.5, y: cell.y + 0.5 };
}

/**
 * Телевизор — первое существо под контролем мастера. Висит на стене второй
 * комнаты: прямоугольник в пустоте над её верхней гранью, шириной почти в две
 * клетки. Мировые координаты, а не клетки: он не занимает пол и никого не
 * блокирует.
 */
export const GAME_TV_RECT = { x: 8.7, y: -1.06, w: 1.78, h: 0.94 };
/** Центр корпуса — вокруг него смотрят глаза и считается взгляд курсора. */
export const GAME_TV_CENTER = {
  x: GAME_TV_RECT.x + GAME_TV_RECT.w / 2,
  y: GAME_TV_RECT.y + GAME_TV_RECT.h / 2,
};
/**
 * Сколько летит корпус, когда мастер указывает новую точку. Две секунды —
 * столько, чтобы перелёт читался как движение, а не как телепорт.
 */
export const GAME_TV_MOVE_MS = 2_000;
/** Точка на карте, а не клетка: телевизор висит между линиями сетки. */
export interface GameTvPoint {
  x: number;
  y: number;
}
/** Откуда и когда корпус начал лететь — по этим полям считается плавный ход. */
export interface GameTvMove {
  fromX: number;
  fromY: number;
  /** Серверное время начала перелёта. */
  at: number;
}
/**
 * Куда бы мастер ни ткнул, корпус остаётся целиком внутри мира: летать он
 * умеет в любую точку карты, но за её край не выезжает — иначе половина
 * экрана уходила бы в пустоту.
 */
export function clampTvPoint(point: GameTvPoint): GameTvPoint {
  const halfW = GAME_TV_RECT.w / 2;
  const halfH = GAME_TV_RECT.h / 2;
  const x = Math.min(GAME_WORLD.maxX - halfW, Math.max(GAME_WORLD.minX + halfW, point.x));
  const y = Math.min(GAME_WORLD.maxY - halfH, Math.max(GAME_WORLD.minY + halfH, point.y));
  return { x, y };
}
/**
 * Где корпус на самом деле сейчас. Между «откуда» и «куда» он едет
 * `GAME_TV_MOVE_MS` с мягким входом и выходом, поэтому перелёт видят все
 * одинаково и он не зависит от частоты кадров (и от того, успел ли клиент
 * получить кадр вовремя). Считают этим же кодом и сервер, и рендерер — иначе
 * повторный клик посреди полёта дёрнул бы корпус назад.
 */
export function tvPointAt(
  at: GameTvPoint,
  move: GameTvMove | null | undefined,
  now: number
): GameTvPoint {
  if (!move) return { x: at.x, y: at.y };
  const raw = (now - move.at) / GAME_TV_MOVE_MS;
  if (!(raw > 0)) return { x: move.fromX, y: move.fromY };
  if (raw >= 1) return { x: at.x, y: at.y };
  // easeInOutCubic: трогается мягко, тормозит у цели.
  const k = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2;
  return {
    x: move.fromX + (at.x - move.fromX) * k,
    y: move.fromY + (at.y - move.fromY) * k,
  };
}
/** Сколько длится пробуждение и засыпание (мс). */
export const GAME_TV_WAKE_MS = 900;
export const GAME_TV_SLEEP_MS = 700;
/** Сообщение телевизора: 5 секунд, плюс 0.5 секунды за каждый символ после 15-го. */
export const GAME_TV_TEXT_BASE_MS = 5_000;
export const GAME_TV_TEXT_PER_CHAR_MS = 500;
export const GAME_TV_TEXT_FREE_CHARS = 15;
/**
 * Скорость печати по букве в сообщении телевизора (мс на символ).
 * 68 мс — спокойная речь: телевизор говорит, а не строчит.
 */
export const GAME_TV_TYPE_MS = 68;
/**
 * Сколько букв приходится на один «слог» — такт открывания рта и писка.
 * Две буквы: рот открыт ~136 мс, закрыт ~136 мс — речь читается как речь,
 * а не как пулемёт, и звук попадает ровно в движение рта.
 */
export const GAME_TV_SYLLABLE_CHARS = 2;
/**
 * Сколько длятся помехи после смены морды: рябь закрывает и подгрузку картинки,
 * и сам скачок — как переключение канала.
 */
export const GAME_TV_GLITCH_MS = 500;
/** Максимум символов в сообщении телевизора — защита от простыней. */
export const GAME_TV_TEXT_MAX_CHARS = 280;
/** Сообщение игрока над головой живёт ровно 3 секунды, каким бы ни было. */
export const GAME_CHAT_MS = 3_000;
/** Пауза между сообщениями одного игрока. */
export const GAME_CHAT_COOLDOWN_MS = 700;
/** Сколько символов влезает в реплику игрока — коротко, как возглас. */
export const GAME_CHAT_MAX_CHARS = 100;
/** Радиус зрения игрока в клетках: круг света вокруг кубика. */
export const GAME_VISION_RADIUS = 10;
/**
 * Сколько обзор стоит на месте смерти куба. После удара полторы секунды видно
 * то место, где кубик погиб, и только потом обзор возвращается к кубу.
 */
export const GAME_VISION_DEATH_HOLD_MS = 1500;

/** Сколько живёт сообщение телевизора указанной длины. */
export function tvTextLifetime(chars: number): number {
  const extra = Math.max(0, chars - GAME_TV_TEXT_FREE_CHARS);
  return GAME_TV_TEXT_BASE_MS + extra * GAME_TV_TEXT_PER_CHAR_MS;
}

/** Насколько мелко шагает луч света: четверть клетки. */
const VISION_STEP = 0.25;

/**
 * Докуда добирается луч света из `from` в направлении `angle`. Свет идёт по
 * прямой и гаснет на первой непроходимой клетке (стена, пустота за краем
 * комнаты) и на плоскости барьера, пока ворота закрыты.
 */
function castRay(
  from: { x: number; y: number },
  angle: number,
  radius: number,
  gateOpen: boolean,
  lockOpen: boolean
): { x: number; y: number } {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let last = { x: from.x, y: from.y };
  const steps = Math.ceil(radius / VISION_STEP);
  for (let i = 1; i <= steps; i += 1) {
    const distance = (i * radius) / steps;
    const x = from.x + dx * distance;
    const y = from.y + dy * distance;
    if (distance > radius) break;
    if (blocksVision(Math.floor(x), Math.floor(y))) break;
    // Плоскости барьеров: свет их не проходит, пока ворота закрыты.
    if (!gateOpen && (last.x < GAME_BARRIER_X) !== (x < GAME_BARRIER_X)) break;
    if (!lockOpen && (last.x < GAME_LOCK_BARRIER_X) !== (x < GAME_LOCK_BARRIER_X)) break;
    last = { x, y };
  }
  return last;
}

/**
 * Круг света игрока: многоугольник видимости в мировых координатах — то, что
 * действительно освещено. Стены и закрытый барьер обрезают его как тени, а
 * дальше радиуса свет просто гаснет.
 */
export function visionPolygonFrom(
  cell: GameCell,
  radius = GAME_VISION_RADIUS,
  gateOpen = false,
  lockOpen = false
): Array<{ x: number; y: number }> {
  const origin = cellCenter(cell);
  if (!isWalkable(cell.x, cell.y)) return [origin];
  return visionPolygonFromPoint(origin, radius, gateOpen, lockOpen);
}

/**
 * То же, но из произвольной точки мира: после смерти кубик лежит не в клетке,
 * а там, где его настигли, — и свет должен остаться вокруг него, а не вокруг
 * пустого пола.
 */
export function visionPolygonFromPoint(
  origin: { x: number; y: number },
  radius = GAME_VISION_RADIUS,
  gateOpen = false,
  lockOpen = false
): Array<{ x: number; y: number }> {
  const points: Array<{ x: number; y: number }> = [];
  const rays = 240;
  for (let i = 0; i < rays; i += 1) {
    points.push(castRay(origin, (i / rays) * Math.PI * 2, radius, gateOpen, lockOpen));
  }
  return points;
}

/**
 * Есть ли прямая видимость от клетки до клетки: свет не упирается в стены и в
 * закрытый барьер по дороге.
 */
function hasLineOfSight(
  from: { x: number; y: number },
  to: { x: number; y: number },
  gateOpen: boolean,
  lockOpen: boolean
): boolean {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  if (distance < 1e-6) return true;
  const steps = Math.max(2, Math.ceil(distance / (VISION_STEP * 0.5)));
  let prevX = from.x;
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const x = from.x + (to.x - from.x) * t;
    const y = from.y + (to.y - from.y) * t;
    if (blocksVision(Math.floor(x), Math.floor(y))) return false;
    if (!gateOpen && (prevX < GAME_BARRIER_X) !== (x < GAME_BARRIER_X)) return false;
    if (!lockOpen && (prevX < GAME_LOCK_BARRIER_X) !== (x < GAME_LOCK_BARRIER_X)) return false;
    prevX = x;
  }
  return true;
}

/**
 * Поле зрения игрока: клетки внутри круга радиуса, до которых свет доходит по
 * прямой. Стены (и пустота за ними) дают тень, закрытый барьер — тоже;
 * единственный проход между комнатами, коридор, видно как есть.
 */
export function visionFrom(
  cell: GameCell,
  radius = GAME_VISION_RADIUS,
  gateOpen = false,
  lockOpen = false
): Set<string> {
  if (!isWalkable(cell.x, cell.y)) {
    const seen = new Set<string>();
    seen.add(gameCellKey(cell.x, cell.y));
    return seen;
  }
  return visionFromPoint(cellCenter(cell), radius, gateOpen, lockOpen);
}

/** Поле зрения из точки мира — так оно считается и для погибшего кубика. */
export function visionFromPoint(
  origin: { x: number; y: number },
  radius = GAME_VISION_RADIUS,
  gateOpen = false,
  lockOpen = false
): Set<string> {
  const seen = new Set<string>();
  const cellX = Math.floor(origin.x);
  const cellY = Math.floor(origin.y);
  const reach = Math.ceil(radius);
  for (let y = cellY - reach; y <= cellY + reach; y += 1) {
    for (let x = cellX - reach; x <= cellX + reach; x += 1) {
      if (blocksVision(x, y)) continue;
      const target = cellCenter({ x, y });
      if (Math.hypot(target.x - origin.x, target.y - origin.y) > radius) continue;
      if (!hasLineOfSight(origin, target, gateOpen, lockOpen)) continue;
      seen.add(gameCellKey(x, y));
    }
  }

  return seen;
}

/** Границы карты в мировых координатах (для камеры мастера). */
export const GAME_WORLD = {
  minX: GAME_ROOM_A_X,
  // Сверху — целая пустота: там висит телевизор, мост с белым шумом и сущность.
  minY: -6.4,
  maxX: GAME_ROOM_C.x + GAME_ROOM_C.w,
  maxY: GAME_ROOM_SIZE,
};
