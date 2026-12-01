/**
 * Секретная мини-игра «Комната» — общая геометрия и правила шага.
 *
 * Модуль импортируется и клиентом (canvas-рендер), и Durable Object (GameRoom),
 * поэтому правила движения описаны в одном месте: клиент рисует стрелки только
 * там, где сервер действительно разрешит шаг.
 *
 * Карта: две комнаты 5×5, соединённые коротким коридором, посередине которого
 * стоит барьер. Вторая комната — зеркальная копия первой, только без спавнов.
 *
 *   y=0  ┌───┬───┬───┬───┬─▣─┐           ┌───┬───┬───┬───┬───┐
 *   y=1  │ ● │   │   │   │   │           │   │   │   │   │   │
 *   y=2  │ ● │   │   │   │   ├───│─┊─│───┤   │   │   │   │   │
 *   y=3  │ ● │   │   │   │   │           │   │   │   │   │   │
 *   y=4  └───┴───┴───┴───┴─▣─┘           └─▣─┴───┴───┴───┴───┘
 *         0   1   2   3   4   5   6   7   8   9   10  11  12
 *
 *   ●  — точки возрождения трёх игроков (левая колонка, центральные три клетки);
 *   5–7 — коридор шириной в одну клетку; 6 — порог, в центре которого стоит
 *        плоскость барьера (x = 6.5) на весь экран;
 *   ▣  — нажимные плиты: две в первой комнате перед туннелем (верхняя и нижняя)
 *        и одна во второй комнате в нижней левой клетке.
 *
 * Барьер закрыт всегда, пока его не откроют плиты: две плиты первой комнаты
 * вместе или одна плита второй. Пока барьер закрыт, шаг в клетку порога —
 * смерть; если он закрывается, когда игрок уже стоит на пороге, игрок умирает.
 */

export type GameDir = 'n' | 'e' | 's' | 'w';
export type GamePlayerId = 1 | 2 | 3;

export interface GameCell {
  x: number;
  y: number;
}

/**
 * Пауза между шагами — полторы секунды, и таймер личный: он стартует в момент,
 * когда кубик встал на новую клетку, а не на общей границе минуты.
 */
export const GAME_STEP_COOLDOWN_MS = 1_500;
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

/** Проходимые клетки: обе комнаты и три клетки коридора. */
export function isWalkable(x: number, y: number): boolean {
  return isRoomCell(x, y) || isRoomBCell(x, y) || isCorridorCell(x, y);
}

/** Клетка порога: проходима только с открытым барьером. */
export function isGateCell(x: number, y: number): boolean {
  return x === GAME_GATE_CELL.x && y === GAME_GATE_CELL.y;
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
  players: Array<{ playerId: GamePlayerId; cell: GameCell }>
): GamePlayerId | null {
  if (isGateOpen(players)) return null;
  const victim = players.find((player) => isGateCell(player.cell.x, player.cell.y));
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

/** Клетка, которую нельзя занимать чужому игроку. */
export function isReservedForOther(x: number, y: number, playerId: GamePlayerId): boolean {
  const owner = spawnOwnerAt(x, y);
  return owner !== null && owner !== playerId;
}

export function stepFrom(cell: GameCell, dir: GameDir): GameCell | null {
  const delta = GAME_DIRS.find((d) => d.dir === dir);
  if (!delta) return null;
  return { x: cell.x + delta.dx, y: cell.y + delta.dy };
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
  playerId: GamePlayerId,
  isOccupied: (cell: GameCell) => boolean,
  gateOpen = false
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

  if (!isWalkable(target.x, target.y)) return { kind: 'blocked', reason: 'wall' };

  const owner = spawnOwnerAt(target.x, target.y);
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

/** Границы карты в мировых координатах (для камеры мастера). */
export const GAME_WORLD = {
  minX: GAME_ROOM_A_X,
  minY: 0,
  maxX: GAME_ROOM_B_X + GAME_ROOM_SIZE,
  maxY: GAME_ROOM_SIZE,
};
