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
 * Эмоции телевизора — четыре взгляда, квадраты на панели мастера:
 *  • `neutral` — обычный глаз с вертикальной щелью;
 *  • `angry` — красная узкая щель в белых веках;
 *  • `mysterious` — кольцо с шипами и крестом вместо зрачка;
 *  • `staring` — пронзённый насечками глаз с рваным зрачком.
 * Рта у телевизора нет: он не говорит губами, он смотрит.
 */
export type GameTvEmotion = 'neutral' | 'angry' | 'mysterious' | 'staring';

export const GAME_TV_EMOTIONS: GameTvEmotion[] = ['neutral', 'angry', 'mysterious', 'staring'];

/** Старые имена эмоций: сохранённое состояние и старые клиенты не ломаем. */
export const GAME_TV_LEGACY_EMOTIONS: Record<string, GameTvEmotion> = {
  natural: 'neutral',
  happy: 'neutral',
  sad: 'neutral',
  sceptic: 'neutral',
  sus: 'neutral',
  maniac: 'staring',
};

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
  /** Символов во всём сообщении — от них зависит и время жизни, и печать. */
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

/**
 * Радио во второй комнате. Пока передача идёт, радио горит: на экранчике
 * волны, в углу мигает лампочка кодом Морзе. Когда передача закончилась, оно
 * гаснет до следующего взаимодействия.
 */
export interface GameRadioState {
  /**
   * Кто-то сидит в интерфейсе радио: пока он там, радио горит и без остановки
   * повторяет морзянку, а против него идёт поиск волны с числами.
   */
  active: boolean;
  /** Серверное время начала сессии — от него считается лента морзянки. */
  startedAt: number;
  /** Всегда 0: сессия не кончается сама, её закрывает игрок. */
  untilAt: number;
  /** Кто сидит за радио — для панели мастера. */
  by: GameCubeId | null;
  /** Куда настроена шкала: канал 0…9. Видно и на карте — по ручке настройки. */
  channel: number;
  /** Опорное время поиска волны: сигнал перескакивает каждые 10 секунд. */
  epoch: number;
}

/**
 * Кодовый замок над вторым коридором.
 *
 * `solved` — дверь открыта: второй барьер не возвращается сам, его закрывает
 * только мастер. `owner` — кто сейчас вводит код (интерфейс видит только он),
 * `entry` — последние нажатые числа; их же в реальном времени смотрит мастер.
 */
export interface GameLockState {
  solved: boolean;
  owner: GameCubeId | null;
  entry: number[];
  /** Сколько чисел всего нужно ввести — для отображения без подсказок. */
  length: number;
}

/** Реплика сущности в пустоте: печать, время жизни и «капс» на третий раз. */
export interface GameEntityMessage {
  id: number;
  text: string;
  startedAt: number;
  expiresAt: number;
  /** 1 — первая реплика, 2 — «(бесполезно)», 3 — «(БЕСПОЛЕЗНО)». */
  stage: 1 | 2 | 3;
}

/** Луч из глаза сущности: рисуется коротко, сразу после того, как реплика допечаталась. */
export interface GameEntityShot {
  playerId: GameCubeId;
  /** Мировая точка, куда бьёт луч (центр клетки кубика). */
  at: { x: number; y: number };
  shotAt: number;
}

export interface GameEntityState {
  message: GameEntityMessage | null;
  shot: GameEntityShot | null;
}

export interface GameSnapshotPayload {
  players: GamePlayerState[];
  /** Серверное время (мс) — клиент считает смещение часов. */
  now: number;
  /** Длительность личного кулдауна шага. */
  cooldownMs: number;
  /**
   * Телевизор. Приходит всем и всегда: туман войны его не прячет, поэтому и
   * экран, и текст видны каждому игроку — где бы ни стоял его кубик.
   */
  tv: GameTvState;
  /** Радио: включено ли, кем и до какого времени. */
  radio: GameRadioState;
  /** Кодовый замок: решён ли, кто вводит и что уже нажато. */
  lock: GameLockState;
  /** Сущность в пустоте: её реплика и луч. */
  entity: GameEntityState;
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
   * `lightning` — мастер убивает кубик разрядом на месте,
   * `eye` — сущность в пустоте бьёт лучом из глаза,
   * `noise` — кубик растворяется в белом шуме на конце моста.
   */
  kind?: 'barrier' | 'lightning' | 'eye' | 'noise';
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
  | 'bad-message'
  /** Радио уже говорит: пока передача не кончилась, его не трогают. */
  | 'busy'
  /** Взгляд сущности держит кубик на мосту: шаг не получится, пока она говорит. */
  | 'frozen'
  /** Слишком далеко: до радио и до замка нужно дойти, издалека они не слушаются. */
  | 'reach';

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
  | { type: 'say'; payload: { text: string } }
  /** Игрок включил радио: загорается экранчик и лампочка бьёт Морзе. */
  | { type: 'radio-use' }
  /** Игрок подошёл к замку и открыл пин-код (видит его только он). */
  | { type: 'pin-open' }
  /** Игрок нажал число в матрице. Проверяет сервер, подсказок нет. */
  | { type: 'pin-press'; payload: { value: number } }
  /** Игрок закрыл пин-код. */
  | { type: 'pin-close' }
  /** Мастер сбросил головоломку: код обнулён, барьер вернулся. */
  | { type: 'lock-reset' };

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
  /* Отдельного «голоса сквозь стены» больше нет: телевизор виден всем, и
     писк каждый клиент озвучивает сам — по напечатанным буквам. */
