/** Протокол WebSocket-канала секретной мини-игры (см. src/lib/gameMap.ts). */
import type { GameCell, GameDir, GamePlayerId } from './gameMap';

export type GameRole = 'dm' | 'player';

/** Публичное состояние кубика. */
export interface GamePlayerState {
  /** Стабильный ключ: `p1`…`p3`. */
  key: string;
  playerId: GamePlayerId;
  /** Цвет системы игрока (акцент его темы). */
  color: string;
  cell: GameCell;
  /**
   * Серверное время (мс), когда кубик снова сможет шагнуть; `0` — можно прямо
   * сейчас. Считается от момента хода, поэтому таймер у каждого свой. Чужие
   * значения всегда приходят нулевыми: готовность другого игрока не видна.
   */
  readyAt: number;
  /** Есть ли у игрока живое соединение с комнатой. */
  online: boolean;
  /**
   * Сидит ли игрок прямо сейчас в комнате: соединение есть и вкладка не
   * свёрнута. Именно по этому полю куб темнеет — видно, кто реально смотрит
   * на карту, а кто просто держит сокет.
   */
  present: boolean;
}

export interface GameSnapshotPayload {
  players: GamePlayerState[];
  /** Серверное время (мс) — клиент считает смещение часов. */
  now: number;
  /** Длительность личного кулдауна шага. */
  cooldownMs: number;
}

export interface GameShatterPayload {
  playerId: GamePlayerId;
  color: string;
  /** Точка на барьере, где рассыпался кубик. */
  at: { x: number; y: number };
  /** Куда вернулся игрок. */
  respawn: GameCell;
  serverNow: number;
}

export type GameDenyReason = 'cooldown' | 'wall' | 'occupied' | 'reserved' | 'spectator' | 'bad-message';

export type GameClientMessage =
  | { type: 'hello' }
  | { type: 'ping' }
  /** Вкладка игрока видима/скрыта — для «кто сейчас в комнате». */
  | { type: 'presence'; payload: { visible: boolean } }
  | { type: 'move'; payload: { dir: GameDir } }
  /** Мастер двигает чужой кубик: без кулдауна, но по тем же правилам клеток. */
  | { type: 'dm-move'; payload: { playerId: GamePlayerId; dir: GameDir } };

export type GameServerMessage =
  | { type: 'sync'; payload: GameSnapshotPayload }
  | { type: 'players'; payload: GameSnapshotPayload }
  | { type: 'clock'; payload: { now: number } }
  | { type: 'shatter'; payload: GameShatterPayload }
  | { type: 'denied'; payload: { reason: GameDenyReason; retryAt?: number } }
  | { type: 'pong'; payload: { now: number } };
