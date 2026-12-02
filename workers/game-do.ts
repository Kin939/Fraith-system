import { DurableObject } from 'cloudflare:workers';
import {
  GAME_BARRIER_X,
  GAME_CHAT_COOLDOWN_MS,
  GAME_CHAT_MAX_CHARS,
  GAME_CHAT_MS,
  GAME_DEFAULT_COLORS,
  GAME_DM_CUBE_COLOR,
  GAME_DM_CUBE_ID,
  GAME_DM_CUBE_SPAWN,
  GAME_GATE_CELL,
  GAME_PLAYER_IDS,
  GAME_STEP_COOLDOWN_MS,
  GAME_TV_SLEEP_MS,
  GAME_TV_TEXT_MAX_CHARS,
  GAME_TV_WAKE_MS,
  canSeeTvFrom,
  crushedByGate,
  cubeKeyOf,
  evaluateStep,
  isGateOpen,
  makeOccupancyCheck,
  moveReadyAt,
  respawnCellFor,
  sameCell,
  tvTextLifetime,
  type GameCell,
  type GameCubeId,
  type GameDir,
  type GamePlayerId,
} from '../src/lib/gameMap';
import { GAME_TV_EMOTIONS } from '../src/lib/gameProtocol';
import type {
  GameChatEntry,
  GameDenyReason,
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
}

/**
 * Кубик мастера: четвёртый куб комнаты. Живёт во второй комнате, у него свой
 * спавн (он же точка возрождения) и свой кулдаун шага — обычный, но только
 * пока в него вселились: свободно мастер двигает его без ожидания.
 */
interface StoredDmCube {
  x: number;
  y: number;
  /** Серверное время последнего шага под контролем (мс); 0 — не ходил. */
  lastMoveAt: number;
  /** Вселился ли мастер: куб горит, камера мастера едет за ним. */
  claimed: boolean;
}

interface StoredGame {
  version: 1;
  players: Record<string, StoredPlayer>;
  dm?: StoredDmCube;
  tv?: StoredTv;
}

/** Свежий кубик мастера: стоит на спавне, тусклый, никого не ждёт. */
const DM_CUBE_DEFAULT: StoredDmCube = {
  x: GAME_DM_CUBE_SPAWN.x,
  y: GAME_DM_CUBE_SPAWN.y,
  lastMoveAt: 0,
  claimed: false,
};

