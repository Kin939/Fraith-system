import { DurableObject } from 'cloudflare:workers';
import {
  GAME_BARRIER_X,
  GAME_CHAT_COOLDOWN_MS,
  GAME_CHAT_MAX_CHARS,
  GAME_CHAT_MS,
  GAME_DEFAULT_COLORS,
  GAME_ENTITY_BEAM_MS,
  GAME_ENTITY_KILL_DELAY_MS,
  GAME_ENTITY_HOLD_MS,
  GAME_ENTITY_TEXTS,
  GAME_ENTITY_TRIGGER_CELL,
  GAME_ENTITY_TYPE_MS,
  GAME_ENTITY_WAVE_MS,
  GAME_GATE_CELL,
  GAME_LOCK_BARRIER_X,
  GAME_LOCK_MAX_VALUE,
  GAME_PLAYER_IDS,
  GAME_STEP_COOLDOWN_MS,
  GAME_TV_CENTER,
  GAME_TV_MOVE_MS,
  GAME_TV_SLEEP_MS,
  GAME_TV_TEXT_MAX_CHARS,
  GAME_TV_WAKE_MS,
  clampTvPoint,
  crushedByGate,
  crushedByLock,
  cubeKeyOf,
  evaluateStep,
  evaluateTeleport,
  isGateOpen,
  isNearLockPad,
  isNearRadio,
  isNoiseCell,
  makeOccupancyCheck,
  moveReadyAt,
  respawnCellFor,
  sameCell,
  tvPointAt,
  tvTextLifetime,
  type GameCell,
  type GameCubeId,
  type GameDir,
  type GamePlayerId,
  type GameTvMove,
} from '../src/lib/gameMap';
import { GAME_RADIO_CHANNELS } from '../src/lib/morse';
// Код замка живёт только в воркере: в клиентский бандл он не попадает.
import { GAME_LOCK_CODE } from './secrets';
import { GAME_TV_EMOTIONS } from '../src/lib/gameProtocol';
import type {
  GameChatEntry,
  GameDenyReason,
  GameEntityMessage,
  GameEntityShot,
  GameEntityState,
  GameLockState,
  GameRadioState,
  GameTeleportPayload,
  GamePlayerState,
  GameServerMessage,
  GameTextRun,
  GameTvEmotion,
  GameTvMessage,
  GameTvPhase,
  GameTvState,
} from '../src/lib/gameProtocol';

/**
 * GameRoom — один Durable Object на кампанию для секретной мини-игры «Комната».
 *
 * Ответственность:
 *  • хранит позиции трёх кубиков в SQLite-хранилище DO (позиция живёт вечно);
 *  • проверяет шаг: одна клетка, без диагоналей, одна попытка в минуту;
 *  • не пускает двоих в одну клетку и на чужую точку возрождения;
 *  • рассылает позиции всем подключённым (игроки видят друг друга);
 *  • отдаёт каждому клиенту персональный снапшот: доступность шагов другого
 *    игрока (стрелки) не утекает.
 *
 * DO однопоточный, а запись в storage мы всегда дожидаемся (input gates
 * блокируют следующие события на время записи), поэтому два одновременных
 * нажатия не могут поставить два кубика в одну клетку.
 */

export type GameRoomEnv = Record<string, never>;

interface GameAttachment {
  userId: number;
  role: 'dm' | 'player';
  playerId: GamePlayerId | null;
  color: string;
  /** Вкладка комнаты видима; клиент без `presence` считается присутствующим. */
  visible?: boolean;
}

interface StoredPlayer {
  playerId: GamePlayerId;
  userId: number | null;
  color: string;
  x: number;
  y: number;
  /** Серверное время последнего шага (мс); 0 — ещё не ходил. */
  lastMoveAt: number;
}

interface StoredTv {
  phase: GameTvPhase;
  /** Когда фаза началась (серверное время). */
  phaseAt: number;
  emotion: GameTvEmotion;
  lookX: number;
  lookY: number;
  /** Последнее сообщение; просроченное отбрасывается при чтении. */
  message: GameTvMessage | null;
  /** Центр корпуса в мировых координатах — телевизор летает по карте. */
  x: number;
  y: number;
  /** Откуда и когда начался последний перелёт (мс, серверное время). */
  fromX: number;
  fromY: number;
  moveAt: number;
}

/** Радио: когда включили, до какого времени говорит и кто включил. */
interface StoredRadio {
  /** Кто-то сидит в интерфейсе радио: морзянка играет по кругу. */
  startedAt: number;
  untilAt: number;
  by: GameCubeId | null;
  /** Канал настройки 0…9 — его видно и на карте по ручке. */
  channel: number;
  /** Опорное время поиска волны. */
  epoch: number;
  /**
   * Кто сейчас «держит» радио: первый подошедший кубик. Пока он рядом, знак
   * «?» видит только он, а другим радио не отвечает вовсе. Отошёл — знак тут
   * же достаётся тому, кто стоит рядом.
   */
  nearBy: GameCubeId | null;
}

/** Кодовый замок: решён ли, кто вводит и что уже нажато. */
interface StoredLock {
  solved: boolean;
  owner: GameCubeId | null;
  entry: number[];
  /** Кто держит панель: ровно та же история, что у радио. */
  nearBy: GameCubeId | null;
}

/** Казнь, которую сущность уже назначила: кому, когда и был ли уже луч. */
interface EntityKill {
  playerId: GameCubeId;
  killAt: number;
  firedAt: number;
}

/** Сущность: реплика, луч и очередь тех, кто дошёл до моста. */
interface StoredEntity {
  seq: number;
  message: GameEntityMessage | null;
  shot: GameEntityShot | null;
  /**
   * Очередь: если на мост вошли двое подряд, оба умирают по порядку, а текст
   * меняется на «бесполезно» — второго игрок не «спасает» первого.
   */
  pending: EntityKill[];
}

interface StoredGame {
  version: 1;
  players: Record<string, StoredPlayer>;
  tv?: StoredTv;
  radio?: StoredRadio;
  lock?: StoredLock;
  entity?: StoredEntity;
}

/** Свежий телевизор: выключен, белый шум, глаза смотрят в центр экрана. */
const TV_DEFAULT: StoredTv = {
  phase: 'off',
  phaseAt: 0,
  emotion: 'natural',
  lookX: 0,
  lookY: 0,
  message: null,
  x: GAME_TV_CENTER.x,
  y: GAME_TV_CENTER.y,
  fromX: GAME_TV_CENTER.x,
  fromY: GAME_TV_CENTER.y,
  moveAt: 0,
};

const RADIO_OFF: StoredRadio = {
  startedAt: 0,
  untilAt: 0,
  by: null,
  channel: 0,
  epoch: 0,
  nearBy: null,
};
const LOCK_DEFAULT: StoredLock = { solved: false, owner: null, entry: [], nearBy: null };
const ENTITY_DEFAULT: StoredEntity = { seq: 0, message: null, shot: null, pending: [] };

