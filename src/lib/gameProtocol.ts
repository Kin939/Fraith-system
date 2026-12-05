/** Протокол WebSocket-канала секретной мини-игры (см. src/lib/gameMap.ts). */
import type {
  GameCell,
  GameCubeId,
  GameDir,
  GamePlayerId,
  GameTvMove,
  GameTvPoint,
} from './gameMap';

export type GameRole = 'dm' | 'player';

/** Публичное состояние кубика. */
export interface GamePlayerState {
  /** Стабильный ключ кубика: `p1`…`p3` — ровно по номеру игрока. */
  key: string;
  playerId: GameCubeId;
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

/**
 * Эмоции телевизора — квадраты на панели мастера. `natural` — обычное лицо,
 * остальные — из пака спрайтов: радость, грусть, злость, скепсис, подозрение
 * и безумие. У каждой есть «говорящий» вариант с открытым ртом.
 */
export type GameTvEmotion = 'natural' | 'happy' | 'sad' | 'angry' | 'sceptic' | 'sus' | 'maniac';

export const GAME_TV_EMOTIONS: GameTvEmotion[] = [
  'natural',
  'happy',
  'sad',
  'angry',
  'sceptic',
  'sus',
  'maniac',
];

/**
 * Фазы телевизора:
 *  • `off` — выключен, на экране белый шум;
 *  • `waking` — мастер взял контроль, экран просыпается;
 *  • `on` — под контролем, глаза смотрят за курсором мастера;
 *  • `sleeping` — контроль отпущен, экран засыпает в шум.
 */
export type GameTvPhase = 'off' | 'waking' | 'on' | 'sleeping';

/** Кусок текста своего цвета: мастер красит не всё сообщение, а выделение. */
export interface GameTextRun {
  text: string;
  /** `#rrggbb`; для сообщений игроков — цвет игрока. */
  color: string;
}

export interface GameTvMessage {
  id: number;
  runs: GameTextRun[];
  /** Символов во всём сообщении — от них зависит и время жизни, и рот. */
  chars: number;
  /** Серверное время начала печати. */
  startedAt: number;
  /** Серверное время, когда сообщение исчезает. */
  expiresAt: number;
  emotion: GameTvEmotion;
}

export interface GameTvState {
  phase: GameTvPhase;
  /** Когда фаза началась (серверное время) — от этого считаются анимации. */
  phaseAt: number;
  emotion: GameTvEmotion;
  /** Куда смотрит: −1…1 по осям, из центра корпуса на курсор мастера. */
  look: { x: number; y: number };
  /** Текущее сообщение. Игроку вне комнаты телевизор не отдаётся вовсе. */
  message: GameTvMessage | null;
  /** Сколько длится текущая переходная фаза. */
  transitionMs: number;
  /** Центр корпуса в мировых координатах: мастер переносит телевизор по карте. */
  at: GameTvPoint;
  /** Откуда и когда начался перелёт; `null` — корпус стоит на месте. */
  move: GameTvMove | null;
}

/** Сообщение игрока над головой. */
export interface GameChatEntry {
  id: number;
  playerId: GameCubeId;
  color: string;
  runs: GameTextRun[];
  chars: number;
  cell: GameCell;
  startedAt: number;
  expiresAt: number;
}

export interface GameSnapshotPayload {
  players: GamePlayerState[];
  /** Серверное время (мс) — клиент считает смещение часов. */
  now: number;
  /** Длительность личного кулдауна шага. */
  cooldownMs: number;
  /**
   * Телевизор. `null` — игрок не в той комнате, где он висит: ни экрана, ни
   * эмоций, ни текста он не получает вообще (мастер видит всегда).
   */
  tv: GameTvState | null;
}

export interface GameShatterPayload {
  playerId: GameCubeId;
  color: string;
  /**
   * Где кубик погиб: точка на барьере (шаг в стекло) или центр его собственной
   * клетки (разряд мастера).
   */
  at: { x: number; y: number };
  /** Куда вернулся игрок. */
  respawn: GameCell;
  /**
   * `barrier` — кубик въезжает в стекло и рассыпается (умолчание),
   * `lightning` — мастер убивает кубик разрядом на месте.
   */
  kind?: 'barrier' | 'lightning';
  serverNow: number;
}

/** Мастер перенёс кубик: откуда и куда — чтобы все увидели полёт кометы. */
export interface GameTeleportPayload {
  playerId: GameCubeId;
  color: string;
  from: GameCell;
  to: GameCell;
  serverNow: number;
}

export type GameDenyReason =
  | 'cooldown'
  | 'wall'
  | 'occupied'
  | 'reserved'
  | 'gate'
  | 'spectator'
  | 'bad-message';

export type GameClientMessage =
  | { type: 'hello' }
  | { type: 'ping' }
  /** Вкладка игрока видима/скрыта — для «кто сейчас в комнате». */
  | { type: 'presence'; payload: { visible: boolean } }
  | { type: 'move'; payload: { dir: GameDir } }
  /** Мастер двигает кубик: без кулдауна, но по тем же правилам клеток. */
  | { type: 'dm-move'; payload: { playerId: GameCubeId; dir: GameDir } }
  /** Мастер переносит кубик в клетку, куда кликнул (правила проверяет сервер). */
  | { type: 'dm-teleport'; payload: { playerId: GameCubeId; cell: GameCell } }
  /** Мастер убивает кубик разрядом: тот рассыпается и возвращается на спавн. */
  | { type: 'dm-kill'; payload: { playerId: GameCubeId } }
  /** Мастер берёт телевизор под контроль (клик по корпусу). */
  | { type: 'tv-claim' }
  /** Мастер отпускает контроль — телевизор засыпает в белый шум. */
  | { type: 'tv-release' }
  /** Мастер меняет эмоцию телевизора. */
  | { type: 'tv-emote'; payload: { emotion: GameTvEmotion } }
  /** Телевизор говорит: куски текста со своими цветами. */
  | { type: 'tv-say'; payload: { runs: GameTextRun[] } }
  /** Взгляд мастера: куда смотрят глаза телевизора (нормированные −1…1). */
  | { type: 'tv-look'; payload: { x: number; y: number } }
  /**
   * Мастер переносит телевизор: точка карты (не клетка), корпус летит туда
   * две секунды. Позиция запоминается на сервере и остаётся после перезахода.
   */
  | { type: 'tv-move'; payload: { x: number; y: number } }
  /** Игрок говорит: текст над головой на три секунды. */
  | { type: 'say'; payload: { text: string } };

export type GameServerMessage =
  | { type: 'sync'; payload: GameSnapshotPayload }
  | { type: 'players'; payload: GameSnapshotPayload }
  | { type: 'clock'; payload: { now: number } }
  | { type: 'shatter'; payload: GameShatterPayload }
  /** Кубик перенесён мастером — все видят, как комета летит к новой клетке. */
  | { type: 'teleport'; payload: GameTeleportPayload }
  | { type: 'denied'; payload: { reason: GameDenyReason; retryAt?: number } }
  | { type: 'pong'; payload: { now: number } }
  /** Телевизор заговорил — тем, кто его видит (мастеру и жителям комнаты). */
  | { type: 'tv-say'; payload: GameTvMessage & { phase: GameTvPhase; phaseAt: number; emotion: GameTvEmotion } }
  /** Взгляд глаз: приходит часто и без снапшота, чтобы вести его в реальном времени. */
  | { type: 'tv-look'; payload: { x: number; y: number } }
  /** Сообщение игрока над головой. */
  | { type: 'say'; payload: GameChatEntry }
  /**
   * Голос телевизора тем, кто его не видит: текст и морду получают только
   * жители комнаты B, а писк слышат все — звук проходит сквозь стены.
   */
  | { type: 'tv-voice'; payload: { emotion: GameTvEmotion; chars: number; startedAt: number } };
