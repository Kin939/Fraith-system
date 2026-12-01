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
   * Тик, на котором игрок уже сходил. Чужие значения всегда приходят нулевыми:
   * доступность шагов другого игрока не видна.
   */
  lastMovePulse: number;
  /** Есть ли у игрока живое соединение. */
  online: boolean;
}

export interface GameSnapshotPayload {
  players: GamePlayerState[];
  /** Серверное время (мс) — клиент считает смещение часов. */
  now: number;
  pulse: number;
  tickMs: number;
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
  | { type: 'move'; payload: { dir: GameDir } };

export type GameServerMessage =
  | { type: 'sync'; payload: GameSnapshotPayload }
  | { type: 'players'; payload: GameSnapshotPayload }
  | { type: 'clock'; payload: { now: number; pulse: number } }
  | { type: 'shatter'; payload: GameShatterPayload }
  | { type: 'denied'; payload: { reason: GameDenyReason; retryAt?: number } }
  | { type: 'pong'; payload: { now: number } };