const TV_EMOTIONS: GameTvEmotion[] = GAME_TV_EMOTIONS;
/** Палитра, которой мастер красит выделенные куски текста. */
const TV_TEXT_COLORS = ['#f4f8ff', '#ff5d5d', '#ffc857', '#7cf0a8', '#6cc8ff', '#c9a6ff'];
const TV_MAX_RUNS = 48;
const CHAT_MAX_CHARS = GAME_CHAT_MAX_CHARS;

const STORAGE_KEY = 'game-state';

function normalizeColor(raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  return /^#[0-9a-fA-F]{3,8}$/.test(raw) ? raw : fallback;
}

function safeSend(ws: WebSocket, message: GameServerMessage): void {
  try {
    ws.send(JSON.stringify(message));
  } catch {
    /* сокет закрылся во время рассылки */
  }
}

export class GameRoom extends DurableObject<GameRoomEnv> {
  private players: Record<string, StoredPlayer> = {};
  private tv: StoredTv = { ...TV_DEFAULT };
  private radio: StoredRadio = { ...RADIO_OFF };
  private lock: StoredLock = { ...LOCK_DEFAULT, entry: [] };
  private entity: StoredEntity = { ...ENTITY_DEFAULT };
  private chatSeq = 0;
  private chatAt = new Map<GameCubeId, number>();
  private loaded = false;
  private loading: Promise<void> | null = null;

  // ---------------------------------------------------------------- lifecycle

  private ensureLoaded(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    if (!this.loading) {
      this.loading = this.load().finally(() => {
        this.loaded = true;
        this.loading = null;
      });
    }
    return this.loading;
  }

  private async load(): Promise<void> {
    const stored = await this.ctx.storage.get<StoredGame>(STORAGE_KEY);
    let dirty = false;

    if (stored?.players) {
      this.players = stored.players;
    } else {
      this.players = {};
      dirty = true;
    }

    if (stored?.tv) {
      this.tv = { ...TV_DEFAULT, ...stored.tv };
    } else {
      this.tv = { ...TV_DEFAULT };
      dirty = true;
    }

    // Сессия за радио живёт только пока игрок в интерфейсе: после перезапуска
    // объекта её нет, а канал настройки остаётся.
    this.radio = stored?.radio
      ? { ...RADIO_OFF, channel: stored.radio.channel ?? 0 }
      : { ...RADIO_OFF };
    this.lock = stored?.lock
      ? { ...LOCK_DEFAULT, ...stored.lock, entry: Array.isArray(stored.lock.entry) ? stored.lock.entry : [] }
      : { ...LOCK_DEFAULT, entry: [] };
    this.entity = stored?.entity
      ? {
          ...ENTITY_DEFAULT,
          ...stored.entity,
          // Старое состояние хранило одну казнь объектом — приводим к очереди.
          pending: Array.isArray(stored.entity.pending)
            ? stored.entity.pending
            : stored.entity.pending
              ? [stored.entity.pending]
              : [],
        }
      : { ...ENTITY_DEFAULT, message: null, shot: null, pending: [] };

    // Совместимость с прошлой версией снапшота: кулдаун был общим минутным
    // тиком (`lastMovePulse`) — просто даём такому кубику шаг сразу.
    for (const pid of GAME_PLAYER_IDS) {
      const raw = this.players[pid] as unknown as { lastMoveAt?: number } | undefined;
      if (raw && typeof raw.lastMoveAt !== 'number') raw.lastMoveAt = 0;
    }

    // Три игрока существуют всегда — даже если ещё ни разу не заходили в комнату.
    for (const pid of GAME_PLAYER_IDS) {
      if (!this.players[pid]) {
        const spawn = respawnCellFor(pid);
        this.players[pid] = {
          playerId: pid,
          userId: null,
          color: GAME_DEFAULT_COLORS[pid],
          x: spawn.x,
          y: spawn.y,
          lastMoveAt: 0,
        };
        dirty = true;
      }
    }

    if (dirty) await this.persist();
  }

  private async persist(): Promise<void> {
    await this.ctx.storage.put<StoredGame>(STORAGE_KEY, {
      version: 1,
      players: this.players,
      tv: this.tv,
      radio: this.radio,
      lock: this.lock,
      entity: this.entity,
    });
  }

