/**
 * Секретная мини-игра «Комната» — общая геометрия и правила шага.
 *
 * Модуль импортируется и клиентом (canvas-рендер), и Durable Object (GameRoom),
 * поэтому правила движения описаны в одном месте: клиент рисует стрелки только
 * там, где сервер действительно разрешит шаг.
 *
 * Карта:
 *
 *   y=0  ┌───┬───┬───┬───┬───┐
 *   y=1  │ ● │   │   │   │   │
 *   y=2  │ ● │   │   │   │   ├───┬───┊▒▒▒
 *   y=3  │ ● │   │   │   │   │   │   ┊
 *   y=4  └───┴───┴───┴───┴───┘
 *        x=0 1   2   3   4   5   6   7
 *
 *   ●  — точки возрождения трёх игроков (левая колонка, центральные три клетки),
 *        каждая принадлежит только своему игроку;
 *   5–6 — коридор шириной в одну клетку и длиной в две;
 *   7   — клетка белого шума в конце коридора;
 *   ┊   — барьер: вертикальная плоскость через центр последней клетки
 *        коридора (x = 6.5), растянутая на весь экран. Шагнуть в неё можно —
 *        это и есть пересечение, — но кубик рассыпается и возвращается на спавн.
 */

export type GameDir = 'n' | 'e' | 's' | 'w';
export type GamePlayerId = 1 | 2 | 3;

export interface GameCell {
  x: number;
  y: number;
}

/**
 * Один шаг в минуту — но таймер личный: он стартует в момент, когда кубик
 * встал на новую клетку, а не на общей границе минуты. Игрок, зашедший в
 * комнату в :37, ждёт до :37 следующей минуты, а не до :00.
 */
export const GAME_STEP_COOLDOWN_MS = 60_000;
/** Сторона комнаты в клетках. */
export const GAME_ROOM_SIZE = 5;
export const GAME_CORRIDOR_Y = 2;
export const GAME_CORRIDOR_XS = [5, 6] as const;
/** Клетка белого шума в конце коридора — стоять в ней нельзя. */
export const GAME_NOISE_CELL: GameCell = { x: 7, y: 2 };
/** Клетка, через центр которой проходит барьер (последняя клетка коридора). */
export const GAME_BARRIER_CELL: GameCell = { x: 6, y: 2 };
/** Вертикальная плоскость барьера — через центр этой клетки, на весь экран. */
export const GAME_BARRIER_X = 6.5;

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

export function isCorridorCell(x: number, y: number): boolean {
  return y === GAME_CORRIDOR_Y && (GAME_CORRIDOR_XS as readonly number[]).includes(x);
}

/** Проходимые клетки: комната 5×5 и две клетки коридора. */
export function isWalkable(x: number, y: number): boolean {
  return isRoomCell(x, y) || isCorridorCell(x, y);
}

export function isNoiseCell(x: number, y: number): boolean {
  return x === GAME_NOISE_CELL.x && y === GAME_NOISE_CELL.y;
}

/** Клетка барьера: стоять в ней нельзя — вход означает пересечение плоскости. */
export function isBarrierCell(x: number, y: number): boolean {
  return x === GAME_BARRIER_CELL.x && y === GAME_BARRIER_CELL.y;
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
 * `isOccupied` — занята ли клетка другим живым кубиком.
 */
export function evaluateStep(
  cell: GameCell,
  dir: GameDir,
  playerId: GamePlayerId,
  isOccupied: (cell: GameCell) => boolean
): GameStepOutcome {
  const target = stepFrom(cell, dir);
  if (!target) return { kind: 'blocked', reason: 'wall' };

  if (isBarrierCell(target.x, target.y)) {
    // Шаг в клетку барьера = пересечение плоскости: кубик рассыпается.
    return { kind: 'cross', cell: target, at: { x: GAME_BARRIER_X, y: target.y + 0.5 } };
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
  minX: 0,
  minY: 0,
  maxX: GAME_NOISE_CELL.x + 1,
  maxY: GAME_ROOM_SIZE,
};