/** Свежий телевизор: выключен, белый шум, глаза смотрят в центр экрана. */
const TV_DEFAULT: StoredTv = {
  phase: 'off',
  phaseAt: 0,
  emotion: 'natural',
  lookX: 0,
  lookY: 0,
  message: null,
};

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
  private dm: StoredDmCube = { ...DM_CUBE_DEFAULT };
  private tv: StoredTv = { ...TV_DEFAULT };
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

    if (stored?.dm) {
      this.dm = { ...DM_CUBE_DEFAULT, ...stored.dm };
      // Кубик не бывает «вселён» после перезапуска: мастера рядом нет.
      if (this.dm.claimed) {
        this.dm.claimed = false;
        dirty = true;
      }
    } else {
      this.dm = { ...DM_CUBE_DEFAULT };
      dirty = true;
    }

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
      dm: this.dm,
      tv: this.tv,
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
    safeSend(server, {
      type: 'sync',
      payload: {
        players: this.snapshotFor(attachment),
        now,
        cooldownMs: GAME_STEP_COOLDOWN_MS,
        tv: this.tvVisibleFor(attachment) ? this.tvState(now) : null,
      },
    });
    this.broadcastPlayers();

    return new Response(null, { status: 101, webSocket: client });
  }

  // -------------------------------------------------------------- WS handlers

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    await this.ensureLoaded();

    const attachment = ws.deserializeAttachment() as GameAttachment | null;
    if (!attachment) return;

    type IncomingPayload = {
      dir?: string;
      playerId?: number;
      visible?: boolean;
      emotion?: string;
      runs?: Array<{ text?: unknown; color?: unknown }>;
      text?: string;
      x?: number;
      y?: number;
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
          tv: this.tvVisibleFor(attachment) ? this.tvState(now) : null,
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
        // Мастер ушёл с вкладки — телевизор остаётся без хозяина и засыпает,
        // кубик мастера тоже отпускается.
        if (!visible && attachment.role === 'dm') {
          await this.sleepTv();
          await this.releaseDmCube();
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

    if (parsed.type === 'dm-cube-claim') {
      await this.handleDmCubeClaim(ws, attachment);
      return;
    }

    if (parsed.type === 'dm-cube-release') {
      await this.handleDmCubeRelease(ws, attachment);
      return;
    }

    if (parsed.type === 'dm-cube-move') {
      await this.handleDmCubeMove(ws, attachment, parsed.payload?.dir);
      return;
    }

    if (parsed.type === 'say') {
      await this.handleSay(ws, attachment, parsed.payload?.text);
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

    // Один хозяин: взяв телевизор, мастер выходит из кубика.
    if (this.dm.claimed) {
      this.dm.claimed = false;
      this.dm.lastMoveAt = 0;
    }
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
      this.broadcastToTvViewers({
        type: 'tv-say',
        payload: { ...this.tv.message, phase: state.phase, phaseAt: state.phaseAt, emotion: state.emotion },
      });
      // Кто телевизор не видит — всё равно слышит его голос через стены.
      const voice = {
        type: 'tv-voice' as const,
        payload: { emotion: state.emotion, chars, startedAt: now },
      };
      for (const socket of this.ctx.getWebSockets()) {
        const att = socket.deserializeAttachment() as GameAttachment | null;
        if (this.tvVisibleFor(att)) continue;
        safeSend(socket, voice);
      }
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
    this.broadcastToTvViewers({ type: 'tv-look', payload: { x, y } });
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

  // -------------------------------------------------------------------- чат

  /** Игрок говорит: текст висит над его кубиком три секунды. */
  private async handleSay(
    ws: WebSocket,
    attachment: GameAttachment,
    rawText: string | undefined
  ): Promise<void> {
    // Мастер говорит от лица кубика — только пока в него вселился.
    const playerId: GameCubeId | null =
      attachment.role === 'dm'
        ? this.dm.claimed
          ? GAME_DM_CUBE_ID
          : null
        : attachment.playerId;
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

    const me = this.mover(playerId);
    const color = playerId === GAME_DM_CUBE_ID ? GAME_DM_CUBE_COLOR : this.players[playerId].color;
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
    // Мастер закрыл вкладку — телевизор за ним не идёт, он остаётся один;
    // кубик мастера тоже гаснет.
    if (attachment?.role === 'dm') {
      await this.sleepTv();
      await this.releaseDmCube();
    }
    this.broadcastPlayers();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  // ------------------------------------------------------------------ helpers

  /**
   * Виден ли телевизор этому соединению: мастеру — всегда, игроку — только из
   * второй комнаты. Вне комнаты не уходит ни экран, ни эмоции, ни текст.
   */
  private tvVisibleFor(attachment: GameAttachment | null): boolean {
    if (!attachment) return false;
    if (attachment.role === 'dm') return true;
    if (!attachment.playerId) return false;
    const me = this.players[attachment.playerId];
    return canSeeTvFrom({ x: me.x, y: me.y });
  }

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
    };
  }

  private snapshotFor(attachment: GameAttachment | null): GamePlayerState[] {
    const { online, present } = this.presence();
    const dm: GamePlayerState = {
      key: cubeKeyOf(GAME_DM_CUBE_ID),
      playerId: GAME_DM_CUBE_ID,
      color: GAME_DM_CUBE_COLOR,
      cell: { x: this.dm.x, y: this.dm.y },
      // Кулдаун кубика мастера видит только сам мастер.
      readyAt: attachment?.role === 'dm' ? moveReadyAt(this.dm.lastMoveAt) : 0,
      online: this.dm.claimed,
      present: this.dm.claimed,
      dmCube: true,
      controlled: this.dm.claimed,
    };

    return [dm, ...this.snapshotPlayers(attachment, online, present)];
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
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as GameAttachment | null;
      safeSend(ws, {
        type: 'players',
        payload: {
          players: this.snapshotFor(att),
          now,
          cooldownMs: GAME_STEP_COOLDOWN_MS,
          tv: this.tvVisibleFor(att) ? this.tvState(now) : null,
        },
      });
    }
  }

  /** Рассылка только тем, кто видит телевизор (мастер + жители второй комнаты). */
  private broadcastToTvViewers(message: GameServerMessage): void {
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as GameAttachment | null;
      if (this.tvVisibleFor(att)) safeSend(ws, message);
    }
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

    const playerId: GameCubeId | null =
      rawPlayerId === GAME_DM_CUBE_ID
        ? GAME_DM_CUBE_ID
        : rawPlayerId === 1 || rawPlayerId === 2 || rawPlayerId === 3
          ? (rawPlayerId as GamePlayerId)
          : null;
    const dir = this.parseDir(rawDir);
    if (playerId === null || !dir) {
      this.deny(ws, 'bad-message');
      return;
    }

    // Кубик мастера под контролем живёт по общим правилам: шаг раз в полторы
    // секунды, откуда бы ни пришла команда. Свободный кубик мастер двигает
    // без ожидания, как и остальные кубы.
    const enforceCooldown = playerId === GAME_DM_CUBE_ID && this.dm.claimed;
    await this.applyStep(ws, playerId, dir, { now: Date.now(), enforceCooldown });
  }

  // ------------------------------------------------------- кубик мастера

  /** Мастер вселился в свой кубик: тот загорается, телевизор засыпает. */
  private async handleDmCubeClaim(ws: WebSocket, attachment: GameAttachment): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }
    if (this.dm.claimed) return;

    const now = Date.now();
    // Один хозяин: вселение в кубик отпускает телевизор, и наоборот.
    const tvWasOn = this.tv.phase !== 'off';
    if (tvWasOn) {
      this.tv.phase = 'sleeping';
      this.tv.phaseAt = now;
      this.tv.message = null;
      this.tv.lookX = 0;
      this.tv.lookY = 0;
    }

    this.dm.claimed = true;
    this.dm.lastMoveAt = 0;
    await this.persist();
    this.broadcastPlayers();
  }

  private async handleDmCubeRelease(ws: WebSocket, attachment: GameAttachment): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }
    await this.releaseDmCube();
  }

  /**
   * Мастер вышел из кубика — кубик остаётся на карте, но гаснет и снова
   * подчиняется только свободным ходам мастера.
   */
  private async releaseDmCube(): Promise<void> {
    if (!this.dm.claimed) return;
    this.dm.claimed = false;
    this.dm.lastMoveAt = 0;
    await this.persist();
    this.broadcastPlayers();
  }

  /** Шаг кубика под контролем: обычный кулдаун, как у игрока. */
  private async handleDmCubeMove(
    ws: WebSocket,
    attachment: GameAttachment,
    rawDir: string | undefined
  ): Promise<void> {
    if (attachment.role !== 'dm') {
      this.deny(ws, 'spectator');
      return;
    }
    if (!this.dm.claimed) {
      this.deny(ws, 'spectator');
      return;
    }
    const dir = this.parseDir(rawDir);
    if (!dir) {
      this.deny(ws, 'bad-message');
      return;
    }
    await this.applyStep(ws, GAME_DM_CUBE_ID, dir, { now: Date.now(), enforceCooldown: true });
  }

  private parseDir(raw: string | undefined): GameDir | null {
    return raw === 'n' || raw === 'e' || raw === 's' || raw === 'w' ? raw : null;
  }

  /** Кубик по его id: игроки — из `players`, `0` — кубик мастера. */
  private mover(id: GameCubeId): { x: number; y: number; lastMoveAt: number } {
    return id === GAME_DM_CUBE_ID ? this.dm : this.players[id];
  }

  private async applyStep(
    ws: WebSocket,
    playerId: GameCubeId,
    dir: GameDir,
    options: { now: number; enforceCooldown: boolean }
  ): Promise<void> {
    const me = this.mover(playerId);
    const now = options.now;

    if (options.enforceCooldown) {
      const readyAt = moveReadyAt(me.lastMoveAt);
      if (now < readyAt) {
        this.deny(ws, 'cooldown', readyAt);
        return;
      }
    }

    const otherCells: Array<{ key: string; cell: GameCell }> = [];
    if (playerId !== GAME_DM_CUBE_ID) {
      otherCells.push({ key: cubeKeyOf(GAME_DM_CUBE_ID), cell: { x: this.dm.x, y: this.dm.y } });
    }
    for (const pid of GAME_PLAYER_IDS) {
      if (pid === playerId) continue;
      otherCells.push({ key: `p${pid}`, cell: { x: this.players[pid].x, y: this.players[pid].y } });
    }
    const isOccupied = makeOccupancyCheck(otherCells, cubeKeyOf(playerId));

    const from: GameCell = { x: me.x, y: me.y };
    // Открыт ли барьер — решают плиты, а их состояние целиком выводится из клеток.
    const outcome = evaluateStep(from, dir, playerId, isOccupied, this.gateOpened());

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
  }

  /** Кубик рассыпается о стекло и возвращается на свою точку возрождения. */
  private async explode(
    playerId: GameCubeId,
    at: { x: number; y: number },
    respawn: GameCell,
    now: number
  ): Promise<void> {
    const color =
      playerId === GAME_DM_CUBE_ID ? GAME_DM_CUBE_COLOR : this.players[playerId].color;
    const payload = { playerId, color, at, respawn, serverNow: now };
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
    return [
      ...GAME_PLAYER_IDS.map((pid) => ({
        cell: { x: this.players[pid].x, y: this.players[pid].y },
      })),
      // Кубик мастера — такой же кусок комнаты: он давит плиты и держит проход.
      { cell: { x: this.dm.x, y: this.dm.y } },
    ];
  }

  /**
   * Если барьер закрыт, а чей-то кубик стоит на пороге — этот игрок умирает о
   * стекло. Порог держит только один кубик, поэтому жертва всегда одна.
   */
  private async settleGate(): Promise<void> {
    const victim = crushedByGate([
      ...GAME_PLAYER_IDS.map((pid) => ({
        playerId: pid as GameCubeId,
        cell: { x: this.players[pid].x, y: this.players[pid].y },
      })),
      { playerId: GAME_DM_CUBE_ID as GameCubeId, cell: { x: this.dm.x, y: this.dm.y } },
    ]);
    if (victim === null) return;

    const me = this.mover(victim);
    const respawn = respawnCellFor(victim);
    const now = Date.now();
    me.x = respawn.x;
    me.y = respawn.y;
    await this.persist();
    await this.explode(victim, { x: GAME_BARRIER_X, y: GAME_GATE_CELL.y + 0.5 }, respawn, now);
  }
}