  // ------------------------------------------------------------------- fetch

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('GameRoom Durable Object Active', { status: 200 });
    }

    await this.ensureLoaded();

    const userId = Number.parseInt(url.searchParams.get('userId') || '0', 10);
    if (!userId) return new Response('Forbidden', { status: 403 });

    const rawPid = Number.parseInt(url.searchParams.get('playerId') || '', 10);
    const playerId: GamePlayerId | null =
      rawPid === 1 || rawPid === 2 || rawPid === 3 ? (rawPid as GamePlayerId) : null;
    const role: 'dm' | 'player' = url.searchParams.get('role') === 'dm' ? 'dm' : 'player';
    const fallback = playerId ? GAME_DEFAULT_COLORS[playerId] : '#7a8296';
    const color = normalizeColor(url.searchParams.get('color'), fallback);

    // Палитра всех игроков из D1: чтобы чужие кубики были нужного цвета даже
    // когда владелец сейчас офлайн.
    let paletteChanged = false;
    const rawPalette = url.searchParams.get('palette');
    if (rawPalette) {
      try {
        const palette = JSON.parse(rawPalette) as Record<string, string>;
        for (const pid of GAME_PLAYER_IDS) {
          const next = normalizeColor(palette[String(pid)] ?? null, this.players[pid].color);
          if (next.toLowerCase() !== this.players[pid].color.toLowerCase()) {
            this.players[pid].color = next;
            paletteChanged = true;
          }
        }
      } catch {
        /* битую палитру игнорируем */
      }
    }

    if (playerId) {
      const me = this.players[playerId];
      if (me.color.toLowerCase() !== color.toLowerCase()) {
        me.color = color;
        paletteChanged = true;
      }
      if (me.userId !== userId) {
        me.userId = userId;
        paletteChanged = true;
      }
    }

    if (paletteChanged) await this.persist();

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const attachment: GameAttachment = { userId, role, playerId, color, visible: true };

    this.ctx.acceptWebSocket(server, [`user:${userId}`]);
    server.serializeAttachment(attachment);

    const now = Date.now();
    this.refreshFurnitureNear();
    safeSend(server, {
      type: 'sync',
      payload: {
        players: this.snapshotFor(attachment),
        now,
        cooldownMs: GAME_STEP_COOLDOWN_MS,
        tv: this.tvState(now),
        radio: this.radioState(now),
        lock: this.lockState(),
        entity: this.entityState(now),
      },
    });
    this.broadcastPlayers();

    return new Response(null, { status: 101, webSocket: client });
  }

  // -------------------------------------------------------------- WS handlers

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    await this.ensureLoaded();
    // Таймер сущности мог не дожить до перезапуска объекта — добиваем по факту
    // любого сообщения: пропустить казнь нельзя, иначе кубик застрянет на мосту.
    if (this.entity.pending.length > 0) await this.settleEntity();

    const attachment = ws.deserializeAttachment() as GameAttachment | null;
    if (!attachment) return;

    type IncomingPayload = {
      dir?: string;
      playerId?: number;
      cell?: { x?: number; y?: number };
      visible?: boolean;
      emotion?: string;
      runs?: Array<{ text?: unknown; color?: unknown }>;
      text?: string;
      x?: number;
      y?: number;
      value?: unknown;
      channel?: unknown;
    };
    let parsed: { type?: string; payload?: IncomingPayload } = {};
    try {
      parsed = JSON.parse(message) as { type?: string; payload?: IncomingPayload };
    } catch {
      return;
    }

    if (parsed.type === 'ping') {
      safeSend(ws, { type: 'pong', payload: { now: Date.now() } });
      return;
    }

    if (parsed.type === 'hello') {
      const now = Date.now();
      safeSend(ws, {
        type: 'sync',
        payload: {
          players: this.snapshotFor(attachment),
          now,
          cooldownMs: GAME_STEP_COOLDOWN_MS,
          tv: this.tvState(now),
          radio: this.radioState(now),
          lock: this.lockState(),
          entity: this.entityState(now),
        },
      });
      return;
    }

    if (parsed.type === 'presence') {
      // Вкладку свернули — куб у всех остальных гаснет; вернулись — зажигается.
      const visible = parsed.payload?.visible !== false;
      if (attachment.visible !== visible) {
        ws.serializeAttachment({ ...attachment, visible });
        this.broadcastPlayers();
        // Мастер ушёл с вкладки — телевизор остаётся без хозяина и засыпает.
        if (!visible && attachment.role === 'dm') {
          await this.sleepTv();
        }
      }
      return;
    }

    if (parsed.type === 'move') {
      await this.handleMove(ws, attachment, parsed.payload?.dir);
      return;
    }

    if (parsed.type === 'dm-move') {
      await this.handleDmMove(ws, attachment, parsed.payload?.playerId, parsed.payload?.dir);
      return;
    }

    if (parsed.type === 'tv-claim') {
      await this.handleTvClaim(ws, attachment);
      return;
    }

    if (parsed.type === 'tv-release') {
      await this.handleTvRelease(ws, attachment);
      return;
    }

    if (parsed.type === 'tv-emote') {
      await this.handleTvEmote(ws, attachment, parsed.payload?.emotion);
      return;
    }

    if (parsed.type === 'tv-say') {
      await this.handleTvSay(ws, attachment, parsed.payload?.runs);
      return;
    }

    if (parsed.type === 'tv-look') {
      this.handleTvLook(ws, attachment, parsed.payload?.x, parsed.payload?.y);
      return;
    }

    if (parsed.type === 'tv-move') {
      await this.handleTvMove(ws, attachment, parsed.payload?.x, parsed.payload?.y);
      return;
    }

    if (parsed.type === 'dm-teleport') {
      await this.handleDmTeleport(ws, attachment, parsed.payload?.playerId, parsed.payload?.cell);
      return;
    }

    if (parsed.type === 'dm-kill') {
      await this.handleDmKill(ws, attachment, parsed.payload?.playerId);
      return;
    }

    if (parsed.type === 'say') {
      await this.handleSay(ws, attachment, parsed.payload?.text);
      return;
    }

    if (parsed.type === 'radio-use') {
      await this.handleRadioUse(ws, attachment, parsed.payload?.playerId);
      return;
    }

    if (parsed.type === 'radio-tune') {
      await this.handleRadioTune(ws, attachment, parsed.payload?.channel);
      return;
    }

    if (parsed.type === 'radio-close') {
      await this.handleRadioClose(ws, attachment);
      return;
    }

    if (parsed.type === 'pin-open') {
      await this.handlePinOpen(ws, attachment, parsed.payload?.playerId);
      return;
    }

    if (parsed.type === 'pin-press') {
      await this.handlePinPress(ws, attachment, parsed.payload?.value);
      return;
    }

    if (parsed.type === 'pin-close') {
      await this.handlePinClose(ws, attachment);
      return;
    }

    if (parsed.type === 'lock-reset') {
      await this.handleLockReset(ws, attachment);
      return;
    }
  }

  // --------------------------------------------------------------- телевизор

  /** Телевизор под контролем: директор взял его сам или он уже просыпается. */
  private tvControlled(now: number): boolean {
    const phase = this.tvState(now).phase;
    return phase === 'on' || phase === 'waking';
  }

  private async handleTvClaim(ws: WebSocket, attachment: GameAttachment): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }
    const now = Date.now();
    if (this.tvState(now).phase === 'on') return;

    this.tv.phase = 'waking';
    this.tv.phaseAt = now;
    this.tv.message = null;
    await this.persist();
    this.broadcastPlayers();
  }

  private async handleTvRelease(ws: WebSocket, attachment: GameAttachment): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }
    await this.sleepTv();
  }

  /**
   * Телевизор засыпает сам, если мастер ушёл: свернул вкладку комнаты,
   * закрыл её или потерял соединение. Существо не должно говорить в пустоту.
   */
  private async sleepTv(): Promise<void> {
    if (this.tv.phase === 'off') return;
    const now = Date.now();
    this.tv.phase = 'sleeping';
    this.tv.phaseAt = now;
    this.tv.message = null;
    this.tv.lookX = 0;
    this.tv.lookY = 0;
    await this.persist();
    this.broadcastPlayers();
  }

  private async handleTvEmote(
    ws: WebSocket,
    attachment: GameAttachment,
    rawEmotion: string | undefined
  ): Promise<void> {
    const emotion = TV_EMOTIONS.find((value) => value === rawEmotion);
    if (attachment.role !== 'dm' || !emotion) {
      this.deny(ws, attachment.role === 'dm' ? 'bad-message' : 'spectator');
      return;
    }
    if (this.tv.emotion === emotion) return;

    this.tv.emotion = emotion;
    await this.persist();
    // Эмоцию видно на морде — сообщение перекрашивает и нижнюю панель мастера.
    this.broadcastPlayers();
  }

  private async handleTvSay(
    ws: WebSocket,
    attachment: GameAttachment,
    rawRuns: Array<{ text?: unknown; color?: unknown }> | undefined
  ): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }

    const now = Date.now();
    if (!this.tvControlled(now)) {
      this.deny(ws, 'spectator');
      return;
    }

    const runs = this.normalizeRuns(rawRuns);
    const chars = runs.reduce((sum, run) => sum + run.text.length, 0);

    this.tv.message =
      chars === 0
        ? null
        : {
            id: (this.tv.message?.id ?? 0) + 1,
            runs,
            chars,
            startedAt: now,
            expiresAt: now + tvTextLifetime(chars),
            emotion: this.tv.emotion,
          };
    await this.persist();

    const state = this.tvState(now);
    if (this.tv.message) {
      // Экран и его текст видны всем: туман войны телевизор не закрывает, а
      // голос клиент озвучивает сам по напечатанным буквам.
      this.broadcastAll({
        type: 'tv-say',
        payload: { ...this.tv.message, phase: state.phase, phaseAt: state.phaseAt, emotion: state.emotion },
      });
    }
    // Панель мастера и жители комнаты видят ещё и фазу (сообщение могло её разбудить).
    this.broadcastPlayers();
  }

  /** Взгляд идёт отдельным лёгким сообщением: без снапшота и без записи в storage. */
  private handleTvLook(
    ws: WebSocket,
    attachment: GameAttachment,
    rawX: number | undefined,
    rawY: number | undefined
  ): void {
    if (attachment.role !== 'dm') return;
    const pick = (value: number | undefined): number =>
      typeof value === 'number' && Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;

    const x = pick(rawX);
    const y = pick(rawY);
    // Дёргать сокетами на каждый пиксель незачем: шлём только заметные сдвиги.
    if (Math.abs(x - this.tv.lookX) < 0.02 && Math.abs(y - this.tv.lookY) < 0.02) return;

    this.tv.lookX = x;
    this.tv.lookY = y;
    this.broadcastAll({ type: 'tv-look', payload: { x, y } });
  }

  /**
   * Мастер уводит телевизор в точку карты (не клетку). Позиция запоминается:
   * после перезахода, переподключения и засыпания корпус стоит там, куда его
   * поставили. Полёт отдаётся клиенту как «откуда + момент старта», поэтому
   * все видят одну и ту же плавную дугу за две секунды, без потока кадров.
   */
  private async handleTvMove(
    ws: WebSocket,
    attachment: GameAttachment,
    rawX: number | undefined,
    rawY: number | undefined
  ): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }
    const now = Date.now();
    if (!this.tvControlled(now)) {
      this.deny(ws, 'spectator');
      return;
    }
    if (
      typeof rawX !== 'number' ||
      typeof rawY !== 'number' ||
      !Number.isFinite(rawX) ||
      !Number.isFinite(rawY)
    ) {
      this.deny(ws, 'bad-message');
      return;
    }

    const target = clampTvPoint({ x: rawX, y: rawY });
    // Стартуем оттуда, где корпус виден сейчас: повторный клик посреди полёта
    // не должен отбрасывать его назад, в начало прошлой дуги.
    const current = tvPointAt({ x: this.tv.x, y: this.tv.y }, this.tvMove(), now);
    // Клик в точку, где корпус уже стоит, ничего не меняет — шлём снапшот
    // впустую. Но пока корпус летит, клик мастера выигрывает всегда: он
    // вправе передумать на полпути, даже если вернулся почти к старой точке.
    const flying = this.tv.moveAt > 0 && now - this.tv.moveAt < GAME_TV_MOVE_MS;
    if (!flying && Math.hypot(target.x - this.tv.x, target.y - this.tv.y) < 0.02) return;

    this.tv.fromX = current.x;
    this.tv.fromY = current.y;
    this.tv.moveAt = now;
    this.tv.x = target.x;
    this.tv.y = target.y;
    await this.persist();
    this.broadcastPlayers();
  }

  /** Перелёт глазами клиента: `null` — корпус уже стоит на месте. */
  private tvMove(): GameTvMove | null {
    if (!this.tv.moveAt) return null;
    return { fromX: this.tv.fromX, fromY: this.tv.fromY, at: this.tv.moveAt };
  }

  /** Чистим куски текста: только строки, только палитра, только по лимиту. */
  private normalizeRuns(raw: Array<{ text?: unknown; color?: unknown }> | undefined): GameTextRun[] {
    if (!Array.isArray(raw)) return [];
    const runs: GameTextRun[] = [];
    let total = 0;

    for (const item of raw.slice(0, TV_MAX_RUNS)) {
      if (typeof item?.text !== 'string') continue;
      const text = item.text.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, GAME_TV_TEXT_MAX_CHARS - total);
      if (!text) continue;
      const color =
        typeof item.color === 'string' && TV_TEXT_COLORS.includes(item.color.toLowerCase())
          ? item.color.toLowerCase()
          : TV_TEXT_COLORS[0];
      runs.push({ text, color });
      total += text.length;
      if (total >= GAME_TV_TEXT_MAX_CHARS) break;
    }

    return runs;
  }

  // ------------------------------------------------------------ радио и код

  /**
   * Чей кубик действует: игрок — всегда свой, мастер — тот, что он назвал.
   * Так мастер может включить радио или открыть замок за кубик, даже если
   * игрок сейчас не в сети: кнопка у мастера всё равно есть.
   */
  private actorCube(
    attachment: GameAttachment,
    requested: unknown,
    near?: (cell: GameCell) => boolean,
    holder?: GameCubeId | null
  ): GameCubeId | null {
    if (attachment.role === 'dm') {
      const id = Number(requested);
      if (id === 1 || id === 2 || id === 3) return id as GameCubeId;
      // Мастер не назвал кубик (потерял выбор, кликнул по мебели на карте) —
      // действуем за того, кто держит мебель, а если такого нет, за первого
      // стоящего рядом.
      if (holder) return holder;
      return near ? this.cubeNear(near) : null;
    }
    return (attachment.playerId ?? null) as GameCubeId | null;
  }

  /**
   * Кто «держит» мебель. Подошёл первый — знак «?» его, и другим радио или
   * панель не отвечает: второй игрок просто не увидит подсказки. Первый отошёл
   * (или погиб и уехал на спавн) — знак тут же достаётся тому, кто рядом.
   */
  private refreshFurnitureNear(): void {
    const pick = (
      current: GameCubeId | null,
      near: (cell: GameCell) => boolean
    ): GameCubeId | null => {
      if (current !== null) {
        const holder = this.players[current];
        if (holder && near({ x: holder.x, y: holder.y })) return current;
      }
      return this.cubeNear(near);
    };
    const radio = pick(this.radio.nearBy, isNearRadio);
    const lock = pick(this.lock.nearBy, isNearLockPad);
    if (radio !== this.radio.nearBy) this.radio = { ...this.radio, nearBy: radio };
    if (lock !== this.lock.nearBy) this.lock = { ...this.lock, nearBy: lock };
  }

  /** Первый кубик, который стоит там, где нужно: за него мастер и действует. */
  private cubeNear(predicate: (cell: GameCell) => boolean): GameCubeId | null {
    for (const id of [1, 2, 3] as GameCubeId[]) {
      const me = this.players[id];
      if (!me) continue;
      if (predicate({ x: me.x, y: me.y })) return id;
    }
    return null;
  }

  /**
   * Игрок включил радио. Оно само проигрывает всю передачу и гаснет: пока идёт
   * код Морзе, повторное нажатие не принимается, — иначе лампочка сбивалась бы
   * на середине буквы.
   */
  private async handleRadioUse(
    ws: WebSocket,
    attachment: GameAttachment,
    requested: unknown
  ): Promise<void> {
    this.refreshFurnitureNear();
    const holder = this.radio.nearBy;
    const playerId = this.actorCube(attachment, requested, isNearRadio, holder);
    if (!playerId) {
      this.deny(ws, 'spectator');
      return;
    }

    const now = Date.now();
    // Сначала проверяем, дотянулся ли игрок: если он стоит в другой комнате,
    // «радио занято» вводило бы в заблуждение — ему нужно просто подойти.
    const me = this.players[playerId];
    if (!isNearRadio({ x: me.x, y: me.y })) {
      this.deny(ws, 'reach');
      return;
    }
    // Радио держит первый подошедший: пока он рядом, второму оно не отвечает.
    if (holder !== null && holder !== playerId) {
      this.deny(ws, 'busy');
      return;
    }
    // За радио сидит кто-то другой — он и крутит шкалу.
    if (this.radio.by !== null && this.radio.by !== playerId) {
      this.deny(ws, 'busy');
      return;
    }
    // Повторное открытие тем же кубиком просто продолжает сессию: морзянка
    // идёт по кругу, обрывать её на середине буквы незачем.
    if (this.radio.by === playerId) {
      this.broadcastPlayers();
      return;
    }

    this.radio = {
      startedAt: now,
      untilAt: 0,
      by: playerId,
      channel: this.radio.channel,
      epoch: now,
      nearBy: holder,
    };
    await this.persist();
    this.broadcastPlayers();
  }

  /**
   * Игрок двигает шкалу настройки: канал виден всем — и в интерфейсе, и на
   * ручке радио на карте.
   */
  private async handleRadioTune(
    ws: WebSocket,
    attachment: GameAttachment,
    rawChannel: unknown
  ): Promise<void> {
    // Мастер крутит шкалу за того, кто сейчас за радио.
    const playerId = attachment.role === 'dm' ? this.radio.by : attachment.playerId;
    if (!playerId) {
      this.deny(ws, 'spectator');
      return;
    }
    if (this.radio.by !== playerId) {
      this.deny(ws, 'spectator');
      return;
    }
    const channel = Number(rawChannel);
    if (!Number.isInteger(channel) || channel < 0 || channel >= GAME_RADIO_CHANNELS) {
      this.deny(ws, 'bad-message');
      return;
    }
    if (this.radio.channel === channel) return;
    this.radio = { ...this.radio, channel };
    await this.persist();
    this.broadcastPlayers();
  }

  /** Игрок закрыл интерфейс — радио гаснет и замолкает. */
  private async handleRadioClose(ws: WebSocket, attachment: GameAttachment): Promise<void> {
    const playerId = attachment.role === 'dm' ? this.radio.by : attachment.playerId;
    if (!playerId || this.radio.by !== playerId) return;
    this.radio = { ...this.radio, by: null, startedAt: 0, untilAt: 0, epoch: 0 };
    await this.persist();
    this.broadcastPlayers();
  }

  /** Игрок открыл пин-код: матрицу видит только он, мастер — журнал нажатий. */
  private async handlePinOpen(
    ws: WebSocket,
    attachment: GameAttachment,
    requested: unknown
  ): Promise<void> {
    this.refreshFurnitureNear();
    const holder = this.lock.nearBy;
    const playerId = this.actorCube(attachment, requested, isNearLockPad, holder);
    if (!playerId) {
      this.deny(ws, 'spectator');
      return;
    }
    if (this.lock.solved) {
      this.deny(ws, 'gate');
      return;
    }

    const me = this.players[playerId];
    if (!isNearLockPad({ x: me.x, y: me.y })) {
      this.deny(ws, 'reach');
      return;
    }
    // Панель держит первый подошедший: второму она не отвечает.
    if (holder !== null && holder !== playerId) {
      this.deny(ws, 'busy');
      return;
    }

    // Новый ввод начинается с чистого листа: прошлые нажатия не тянутся.
    this.lock = { ...this.lock, owner: playerId, entry: [] };
    await this.persist();
    this.broadcastPlayers();
  }

  /**
   * Нажатие числа в матрице. Подсказок нет: сервер молча копит числа и
   * сравнивает последние `GAME_LOCK_CODE.length` с кодом. Ошибка ничего не
   * подсвечивает — просто окно съезжает дальше.
   */
  private async handlePinPress(
    ws: WebSocket,
    attachment: GameAttachment,
    rawValue: unknown
  ): Promise<void> {
    // Мастер жмёт за того, за кого открыл: ввод всё равно один, и матрицу он
    // видит только тогда, когда открыл её сам.
    const playerId = attachment.role === 'dm' ? this.lock.owner : attachment.playerId;
    if (!playerId) {
      this.deny(ws, 'spectator');
      return;
    }
    if (this.lock.owner !== playerId || this.lock.solved) {
      this.deny(ws, 'spectator');
      return;
    }

    const value = Number(rawValue);
    if (!Number.isInteger(value) || value < 1 || value > GAME_LOCK_MAX_VALUE) {
      this.deny(ws, 'bad-message');
      return;
    }

    const entry = [...this.lock.entry, value].slice(-GAME_LOCK_CODE.length);
    const solved =
      entry.length === GAME_LOCK_CODE.length && entry.every((item, index) => item === GAME_LOCK_CODE[index]);

    this.lock = { ...this.lock, solved, owner: solved ? null : playerId, entry: solved ? [] : entry };
    await this.persist();
    this.broadcastPlayers();
  }

  /** Игрок закрыл матрицу — мастер перестаёт видеть его нажатия. */
  private async handlePinClose(ws: WebSocket, attachment: GameAttachment): Promise<void> {
    const playerId = attachment.role === 'dm' ? this.lock.owner : attachment.playerId;
    if (!playerId || this.lock.owner !== playerId) return;
    this.lock = { ...this.lock, owner: null };
    await this.persist();
    this.broadcastPlayers();
  }

  /**
   * Мастер сбрасывает головоломку: код обнуляется, барьер возвращается. Если
   * на пороге кто-то стоит — его убивает закрывшееся стекло, как и у первого
   * барьера.
   */
  private async handleLockReset(ws: WebSocket, attachment: GameAttachment): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }
    this.lock = { ...this.lock, solved: false, owner: null, entry: [] };
    await this.persist();
    this.broadcastPlayers();
    await this.settleLockGate();
  }

  /** Сброс кода на пороге: закрывающееся стекло прорастает сквозь кубик. */
  private async settleLockGate(): Promise<void> {
    const victim = crushedByLock(
      GAME_PLAYER_IDS.map((pid) => ({
        playerId: pid as GameCubeId,
        cell: { x: this.players[pid].x, y: this.players[pid].y },
      })),
      this.lock.solved
    );
    if (victim === null) return;

    const me = this.players[victim];
    const respawn = respawnCellFor(victim);
    const now = Date.now();
    me.x = respawn.x;
    me.y = respawn.y;
    await this.persist();
    await this.explode(victim, { x: GAME_LOCK_BARRIER_X, y: GAME_GATE_CELL.y + 0.5 }, respawn, now);
  }

  // --------------------------------------------------------------- сущность

  /**
   * Кубик вошёл на вторую клетку моста. Сущность замечает его: печатает
   * реплику и через паузу бьёт лучом из глаза. До белого шума не доходит
   * никто — умереть на второй клетке из шести и есть весь замысел.
   *
   * Если кто-то умирает, пока реплика ещё висит, она резко меняется на
   * короткое «бесполезно», а на третий раз — капсом. Так очередь смертей не
   * превращается в повтор одного и того же текста.
   */
  private triggerEntity(playerId: GameCubeId): void {
    const now = Date.now();
    const alive = Boolean(this.entity.message && this.entity.message.expiresAt > now);
    const stage = (alive ? Math.min(3, (this.entity.message?.stage ?? 1) + 1) : 1) as 1 | 2 | 3;
    const text = GAME_ENTITY_TEXTS[stage - 1];
    const typing = text.length * GAME_ENTITY_TYPE_MS;

    this.entity.seq += 1;
    this.entity.message = {
      id: this.entity.seq,
      text,
      startedAt: now,
      expiresAt: now + typing + GAME_ENTITY_HOLD_MS,
      stage,
    };
    this.entity.shot = null;
    // Уже стоящему в очереди новую казнь не назначаем: он и так умрёт.
    if (!this.entity.pending.some((kill) => kill.playerId === playerId)) {
      this.entity.pending.push({ playerId, killAt: now + typing + GAME_ENTITY_KILL_DELAY_MS, firedAt: 0 });
    }

    void this.persist();
    this.broadcastPlayers();
    this.scheduleEntity(Math.min(...this.entity.pending.map((kill) => kill.killAt)) - now + 20);
  }

  /** Таймер сущности: без него луч ждал бы следующего сообщения от клиента. */
  private scheduleEntity(delay: number): void {
    setTimeout(() => {
      void this.settleEntity();
    }, Math.max(20, delay));
  }

  /**
   * Две фазы казни: сначала луч пошёл (его видят все), потом кубик вспыхнул и
   * вернулся на точку возрождения. Функция идемпотентна: её зовут и таймер, и
   * шаг игрока — кто первый, тот и прав.
   */
  private async settleEntity(): Promise<void> {
    const queue = this.entity.pending;
    if (!queue || queue.length === 0) return;
    const now = Date.now();
    const head = queue[0];

    if (now < head.killAt) {
      this.scheduleEntity(head.killAt - now + 20);
      return;
    }

    const me = this.players[head.playerId];
    const at = { x: me.x + 0.5, y: me.y + 0.5 };

    if (!head.firedAt) {
      head.firedAt = now;
      // Смерть не в выстреле, а в его конце: сначала узкий луч доползает до
      // кубика, потом по нему бежит широкая волна. Кубик гибнет ровно тогда,
      // когда волна дошла, — иначе игрок не успевает увидеть анимацию.
      head.killAt = now + GAME_ENTITY_BEAM_MS + GAME_ENTITY_WAVE_MS;
      this.entity.shot = { playerId: head.playerId, at, shotAt: now };
      await this.persist();
      this.broadcastPlayers();
      this.scheduleEntity(GAME_ENTITY_BEAM_MS + GAME_ENTITY_WAVE_MS + 20);
      return;
    }

    queue.shift();
    const respawn = respawnCellFor(head.playerId);
    me.x = respawn.x;
    me.y = respawn.y;
    await this.persist();
    await this.explode(head.playerId, at, respawn, now, 'eye');
    // Следующий в очереди ждёт своей очереди: свой луч, своя смерть.
    if (queue.length > 0) this.scheduleEntity(40);
  }

  /** Задержан ли кубик взглядом сущности: шаг ему сейчас запрещён. */
  private frozenBy(pendingId: GameCubeId): boolean {
    return this.entity.pending.some((kill) => kill.playerId === pendingId);
  }

  /**
   * Что происходит на клетке, куда встал кубик: белый шум растворяет его,
   * вторая клетка моста будит сущность. Обе смерти — не «стены», а часть карты.
   */
  private async handleCellEvents(playerId: GameCubeId): Promise<void> {
    const me = this.players[playerId];

    if (isNoiseCell(me.x, me.y)) {
      const at = { x: me.x + 0.5, y: me.y + 0.5 };
      const respawn = respawnCellFor(playerId);
      const now = Date.now();
      me.x = respawn.x;
      me.y = respawn.y;
      await this.persist();
      await this.explode(playerId, at, respawn, now, 'noise');
      return;
    }

    if (me.x === GAME_ENTITY_TRIGGER_CELL.x && me.y === GAME_ENTITY_TRIGGER_CELL.y) {
      this.triggerEntity(playerId);
      return;
    }
  }

  // -------------------------------------------------------------------- чат

  /** Игрок говорит: текст висит над его кубиком три секунды. */
  private async handleSay(
    ws: WebSocket,
    attachment: GameAttachment,
    rawText: string | undefined
  ): Promise<void> {
    // Мастер говорит только голосом телевизора (`tv-say`): своего кубика у него нет.
    const playerId: GameCubeId | null = attachment.role === 'dm' ? null : attachment.playerId;
    if (playerId === null) {
      this.deny(ws, 'spectator');
      return;
    }

    const text = typeof rawText === 'string' ? rawText.replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX_CHARS) : '';
    if (!text) return;

    const now = Date.now();
    const last = this.chatAt.get(playerId) ?? 0;
    if (now - last < GAME_CHAT_COOLDOWN_MS) return;
    this.chatAt.set(playerId, now);

    const me = this.players[playerId];
    const color = this.players[playerId].color;
    this.chatSeq += 1;
    const entry: GameChatEntry = {
      id: this.chatSeq,
      playerId,
      color,
      runs: [{ text, color }],
      chars: text.length,
      cell: { x: me.x, y: me.y },
      startedAt: now,
      expiresAt: now + GAME_CHAT_MS,
    };

    for (const socket of this.ctx.getWebSockets()) {
      safeSend(socket, { type: 'say', payload: entry });
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.ensureLoaded();
    const attachment = ws.deserializeAttachment() as GameAttachment | null;
    try {
      ws.close();
    } catch {
      /* уже закрыт */
    }
    // Мастер закрыл вкладку — телевизор за ним не идёт, он остаётся один.
    if (attachment?.role === 'dm') {
      await this.sleepTv();
    }
    // Ушёл из интерфейса радио (закрыл вкладку) — радио гаснет: оно звучит
    // только пока кто-то сидит за ним.
    if (attachment?.playerId && this.radio.by === attachment.playerId) {
      this.radio = { ...this.radio, by: null, startedAt: 0, untilAt: 0, epoch: 0 };
      await this.persist();
    }
    this.broadcastPlayers();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  // ------------------------------------------------------------------ helpers

  /** Телевизор глазами клиента: переходные фазы доезжают по времени. */
  private tvState(now: number): GameTvState {
    let phase = this.tv.phase;
    if (phase === 'waking' && now - this.tv.phaseAt >= GAME_TV_WAKE_MS) phase = 'on';
    if (phase === 'sleeping' && now - this.tv.phaseAt >= GAME_TV_SLEEP_MS) phase = 'off';

    const message =
      this.tv.message && this.tv.message.expiresAt > now ? this.tv.message : null;

    return {
      phase,
      phaseAt: this.tv.phaseAt,
      emotion: this.tv.emotion,
      look: { x: this.tv.lookX, y: this.tv.lookY },
      message,
      transitionMs: phase === 'waking' ? GAME_TV_WAKE_MS : phase === 'sleeping' ? GAME_TV_SLEEP_MS : 0,
      at: { x: this.tv.x, y: this.tv.y },
      move: this.tvMove(),
    };
  }

  /** Радио глазами клиента: горит ровно до конца передачи. */
  private radioState(now: number): GameRadioState {
    // Сессия живёт, пока игрок в интерфейсе: конца по времени у неё нет.
    const active = this.radio.by !== null;
    return {
      active,
      startedAt: active ? this.radio.startedAt : 0,
      untilAt: 0,
      by: active ? this.radio.by : null,
      channel: this.radio.channel,
      epoch: active ? this.radio.epoch : 0,
      nearBy: this.radio.nearBy,
    };
  }

  private lockState(): GameLockState {
    return {
      solved: this.lock.solved,
      owner: this.lock.owner,
      entry: this.lock.entry,
      length: GAME_LOCK_CODE.length,
      nearBy: this.lock.nearBy,
    };
  }

  /**
   * Сущность глазами клиента. Луч живёт в снапшоте недолго: он уже нарисован,
   * а висеть в состоянии ему незачем — иначе он вспыхивал бы после перезахода.
   */
  private entityState(now: number): GameEntityState {
    const message = this.entity.message && this.entity.message.expiresAt > now ? this.entity.message : null;
    const shot =
      this.entity.shot &&
      now - this.entity.shot.shotAt < GAME_ENTITY_BEAM_MS + GAME_ENTITY_WAVE_MS + 700
        ? this.entity.shot
        : null;
    return { message, shot };
  }

  private snapshotFor(attachment: GameAttachment | null): GamePlayerState[] {
    const { online, present } = this.presence();
    return this.snapshotPlayers(attachment, online, present);
  }

  private snapshotPlayers(
    attachment: GameAttachment | null,
    online: Set<GamePlayerId>,
    present: Set<GamePlayerId>
  ): GamePlayerState[] {
    return GAME_PLAYER_IDS.map((pid) => {
      const p = this.players[pid];
      return {
        key: `p${pid}`,
        playerId: pid,
        color: p.color,
        cell: { x: p.x, y: p.y },
        // Чужая готовность к шагу клиенту не нужна и не отдаётся.
        readyAt: attachment?.playerId === pid ? moveReadyAt(p.lastMoveAt) : 0,
        online: online.has(pid),
        present: present.has(pid),
      };
    });
  }

  /**
   * Два разных вопроса: `online` — есть соединение, `present` — игрок ещё и
   * смотрит на комнату. У одного игрока может быть несколько вкладок, поэтому
   * достаточно одной видимой.
   */
  private presence(): { online: Set<GamePlayerId>; present: Set<GamePlayerId> } {
    const online = new Set<GamePlayerId>();
    const present = new Set<GamePlayerId>();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as GameAttachment | null;
      if (!att?.playerId) continue;
      online.add(att.playerId);
      if (att.visible !== false) present.add(att.playerId);
    }
    return { online, present };
  }

  private broadcastPlayers(): void {
    // Перед каждой рассылкой: держатель мебели мог отойти — знак «?» переходит
    // к тому, кто стоит рядом, сразу, а не после следующего хода.
    this.refreshFurnitureNear();
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as GameAttachment | null;
      safeSend(ws, {
        type: 'players',
        payload: {
          players: this.snapshotFor(att),
          now,
          cooldownMs: GAME_STEP_COOLDOWN_MS,
          tv: this.tvState(now),
          radio: this.radioState(now),
          lock: this.lockState(),
          entity: this.entityState(now),
        },
      });
    }
  }

  /**
   * Рассылка всем в комнате. Так уходят сообщения телевизора: туман войны его не
   * прячет, поэтому экран, текст и взгляд видят и Мастер, и все игроки — где бы
   * кубик ни стоял.
   */
  private broadcastAll(message: GameServerMessage): void {
    for (const ws of this.ctx.getWebSockets()) safeSend(ws, message);
  }

  private deny(ws: WebSocket, reason: GameDenyReason, retryAt?: number): void {
    safeSend(ws, { type: 'denied', payload: retryAt ? { reason, retryAt } : { reason } });
  }

  // -------------------------------------------------------------------- move

  private async handleMove(
    ws: WebSocket,
    attachment: GameAttachment,
    rawDir: string | undefined
  ): Promise<void> {
    const dir = this.parseDir(rawDir);
    if (!dir) {
      this.deny(ws, 'bad-message');
      return;
    }

    const playerId = attachment.playerId;
    if (!playerId) {
      this.deny(ws, 'spectator');
      return;
    }

    // Сущность держит кубик взглядом, пока говорит: уйти с моста нельзя —
    // это и есть её казнь, а не случайная смерть на бегу.
    if (this.frozenBy(playerId)) {
      this.deny(ws, 'frozen');
      return;
    }

    await this.applyStep(ws, playerId, dir, { now: Date.now(), enforceCooldown: true });
  }

  /**
   * Мастер двигает любой кубик сколько угодно часто: личный кулдаун — правило
   * игрока, а не физика комнаты. Стены, занятые клетки и чужие точки
   * возрождения остаются неприкосновенными.
   */
  private async handleDmMove(
    ws: WebSocket,
    attachment: GameAttachment,
    rawPlayerId: number | undefined,
    rawDir: string | undefined
  ): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }

    const playerId = this.parsePlayerId(rawPlayerId);
    const dir = this.parseDir(rawDir);
    if (playerId === null || !dir) {
      this.deny(ws, 'bad-message');
      return;
    }

    // Личный кулдаун — правило игрока, а не физика комнаты.
    await this.applyStep(ws, playerId, dir, { now: Date.now(), enforceCooldown: false });
  }

  // --------------------------------------------------- телепорт и убийство

  /**
   * Мастер переносит кубик игрока в клетку, куда кликнул. Правила те же, что у
   * шага (стены, занятые клетки, чужие спавны), плюс закрытый порог: телепорт
   * туда — мгновенная смерть, и такой ход не предлагается.
   */
  private async handleDmTeleport(
    ws: WebSocket,
    attachment: GameAttachment,
    rawPlayerId: number | undefined,
    rawCell: { x?: unknown; y?: unknown } | undefined
  ): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }
    const playerId = this.parsePlayerId(rawPlayerId);
    const target = this.parseCell(rawCell);
    if (playerId === null || !target) {
      this.deny(ws, 'bad-message');
      return;
    }

    const me = this.players[playerId];
    const from: GameCell = { x: me.x, y: me.y };
    const isOccupied = makeOccupancyCheck(
      GAME_PLAYER_IDS.filter((pid) => pid !== playerId).map((pid) => ({
        key: `p${pid}`,
        cell: { x: this.players[pid].x, y: this.players[pid].y },
      })),
      cubeKeyOf(playerId)
    );
    const outcome = evaluateTeleport(
      playerId,
      from,
      target,
      isOccupied,
      this.gateOpened(),
      this.lock.solved
    );
    if (outcome.kind === 'blocked') {
      this.deny(ws, outcome.reason);
      return;
    }

    me.x = outcome.cell.x;
    me.y = outcome.cell.y;
    await this.persist();

    // Все видят одно и то же: комета летит из старой клетки в новую.
    const payload: GameTeleportPayload = {
      playerId,
      color: this.players[playerId].color,
      from,
      to: { x: me.x, y: me.y },
      serverNow: Date.now(),
    };
    for (const socket of this.ctx.getWebSockets()) {
      safeSend(socket, { type: 'teleport', payload });
    }
    this.broadcastPlayers();
    // Кубик ушёл с плиты — ворота могли закрыться.
    await this.settleGate();
    // Мастер тоже может поставить кубик на мост: сущность и шум работают и тут.
    await this.handleCellEvents(playerId);
  }

  /**
   * Мастер убивает кубик: разряд бьёт в него на месте, кубик рассыпается и
   * возвращается на свою точку возрождения.
   */
  private async handleDmKill(
    ws: WebSocket,
    attachment: GameAttachment,
    rawPlayerId: number | undefined
  ): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }
    const playerId = this.parsePlayerId(rawPlayerId);
    if (playerId === null) {
      this.deny(ws, 'bad-message');
      return;
    }

    const me = this.players[playerId];
    const at = { x: me.x + 0.5, y: me.y + 0.5 };
    const respawn = respawnCellFor(playerId);
    const now = Date.now();
    me.x = respawn.x;
    me.y = respawn.y;
    await this.persist();
    await this.explode(playerId, at, respawn, now, 'lightning');
    // Кубик ушёл с плиты — ворота могли закрыться.
    await this.settleGate();
  }

  private parsePlayerId(raw: number | undefined): GamePlayerId | null {
    return raw === 1 || raw === 2 || raw === 3 ? (raw as GamePlayerId) : null;
  }

  private parseCell(raw: { x?: unknown; y?: unknown } | undefined): GameCell | null {
    if (!raw) return null;
    const x = Number(raw.x);
    const y = Number(raw.y);
    if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
    return { x, y };
  }

  private parseDir(raw: string | undefined): GameDir | null {
    return raw === 'n' || raw === 'e' || raw === 's' || raw === 'w' ? raw : null;
  }

  private async applyStep(
    ws: WebSocket,
    playerId: GameCubeId,
    dir: GameDir,
    options: { now: number; enforceCooldown: boolean }
  ): Promise<void> {
    const me = this.players[playerId];
    const now = options.now;

    if (options.enforceCooldown) {
      const readyAt = moveReadyAt(me.lastMoveAt);
      if (now < readyAt) {
        this.deny(ws, 'cooldown', readyAt);
        return;
      }
    }

    const otherCells: Array<{ key: string; cell: GameCell }> = [];
    for (const pid of GAME_PLAYER_IDS) {
      if (pid === playerId) continue;
      otherCells.push({ key: `p${pid}`, cell: { x: this.players[pid].x, y: this.players[pid].y } });
    }
    const isOccupied = makeOccupancyCheck(otherCells, cubeKeyOf(playerId));

    const from: GameCell = { x: me.x, y: me.y };
    // Первый барьер решают плиты, второй — код: оба состояния сервер знает.
    const outcome = evaluateStep(from, dir, playerId, isOccupied, this.gateOpened(), this.lock.solved);

    if (outcome.kind === 'blocked') {
      this.deny(ws, outcome.reason);
      return;
    }

    // Кубик встал на новую клетку — только с этого момента идёт личный таймер
    // следующего шага (ход мастера чужой таймер не трогает).
    if (options.enforceCooldown) me.lastMoveAt = now;

    if (outcome.kind === 'cross') {
      const respawn = respawnCellFor(playerId);
      me.x = respawn.x;
      me.y = respawn.y;
      await this.persist();
      await this.explode(playerId, outcome.at, respawn, now);
      // Кубик ушёл с плиты — ворота могли закрыться.
      await this.settleGate();
      return;
    }

    if (sameCell(from, outcome.cell)) return;
    me.x = outcome.cell.x;
    me.y = outcome.cell.y;
    await this.persist();
    this.broadcastPlayers();
    // Шаг мог снять кого-то с плиты: если барьер закрылся, а кто-то стоит на
    // пороге — стекло прорастает сквозь кубик, и он умирает.
    await this.settleGate();
    // Клетка могла оказаться не простой: белый шум на конце моста или вторая
    // клетка моста, где кубик замечает сущность.
    await this.handleCellEvents(playerId);
  }

  /**
   * Кубик погиб и возвращается на свою точку возрождения. `kind`: о стекло
   * (кубик въезжает в барьер) или разрядом мастера (на месте, «молнией»).
   */
  private async explode(
    playerId: GameCubeId,
    at: { x: number; y: number },
    respawn: GameCell,
    now: number,
    kind: 'barrier' | 'lightning' | 'eye' | 'noise' = 'barrier'
  ): Promise<void> {
    const color = this.players[playerId].color;
    const payload = { playerId, color, at, respawn, kind, serverNow: now };
    for (const socket of this.ctx.getWebSockets()) {
      safeSend(socket, { type: 'shatter', payload });
    }
    this.broadcastPlayers();
  }

  /** Открыт ли барьер по текущим клеткам. */
  private gateOpened(): boolean {
    return isGateOpen(this.playerCells());
  }

  private playerCells(): Array<{ cell: GameCell }> {
    return GAME_PLAYER_IDS.map((pid) => ({
      cell: { x: this.players[pid].x, y: this.players[pid].y },
    }));
  }

  /**
   * Если барьер закрыт, а чей-то кубик стоит на пороге — этот игрок умирает о
   * стекло. Порог держит только один кубик, поэтому жертва всегда одна.
   */
  private async settleGate(): Promise<void> {
    const victim = crushedByGate(
      GAME_PLAYER_IDS.map((pid) => ({
        playerId: pid as GameCubeId,
        cell: { x: this.players[pid].x, y: this.players[pid].y },
      }))
    );
    if (victim === null) return;

    const me = this.players[victim];
    const respawn = respawnCellFor(victim);
    const now = Date.now();
    me.x = respawn.x;
    me.y = respawn.y;
    await this.persist();
    await this.explode(victim, { x: GAME_BARRIER_X, y: GAME_GATE_CELL.y + 0.5 }, respawn, now);
  }
}
