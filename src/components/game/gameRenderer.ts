import {
  GAME_BARRIER_X,
  GAME_CHAT_MS,
  GAME_DIRS,
  GAME_DM_CUBE_ID,
  GAME_GATE_CELL,
  GAME_PLATE_IDS,
  GAME_PLATES,
  GAME_PLAYER_IDS,
  GAME_ROOM_B_X,
  GAME_ROOM_SIZE,
  GAME_SPAWNS,
  GAME_STEP_COOLDOWN_MS,
  GAME_TV_CENTER,
  GAME_TV_GLITCH_MS,
  GAME_TV_RECT,
  GAME_TV_TYPE_MS,
  GAME_TV_WAKE_MS,
  GAME_VISION_RADIUS,
  GAME_WORLD,
  GAME_DM_CUBE_COLOR,
  GAME_DM_CUBE_SPAWN,
  cellCenter,
  cubeKeyOf,
  evaluateStep,
  gameCellKey,
  isCorridorCell,
  isGateOpen,
  isWalkable,
  makeOccupancyCheck,
  plateAt,
  readyProgress,
  visionFrom,
  visionPolygonFrom,
  type GameCell,
  type GameCubeId,
  type GameDir,
  type GamePlayerId,
} from '../../lib/gameMap';
import type {
  GameChatEntry,
  GamePlayerState,
  GameShatterPayload,
  GameTextRun,
  GameTvEmotion,
  GameTvMessage,
  GameTvPhase,
  GameTvState,
} from '../../lib/gameProtocol';
import { drawTelevision } from './tvView';

/**
 * Морды телевизора — картинки из `public/tv`. Приложение пусть подставит свою
 * фабрику заранее, если хочет отрисовать телевизор до загрузки спрайтов.
 */
export { setTvImageFactory } from './tvView';

/**
 * Canvas-движок секретной комнаты.
 *
 * Стиль: чёрное поле, тонкие белые линии, кубы цвета системы игрока.
 * Единственный намеренно «лишний» элемент — барьер: объёмное свечение,
 * телевизионный шум, хроматическая аберрация, разряды и бегущие волны.
 *
 * Камера: у игрока жёстко привязана к его кубу (верхний вид), у мастера —
 * свободная, двигается перетаскиванием ЛКМ.
 */

/** Насколько тусклый кубик мастера, пока в него не вселились (0…1). */
const DM_CUBE_DIM = 0.62;
/** Сколько живёт электричество вселения. */
const POSSESSION_MS = 1100;

export interface GameRendererOptions {
  canvas: HTMLCanvasElement;
  isDm: boolean;
  selfPlayerId: GamePlayerId | null;
  /** Игрок шагает своим кубом; мастер — любым (второй аргумент). */
  onMove: (dir: GameDir, playerId?: GameCubeId) => void;
  /** Мастер кликнул по корпусу телевизора — берёт его под контроль. */
  onTvClick?: () => void;
  /** Мастер кликнул по своему кубику — вселяется в него (или выходит). */
  onDmCubeClick?: () => void;
  /** Куда смотрит мастер: нормированный вектор от центра корпуса (для сервера). */
  onTvLook?: (x: number, y: number) => void;
  /** Очередная буква голоса телевизора — озвучка у всех, кто видит экран. */
  onTvBeep?: (index: number, emotion: GameTvEmotion) => void;
}

/** Сообщение игрока над головой: живёт на клиенте до `expiresAt`. */
interface ChatView {
  id: number;
  playerId: GameCubeId;
  color: string;
  text: string;
  cell: GameCell;
  startedAt: number;
  expiresAt: number;
}

interface PlayerView {
  key: string;
  playerId: GameCubeId;
  color: string;
  cell: GameCell;
  /** Отрисованный центр в мировых координатах (плавно догоняет клетку). */
  x: number;
  y: number;
  targetX: number;
  targetY: number;
  /** Серверное время, когда кубик снова сможет шагнуть (0 — уже может). */
  readyAt: number;
  online: boolean;
  /** Игрок сейчас в комнате: соединение есть и вкладка на экране. */
  present: boolean;
  /** 0 — куб «горит», 1 — погас (игрока нет). Плавно догоняет `present`. */
  dim: number;
  /** Кубик мастера: тусклый, пока в него не вселились. */
  dmCube?: boolean;
  /** Вселился ли мастер прямо сейчас — от этого зажигается куб. */
  controlled?: boolean;
  /** Время «материализации» после рассыпания. */
  appearAt: number;
}

interface Shard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  rot: number;
  vr: number;
}

/**
 * Смерть кубика о барьер — клиентский спектакль из трёх тактов:
 *  1. куб плавно въезжает в стекло (DEATH_ENTER_MS);
 *  2. в точке касания он рассыпается осколками и вспышкой;
 *  3. маленький вращающийся куб с кометным хвостом летит дугой к спавну.
 * Полёт сервер уже отработал — здесь только представление.
 */
interface DeathAnim {
  key: string;
  color: string;
  /** Когда начался такт (performance.now). */
  startedAt: number;
  /** Откуда куб поехал в стекло (его центр в момент смерти). */
  from: { x: number; y: number };
  /** Точка на плоскости барьера. */
  at: { x: number; y: number };
  /** Точка возрождения (центр клетки). */
  respawn: { x: number; y: number };
  /** Случайный наклон надписи — каждое падение своё. */
  tilt: number;
  burst: boolean;
  landed: boolean;
}

interface ArrowHit {
  dir: GameDir;
  /** Чей это кубик: у игрока всегда свой, у мастера — любой, включая его куб. */
  playerId: GameCubeId;
  x: number;
  y: number;
  radius: number;
  /** Шаг, который кончится смертью о стекло: рисуется знаком «?». */
  interaction?: boolean;
}

const BARRIER_ZONE = 280;

/* Такты смерти кубика о барьер. */
const DEATH_ENTER_MS = 360;
const DEATH_GAP_MS = 90;
const DEATH_COMET_MS = 820;
const DEATH_TOTAL_MS = DEATH_ENTER_MS + DEATH_GAP_MS + DEATH_COMET_MS;
const DEATH_TEXT_MS = 3100;
/** Надпись печатается по букве: шаг между буквами. */
const DEATH_TYPE_MS = 46;
/** Две строки: в пустоте над коридором помещается только узкий столбец. */
const DEATH_TEXT_LINES = ['Доступ', 'заблокирован'];
/** Мастер не может увести кубик чаще, чем раз в четверть секунды. */
const DM_STEP_LOCK_MS = 260;
/** Плавность исчезновения/появления барьера: секунды до полного состояния. */
const GATE_FADE_SEC = 0.22;
const MAX_DPR = 2;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Детерминированный псевдошум 0..1 — для искр и «зерна» без мерцающих скачков. */
function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export class GameRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly isDm: boolean;
  private readonly selfPlayerId: GamePlayerId | null;
  private readonly onMove: (dir: GameDir, playerId?: GameCubeId) => void;
  private readonly onTvClick?: () => void;
  private readonly onDmCubeClick?: () => void;
  private readonly onTvLook?: (x: number, y: number) => void;
  private readonly onTvBeep?: (index: number, emotion: GameTvEmotion) => void;

  private width = 0;
  private height = 0;
  private dpr = 1;
  private baseCell = 80;
  private zoom = 1;

  private players: GamePlayerState[] = [];
  private views = new Map<string, PlayerView>();

  private camera = { x: GAME_WORLD.maxX / 2, y: GAME_WORLD.maxY / 2 };
  private cameraInitialised = false;

  private clockOffset = 0;
  private frame = 0;
  private running = false;
  private lastFrameAt = 0;

  private shards: Shard[] = [];
  private deaths = new Map<string, DeathAnim>();
  /** Последний ход мастера по каждому кубу — защита от спама кликом. */
  private dmStepAt = new Map<GameCubeId, number>();
  /** Электричество вселения: вспышки вокруг кубика, в который вошёл мастер. */
  private possessions: Array<{ x: number; y: number; color: string; startedAt: number; seed: number }> = [];
  /** Полотно разряда: маленький квадрат под эффект, собирается аддитивно. */
  private possessionCanvas: HTMLCanvasElement | null = null;
  /** Кубик, в который вселился мастер: камера едет за ним. */
  private possessedKey: string | null = null;
  /** Открыт ли барьер (по плитам) и насколько он уже проявился: 1 — закрыт. */
  private gateOpen = false;
  private gateFade = 1;
  /** Насколько продавлена каждая плита, 0…1 — плавно догоняет состояние. */
  private plateLevel: Record<string, number> = { a1: 0, a2: 0, b1: 0 };
  /** Когда и на какой высоте кубик коснулся стекла — для разряда. */
  private barrierTouchedAt = -1e9;
  private barrierTouchY = 2.5;
  private flash = 0;
  private arrowHits: ArrowHit[] = [];
  private pointerDown: { x: number; y: number; cameraX: number; cameraY: number } | null = null;
  private dragging = false;

  private barrierCanvas: HTMLCanvasElement | null = null;

  // ----------------------------------------------------------- телевизор и туман
  /** Состояние телевизора с сервера; `null` — игрок не в той комнате. */
  private tv: GameTvState | null = null;
  /** Взгляд глаз: плавно догоняет серверный, чтобы движение было живым. */
  private tvLook = { x: 0, y: 0 };
  /** 0 — спит (шум), 1 — проснулся. */
  private tvAwake = 0;
  /** Кадр рта: в Undertale спрайт не «плывёт», а переключается. */
  private tvMouthOpen = false;
  /** Морда, которую сейчас показываем, — по её смене включаются помехи. */
  private tvEmotion: GameTvEmotion = 'natural';
  /** Когда сменили морду (performance.now), — от этого живут помехи. */
  private tvEmotionAt = -1e9;
  /** Помехи 0…1: сразу после смены лица — единица, через полсекунды — ноль. */
  private tvGlitch = 0;
  /** Фаза и прогресс перехода — для глифов «включение/выключение». */
  private tvPhase: GameTvPhase = 'off';
  private tvProgress = 0;
  /** Дрожь текста у злой морды. */
  private tvFury = 0;
  /** 0…1: текст идёт волной и мелко трясётся — у морды maniac. */
  private tvManiac = 0;
  private tvHover = false;
  private tvLookSentAt = 0;
  /** Сколько букв последнего сообщения уже «прозвучало» — для озвучки. */
  private tvBeeped = { id: -1, count: 0 };
  private chats: ChatView[] = [];

  /** Клетки в поле зрения игрока (у мастера пусто — он видит всё). */
  private visibleCells = new Set<string>();
  /** Клетки, которые игрок уже видел, — рисуются тусклой памятью. */
  private exploredCells = new Set<string>();
  private fogKey = '';
  /** Круг света игрока в мировых координатах: стены дают тени. */
  private visionPolygon: Array<{ x: number; y: number }> = [];
  /** Центр круга света — от него свет гаснет к краю. */
  private visionCenter = { x: 0, y: 0 };

  private resizeObserver: ResizeObserver | null = null;
  /** Маска тумана в низком разрешении: растягивается — значит, края мягкие. */
  private fogCanvas: HTMLCanvasElement | null = null;
  /** Готовый размытый слой тумана: пересобирается только при смене кадра. */
  private fogLayerCanvas: HTMLCanvasElement | null = null;
  /** Подпись кадра тумана (камера, зрение, размер): пока та же — не считаем. */
  private fogSignature = '';
  /** Плитка пола: один градиент на размер клетки вместо градиента на клетку. */
  private floorTileCanvas: HTMLCanvasElement | null = null;
  private floorTilePx = 0;
  /** Память о пройденном: мягкие пятна уже увиденных клеток, в клетках мира. */
  private memoryCanvas: HTMLCanvasElement | null = null;
  private memoryKey = '';

  constructor(options: GameRendererOptions) {
    this.canvas = options.canvas;
    const ctx = this.canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D недоступен');
    this.ctx = ctx;
    this.isDm = options.isDm;
    this.selfPlayerId = options.selfPlayerId;
    this.onMove = options.onMove;
    this.onTvClick = options.onTvClick;
    this.onDmCubeClick = options.onDmCubeClick;
    this.onTvLook = options.onTvLook;
    this.onTvBeep = options.onTvBeep;
    this.loadExplored();
  }

  // ----------------------------------------------------------------- lifecycle

  start(): void {
    if (this.running) return;
    this.running = true;
    this.resize();

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);

    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointercancel', this.handlePointerUp);
    this.canvas.addEventListener('wheel', this.handleWheel, { passive: false });
    this.canvas.addEventListener('contextmenu', this.preventDefault);

    if (this.isDm) this.canvas.style.cursor = 'grab';

    this.lastFrameAt = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  destroy(): void {
    this.running = false;
    cancelAnimationFrame(this.frame);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this.handlePointerUp);
    this.canvas.removeEventListener('wheel', this.handleWheel);
    this.canvas.removeEventListener('contextmenu', this.preventDefault);
    this.shards = [];
    this.deaths.clear();
  }

  setPlayers(players: GamePlayerState[]): void {
    this.players = players;
    const seen = new Set<string>();

    for (const player of players) {
      seen.add(player.key);
      const target = cellCenter(player.cell);
      const existing = this.views.get(player.key);

      if (!existing) {
        this.views.set(player.key, {
          key: player.key,
          playerId: player.playerId,
          color: player.color,
          cell: player.cell,
          x: target.x,
          y: target.y,
          targetX: target.x,
          targetY: target.y,
          readyAt: player.readyAt,
          online: player.online,
          present: player.present !== false,
          dim: player.dmCube ? (player.controlled ? 0 : DM_CUBE_DIM) : player.online && player.present !== false ? 0 : 1,
          dmCube: player.dmCube === true,
          controlled: player.controlled === true,
          appearAt: performance.now(),
        });
        continue;
      }

      // Вселение мастера: кубик загорается, и вокруг него бьёт электричество.
      if (player.dmCube && player.controlled === true && !existing.controlled) {
        this.spawnPossession(existing.x, existing.y, player.color);
      }
      if (player.dmCube && player.controlled !== true && existing.controlled) {
        this.spawnPossession(existing.x, existing.y, player.color);
      }

      existing.color = player.color;
      existing.cell = player.cell;
      existing.readyAt = player.readyAt;
      existing.online = player.online;
      existing.present = player.present !== false;
      existing.dmCube = player.dmCube === true;
      existing.controlled = player.controlled === true;
      existing.targetX = target.x;
      existing.targetY = target.y;

      // Пока идёт анимация смерти, позицию куба ведёт она сама.
      const death = this.deaths.get(player.key);
      if (death && performance.now() - death.startedAt < DEATH_TOTAL_MS) continue;

      // Телепорт (возрождение): не тащим куб через полкарты.
      if (Math.hypot(target.x - existing.x, target.y - existing.y) > 1.6) {
        existing.x = target.x;
        existing.y = target.y;
        existing.appearAt = performance.now();
      }
    }

    for (const key of Array.from(this.views.keys())) {
      if (!seen.has(key)) this.views.delete(key);
    }
  }

  setClockOffset(offset: number): void {
    this.clockOffset = offset;
  }

  /** Состояние телевизора: `null` — игрок его не видит (не в той комнате). */
  setTv(state: GameTvState | null): void {
    const previous = this.tv?.phase;
    this.tv = state;
    // Мастер вселился в телевизор — та же электрическая вспышка, что и у кубика.
    if (state && previous !== 'waking' && state.phase === 'waking') {
      this.spawnPossession(GAME_TV_CENTER.x, GAME_TV_CENTER.y, '#cfd9e8');
    }
  }

  /**
   * Кубик, в который вселился мастер: камера едет за ним, как у игрока.
   * `null` — свободный вид и перетаскивание мышью.
   */
  setPossessed(key: string | null): void {
    this.possessedKey = key;
  }

  /** Взгляд пришёл от сервера (сокет) — ведём глаза плавно, без рывков. */
  applyTvLook(x: number, y: number): void {
    if (!this.tv) return;
    this.tv = { ...this.tv, look: { x, y } };
  }

  /** Игрок сказал: текст над его кубиком на три секунды. */
  pushChat(entry: GameChatEntry): void {
    const text = entry.runs.map((run) => run.text).join('');
    if (!text) return;
    const existing = this.chats.find((chat) => chat.playerId === entry.playerId);
    if (existing) this.chats = this.chats.filter((chat) => chat.playerId !== entry.playerId);
    this.chats.push({
      id: entry.id,
      playerId: entry.playerId,
      color: entry.color,
      text,
      cell: entry.cell,
      startedAt: entry.startedAt,
      expiresAt: entry.expiresAt,
    });
    // Дольше трёх секунд (плюс запас на сдвиг часов) держать нечего.
    this.chats = this.chats.filter((chat) => this.serverNow() - chat.startedAt < GAME_CHAT_MS + 1_500);
  }

  // ------------------------------------------------------------------- туман

  private exploredStorageKey(): string {
    return this.selfPlayerId === null ? '' : `fraith:room:seen:p${this.selfPlayerId}`;
  }

  private loadExplored(): void {
    const key = this.exploredStorageKey();
    if (!key || typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return;
      for (const part of raw.split(',')) {
        if (/^-?\d+:-?\d+$/.test(part)) this.exploredCells.add(part);
      }
    } catch {
      /* приватный режим — живём без памяти */
    }
  }

  private persistExplored(): void {
    const key = this.exploredStorageKey();
    if (!key || typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(key, Array.from(this.exploredCells).join(','));
    } catch {
      /* переполнение или запрет — не беда */
    }
  }

  /**
   * Пересчёт поля зрения. У мастера тумана нет вовсе, у игрока — обход по
   * проходимым клеткам в радиусе шести: стены зрение не пропускают.
   */
  private updateFog(): void {
    const me = this.selfView();
    // Открытые ворота открывают и обзор: видно узкий проход, а за ним коридор.
    const gate = this.gateOpen;
    const key = this.isDm || !me ? 'dm' : `${me.playerId}:${me.cell.x}:${me.cell.y}:${gate ? 1 : 0}`;
    if (key === this.fogKey) return;
    this.fogKey = key;

    if (this.isDm || !me) {
      this.visibleCells = new Set();
      this.visionPolygon = [];
      return;
    }

    this.visibleCells = visionFrom(me.cell, GAME_VISION_RADIUS, gate);
    this.visionPolygon = visionPolygonFrom(me.cell, GAME_VISION_RADIUS, gate);
    this.visionCenter = { x: me.cell.x + 0.5, y: me.cell.y + 0.5 };
    let grown = false;
    for (const cell of this.visibleCells) {
      if (!this.exploredCells.has(cell)) {
        this.exploredCells.add(cell);
        grown = true;
      }
    }
    if (grown) this.persistExplored();
  }

  /**
   * Память о пройденном: мягкие пятна уже увиденных клеток. Считается один раз
   * на прирост памяти и живёт в собственной маленькой канве — каждый кадр её
   * только подставляют под камеру, а не пересобирают.
   */
  private drawMemory(fctx: CanvasRenderingContext2D, scale: number): void {
    if (this.exploredCells.size === 0) return;
    const key = `${this.exploredCells.size}`;
    const cellPx = 10;
    const w = Math.ceil(GAME_WORLD.maxX * cellPx);
    const h = Math.ceil((GAME_WORLD.maxY - GAME_WORLD.minY) * cellPx);
    if (!this.memoryCanvas) this.memoryCanvas = document.createElement('canvas');
    if (this.memoryCanvas.width !== w || this.memoryCanvas.height !== h) {
      this.memoryCanvas.width = w;
      this.memoryCanvas.height = h;
      this.memoryKey = '';
    }
    const mctx = this.memoryCanvas.getContext('2d');
    if (!mctx) return;

    if (this.memoryKey !== key) {
      this.memoryKey = key;
      mctx.setTransform(1, 0, 0, 1, 0, 0);
      mctx.clearRect(0, 0, w, h);
      mctx.fillStyle = '#000000';
      for (const cellKey of this.exploredCells) {
        const [cx, cy] = cellKey.split(':').map(Number);
        const px = (cx + 0.5) * cellPx;
        const py = (cy + 0.5 - GAME_WORLD.minY) * cellPx;
        const r = cellPx * 1.35;
        const blob = mctx.createRadialGradient(px, py, 0, px, py, r);
        blob.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
        blob.addColorStop(0.62, 'rgba(0, 0, 0, 0.34)');
        blob.addColorStop(1, 'rgba(0, 0, 0, 0)');
        mctx.fillStyle = blob;
        mctx.beginPath();
        mctx.arc(px, py, r, 0, Math.PI * 2);
        mctx.fill();
      }
    }

    fctx.save();
    fctx.globalCompositeOperation = 'destination-out';
    fctx.imageSmoothingEnabled = true;
    const sx = this.screenX(0) * scale;
    const sy = this.screenY(GAME_WORLD.minY) * scale;
    fctx.drawImage(this.memoryCanvas, sx, sy, w * scale, h * scale);
    fctx.restore();
  }

  /**
   * Туман — мягкая маска поверх мира. Дырка в ней — круг света игрока
   * многоугольником: стены и закрытый барьер отбрасывают из него тень, а к
   * краю радиуса свет гаснет. Маска считается в низком разрешении и
   * растягивается с размытием, поэтому границ клеток не видно.
   */
  private drawFog(): void {
    if (this.isDm || this.selfPlayerId === null) return;
    if (this.visibleCells.size === 0 && this.exploredCells.size === 0) return;

    const scale = 0.25;
    const fw = Math.max(8, Math.round(this.width * scale));
    const fh = Math.max(8, Math.round(this.height * scale));
    const size = this.cell * this.zoom;

    // Маска зависит только от камеры, поля зрения и размера экрана. В комнате
    // это меняется на шаге, то есть редко: пока подпись та же, готовый слой
    // просто подставляется — без полигона, градиента и размытия в кадре.
    // Камеру округляем до четверти пикселя: мягкую маску такой сдвиг не видно,
    // зато «доезд» камеры перестаёт пересобирать слой на каждом кадре.
    const px = (this.cell * this.zoom) / 4;
    const camX = Math.round(this.camera.x * px * 4) / 4;
    const camY = Math.round(this.camera.y * px * 4) / 4;
    const signature = `${fw}x${fh}|${camX}|${camY}|${this.zoom.toFixed(3)}|${this.fogKey}|${this.exploredCells.size}|${this.gateOpen ? 1 : 0}|${this.dpr}`;
    if (!this.fogLayerCanvas) this.fogLayerCanvas = document.createElement('canvas');
    const layer = this.fogLayerCanvas;
    const compose = signature !== this.fogSignature || layer.width === 0;
    if (!compose) {
      const ctxIdle = this.ctx;
      ctxIdle.save();
      ctxIdle.imageSmoothingEnabled = true;
      ctxIdle.imageSmoothingQuality = 'medium';
      ctxIdle.drawImage(layer, 0, 0, this.width, this.height);
      ctxIdle.restore();
      return;
    }
    this.fogSignature = signature;

    if (!this.fogCanvas) this.fogCanvas = document.createElement('canvas');
    if (this.fogCanvas.width !== fw || this.fogCanvas.height !== fh) {
      this.fogCanvas.width = fw;
      this.fogCanvas.height = fh;
    }
    const fctx = this.fogCanvas.getContext('2d');
    if (!fctx) return;

    fctx.setTransform(1, 0, 0, 1, 0, 0);
    fctx.globalCompositeOperation = 'source-over';
    fctx.clearRect(0, 0, fw, fh);
    fctx.fillStyle = '#000000';
    fctx.fillRect(0, 0, fw, fh);

    // Память о пройденном — бледные пятна под текущим светом.
    this.drawMemory(fctx, scale);

    // Круг света: полигон видимости, залитый радиальным градиентом.
    const points = this.visionPolygon;
    if (points.length > 2) {
      fctx.save();
      fctx.globalCompositeOperation = 'destination-out';
      fctx.beginPath();
      points.forEach((point, index) => {
        const sx = this.screenX(point.x) * scale;
        const sy = this.screenY(point.y) * scale;
        if (index === 0) fctx.moveTo(sx, sy);
        else fctx.lineTo(sx, sy);
      });
      fctx.closePath();
      const px = this.screenX(this.visionCenter.x) * scale;
      const py = this.screenY(this.visionCenter.y) * scale;
      const radius = GAME_VISION_RADIUS * size * scale;
      const light = fctx.createRadialGradient(px, py, 0, px, py, Math.max(1, radius));
      light.addColorStop(0, 'rgba(0, 0, 0, 1)');
      light.addColorStop(0.55, 'rgba(0, 0, 0, 1)');
      light.addColorStop(0.82, 'rgba(0, 0, 0, 0.72)');
      light.addColorStop(1, 'rgba(0, 0, 0, 0)');
      fctx.fillStyle = light;
      fctx.fill();
      fctx.restore();
    }

    // Размытие доводит маску до «сферы»: углов клеток не видно вовсе. Считаем
    // его на половинном слое (вчетверо меньше пикселей), а не на полном кадре:
    // радиус тоже вдвое меньше, поэтому мягкость та же.
    const lw = Math.max(8, Math.round(this.width * 0.5));
    const lh = Math.max(8, Math.round(this.height * 0.5));
    if (layer.width !== lw || layer.height !== lh) {
      layer.width = lw;
      layer.height = lh;
    }
    const lctx = layer.getContext('2d');
    if (lctx) {
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.globalCompositeOperation = 'source-over';
      lctx.clearRect(0, 0, lw, lh);
      lctx.imageSmoothingEnabled = true;
      lctx.imageSmoothingQuality = 'high';
      lctx.filter = `blur(${Math.max(2, size * 0.13 * 0.5)}px)`;
      lctx.drawImage(this.fogCanvas, 0, 0, lw, lh);
      lctx.filter = 'none';
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    ctx.drawImage(layer, 0, 0, this.width, this.height);
    ctx.restore();
  }

  /** 1 — клетку видно сейчас, 0.22 — видели раньше, 0 — не видели никогда. */
  private cellAlpha(x: number, y: number): number {
    if (this.isDm || this.selfPlayerId === null) return 1;
    const key = gameCellKey(x, y);
    if (this.visibleCells.has(key)) return 1;
    return this.exploredCells.has(key) ? 0.22 : 0;
  }

  // -------------------------------------------------------------- телевизор

  /** Экранная рамка корпуса телевизора. */
  private tvRect(): { x: number; y: number; w: number; h: number } {
    const cellPx = this.cell * this.zoom;
    return {
      x: this.screenX(GAME_TV_RECT.x),
      y: this.screenY(GAME_TV_RECT.y),
      w: GAME_TV_RECT.w * cellPx,
      h: GAME_TV_RECT.h * cellPx,
    };
  }

  /** Попал ли клик в корпус (только мастер — ему и брать контроль). */
  /** Клик по кубику мастера: попадание в его клетку (с небольшим запасом). */
  private dmCubeHitTest(px: number, py: number): boolean {
    const view = this.views.get(cubeKeyOf(GAME_DM_CUBE_ID));
    if (!view) return false;
    const radius = this.cell * this.zoom * 0.45;
    return Math.hypot(this.screenX(view.x) - px, this.screenY(view.y) - py) <= radius;
  }

  private tvHitTest(px: number, py: number): boolean {
    if (!this.tv) return false;
    const rect = this.tvRect();
    const pad = rect.h * 0.12;
    return px >= rect.x - pad && px <= rect.x + rect.w + pad && py >= rect.y - pad && py <= rect.y + rect.h + pad;
  }

  /** Сколько букв сообщения уже напечатано (по серверным часам). */
  private tvTyped(message: GameTvMessage): number {
    const elapsed = this.serverNow() - message.startedAt;
    if (elapsed <= 0) return 0;
    return Math.min(message.chars, Math.floor(elapsed / GAME_TV_TYPE_MS));
  }

  /**
   * Серверное время в миллисекундах. `readyAt` приходит с сервера в его
   * настенных часах (`Date.now()`), поэтому сравнивать его с `performance.now()`
   * нельзя — только с `Date.now() + clockOffset`. Раньше здесь путались два
   * разных часа, и после первого шага стрелки не возвращались никогда.
   */
  private serverNow(): number {
    return Date.now() + this.clockOffset;
  }

  /**
   * Смерть кубика о барьер. Кубик не переносится на спавн мгновенно: сначала
   * он доезжает до стекла, там рассыпается, а затем осколки собираются в
   * маленький вращающийся куб, который дугой улетает на точку возрождения.
   */
  triggerShatter(payload: GameShatterPayload): void {
    const key = cubeKeyOf(payload.playerId);
    const view = this.views.get(key);
    const now = performance.now();

    const previous = this.deaths.get(key);
    // Кубик умирает, шагнув в барьер из соседней клетки, — это и есть его
    // «откуда». Позицию вида берём, только если она рядом с плоскостью:
    // иначе (гонка сообщений shatter/players успела отбросить куб на спавн)
    // получался кубик, уезжающий в стену из собственной точки возрождения.
    const approach = { x: payload.at.x - 1, y: payload.at.y };
    let from: { x: number; y: number };
    if (previous && now - previous.startedAt < DEATH_TOTAL_MS) {
      from = { x: previous.at.x, y: previous.at.y };
    } else if (view && Math.hypot(view.x - payload.at.x, view.y - payload.at.y) <= 1.6) {
      from = { x: view.x, y: view.y };
    } else {
      from = approach;
    }

    this.deaths.set(key, {
      key,
      color: payload.color || '#ffffff',
      startedAt: now,
      from,
      at: { x: payload.at.x, y: payload.at.y },
      respawn: cellCenter(payload.respawn),
      tilt: (Math.random() < 0.5 ? -1 : 1) * (0.06 + Math.random() * 0.13),
      burst: false,
      landed: false,
    });
  }

  /** Осколки в точке касания барьера. */
  private spawnShards(at: { x: number; y: number }, color: string): void {
    for (let i = 0; i < 90; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 0.6 + Math.random() * 4.4;
      const life = 0.7 + Math.random() * 0.9;
      this.shards.push({
        x: at.x + (Math.random() - 0.5) * 0.06,
        y: at.y + (Math.random() - 0.5) * 1.1,
        vx: Math.cos(angle) * speed * 0.55,
        vy: Math.sin(angle) * speed,
        life,
        max: life,
        size: 0.02 + Math.random() * 0.055,
        color: i % 4 === 0 ? '#ffffff' : color,
        rot: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 9,
      });
    }
  }

  // ------------------------------------------------------------------- events

  private preventDefault = (event: Event) => event.preventDefault();

  private handleWheel = (event: WheelEvent) => {
    if (!this.isDm) return;
    event.preventDefault();
    const next = clamp(this.zoom * (event.deltaY > 0 ? 0.9 : 1.1), 0.55, 2.1);
    this.zoom = next;
  };

  private handlePointerDown = (event: PointerEvent) => {
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    // Стрелка важнее камеры: у мастера клик по ней двигает кубик, а не тащит вид.
    for (const hit of this.arrowHits) {
      if (Math.hypot(hit.x - x, hit.y - y) <= hit.radius) {
        if (this.isDm && !this.acceptDmStep(hit.playerId)) return;
        this.onMove(hit.dir, this.isDm ? hit.playerId : undefined);
        return;
      }
    }

    if (!this.isDm) return;

    // Корпус телевизора: мастер берёт его под контроль. Камеру не тащим.
    if (this.tvHitTest(x, y)) {
      this.onTvClick?.();
      return;
    }

    // Свой кубик: мастер вселяется в него (или выходит, если уже внутри).
    if (this.dmCubeHitTest(x, y)) {
      this.onDmCubeClick?.();
      return;
    }

    this.pointerDown = { x, y, cameraX: this.camera.x, cameraY: this.camera.y };
    this.dragging = false;
    this.canvas.setPointerCapture(event.pointerId);
    this.canvas.style.cursor = 'grabbing';
  };

  private handlePointerMove = (event: PointerEvent) => {
    if (this.isDm) {
      if (!this.pointerDown) {
        const rect = this.canvas.getBoundingClientRect();
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const over =
          this.arrowHits.some((hit) => Math.hypot(hit.x - x, hit.y - y) <= hit.radius) ||
          this.dmCubeHitTest(x, y);
        this.tvHover = this.tvHitTest(x, y);
        this.canvas.style.cursor = over || this.tvHover ? 'pointer' : 'grab';
        this.aimTv(x, y);
        return;
      }
      const rect = this.canvas.getBoundingClientRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      this.aimTv(x, y);
      const dx = x - this.pointerDown.x;
      const dy = y - this.pointerDown.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) this.dragging = true;
      const scale = this.cell * this.zoom;
      this.camera.x = this.pointerDown.cameraX - dx / scale;
      this.camera.y = this.pointerDown.cameraY - dy / scale;
      return;
    }

    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const over = this.arrowHits.some((hit) => Math.hypot(hit.x - x, hit.y - y) <= hit.radius);
    this.canvas.style.cursor = over ? 'pointer' : 'default';
  };

  /**
   * Глаза телевизора идут за курсором мастера. Вектор нормируем и шлём не
   * чаще раза в 45 мс — иначе сокет тонет в «мышиных» пакетах.
   */
  private aimTv(x: number, y: number): void {
    const tv = this.tv;
    // Спящий телевизор не следит: глаза закрыты шумом, пакеты ни к чему.
    if (!tv || tv.phase === 'off' || !this.onTvLook) return;
    const scale = this.cell * this.zoom;
    const worldX = (x - this.width / 2) / scale + this.camera.x;
    const worldY = (y - this.height / 2) / scale + this.camera.y;

    const dx = (worldX - GAME_TV_CENTER.x) / 2.1;
    const dy = (worldY - GAME_TV_CENTER.y) / 2.1;
    const length = Math.hypot(dx, dy);
    const k = length > 1 ? 1 / length : 1;
    const look = { x: dx * k, y: dy * k };

    // Локально — сразу, чтобы глаза не отставали от руки мастера.
    this.tvLook = look;

    const nowMs = performance.now();
    if (nowMs - this.tvLookSentAt < 45) return;
    this.tvLookSentAt = nowMs;
    this.onTvLook(look.x, look.y);
  }

  private handlePointerUp = (event: PointerEvent) => {
    if (this.isDm) {
      this.tvHover = this.tv ? this.tvHover : false;
      this.pointerDown = null;
      this.canvas.style.cursor = 'grab';
      try {
        this.canvas.releasePointerCapture(event.pointerId);
      } catch {
        /* уже отпущен */
      }
    }
  };

  // ------------------------------------------------------------------- layout

  private get cell(): number {
    return this.baseCell;
  }

  private resize(): void {
    const rect = this.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.round(rect.width));
    const height = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);

    this.width = width;
    this.height = height;
    this.dpr = dpr;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    // Мастеру показываем обе комнаты целиком: карта выросла вдвое, и ему нужен
    // обзор, а не крупный план. Игрок по-прежнему видит вокруг своего куба.
    const fitted = this.isDm
      ? Math.min(width / (GAME_WORLD.maxX - GAME_WORLD.minX + 0.8), height / 6.9)
      : Math.min(width / 7.2, height / 6.4);
    this.baseCell = clamp(fitted, this.isDm ? 34 : 52, 132);

    const me = this.selfView();
    if (!this.isDm && me) {
      this.camera.x = me.x;
      this.camera.y = me.y;
    }
  }

  // ---------------------------------------------------------------- transforms

  private screenX(worldX: number): number {
    return (worldX - this.camera.x) * this.cell * this.zoom + this.width / 2;
  }

  private screenY(worldY: number): number {
    return (worldY - this.camera.y) * this.cell * this.zoom + this.height / 2;
  }

  /** Чёткая линия по пиксельной сетке — сетка не «мылится» при движении камеры. */
  private crisp(value: number): number {
    return Math.round(value * this.dpr) / this.dpr;
  }

  private selfView(): PlayerView | null {
    if (this.selfPlayerId === null) return null;
    return this.views.get(`p${this.selfPlayerId}`) ?? null;
  }

  /**
   * Клавиатурный шаг: работает только там, где стрелка реально нарисована.
   * У мастера клавиша двигает кубик, чья стрелка ближе всего к центру экрана.
   */
  press(dir: GameDir): void {
    const hits = this.arrowHits.filter((entry) => entry.dir === dir);
    if (hits.length === 0) return;
    if (!this.isDm) {
      this.onMove(dir);
      return;
    }
    const cx = this.width / 2;
    const cy = this.height / 2;
    let best = hits[0];
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const hit of hits) {
      const distance = Math.hypot(hit.x - cx, hit.y - cy);
      if (distance < bestDistance) {
        best = hit;
        bestDistance = distance;
      }
    }
    if (!this.acceptDmStep(best.playerId)) return;
    this.onMove(best.dir, best.playerId);
  }

  /**
   * Ход мастера принимается, если куб уже доехал до клетки и с прошлого шага
   * этого куба прошло не меньше четверти секунды. Так спам кликом не уводит
   * кубик на несколько клеток за секунду и не рвёт анимацию.
   */
  private acceptDmStep(playerId: GameCubeId): boolean {
    const now = performance.now();
    const last = this.dmStepAt.get(playerId);
    // `undefined` — по этому кубу ещё не ходили (0 как «никогда» ломается,
    // пока performance.now меньше самого лока).
    if (last !== undefined && now - last < DM_STEP_LOCK_MS) return false;

    const key = cubeKeyOf(playerId);
    const view = this.views.get(key);
    if (view && Math.hypot(view.x - view.targetX, view.y - view.targetY) > 0.08) return false;
    if (this.deaths.has(key)) return false;

    this.dmStepAt.set(playerId, now);
    return true;
  }

  // -------------------------------------------------------------------- frame

  private tick = (now: number) => {
    if (!this.running) return;
    const dt = Math.min(0.05, Math.max(0, (now - this.lastFrameAt) / 1000));
    this.lastFrameAt = now;

    this.update(dt, now);
    this.render(now / 1000, now);

    this.frame = requestAnimationFrame(this.tick);
  };

  private update(dt: number, now: number): void {
    const ease = 1 - Math.pow(0.0015, dt);

    // Ворота живут по плитам: кто стоит на плите — видно по клеткам из снапшота.
    this.gateOpen = isGateOpen(this.players);
    const gateTarget = this.gateOpen ? 0 : 1;
    this.gateFade += (gateTarget - this.gateFade) * (1 - Math.pow(0.0005, dt));

    for (const id of GAME_PLATE_IDS) {
      const pressed = this.players.some((p) => plateAt(p.cell.x, p.cell.y) === id);
      const level = this.plateLevel[id] ?? 0;
      this.plateLevel[id] = level + ((pressed ? 1 : 0) - level) * (1 - Math.pow(0.0002, dt));
    }

    for (const view of this.views.values()) {
      // Гаснет и зажигается плавно: пропажа игрока не должна «щёлкать».
      const away = view.dmCube
        ? view.controlled
          ? 0
          : DM_CUBE_DIM
        : view.online && view.present
          ? 0
          : 1;
      view.dim += (away - view.dim) * (1 - Math.pow(0.0009, dt));

      const death = this.deaths.get(view.key);
      if (death && now - death.startedAt < DEATH_TOTAL_MS) {
        this.applyDeathPosition(view, death, now);
        continue;
      }
      view.x += (view.targetX - view.x) * ease;
      view.y += (view.targetY - view.y) * ease;
    }

    this.advanceDeaths(now);
    this.updateFog();
    this.updateTv(dt, now);

    const me = this.selfView();
    // Мастер вселился в кубик — камера идёт за ним, как за игроком.
    const possessed = this.isDm && this.possessedKey ? this.views.get(this.possessedKey) : null;
    if (possessed) {
      this.camera.x += (possessed.x - this.camera.x) * (1 - Math.pow(0.0008, dt));
      this.camera.y += (possessed.y - this.camera.y) * (1 - Math.pow(0.0008, dt));
      this.cameraInitialised = true;
    } else if (!this.isDm && me) {
      this.camera.x += (me.x - this.camera.x) * (1 - Math.pow(0.0008, dt));
      this.camera.y += (me.y - this.camera.y) * (1 - Math.pow(0.0008, dt));
      this.cameraInitialised = true;
    } else {
      if (!this.cameraInitialised) {
        this.camera.x = GAME_WORLD.maxX / 2;
        // Телевизор висит над комнатой B — сдвигаем вид вверх, чтобы он влез.
        this.camera.y = (GAME_WORLD.minY + GAME_WORLD.maxY) / 2;
        this.cameraInitialised = true;
      }
      // Мастер ходит по локации, но не улетает в бесконечную пустоту.
      this.camera.x = clamp(this.camera.x, GAME_WORLD.minX - 1.2, GAME_WORLD.maxX + 1.2);
      this.camera.y = clamp(this.camera.y, GAME_WORLD.minY - 1.2, GAME_WORLD.maxY + 1.2);
    }

    this.flash = Math.max(0, this.flash - dt * 1.6);

    for (const shard of this.shards) {
      shard.life -= dt;
      shard.x += shard.vx * dt;
      shard.y += shard.vy * dt;
      shard.vx *= 1 - 2.2 * dt;
      shard.vy *= 1 - 2.2 * dt;
      shard.rot += shard.vr * dt;
    }
    this.shards = this.shards.filter((shard) => shard.life > 0);
  }

  /**
   * Телевизор: пробуждение/засыпание, взгляд, рот и озвучка.
   *
   * Фаза приходит с сервера вместе с моментом её начала, поэтому анимация у
   * всех зрителей идёт синхронно, а не «когда пришёл пакет».
   */
  private updateTv(dt: number, now: number): void {
    const tv = this.tv;
    if (!tv) {
      this.tvAwake += (0 - this.tvAwake) * (1 - Math.pow(0.0005, dt));
      this.tvMouthOpen = false;
      this.tvGlitch = clamp(1 - (now - this.tvEmotionAt) / GAME_TV_GLITCH_MS, 0, 1);
      this.tvManiac += (0 - this.tvManiac) * (1 - Math.pow(0.002, dt));
      this.tvFury += (0 - this.tvFury) * (1 - Math.pow(0.002, dt));
      return;
    }

    const serverNow = this.serverNow();
    const since = Math.max(0, serverNow - tv.phaseAt);
    const wakeProgress = tv.transitionMs > 0 ? clamp(since / tv.transitionMs, 0, 1) : 1;

    let awakeTarget = 0;
    if (tv.phase === 'on') awakeTarget = 1;
    else if (tv.phase === 'waking') awakeTarget = wakeProgress;
    else if (tv.phase === 'sleeping') awakeTarget = 1 - wakeProgress;
    this.tvAwake += (awakeTarget - this.tvAwake) * (1 - Math.pow(0.00002, dt));

    // Глаза плавно догоняют курсор мастера: мгновенный скачок выглядит как баг.
    this.tvLook.x += (tv.look.x - this.tvLook.x) * (1 - Math.pow(0.000001, dt));
    this.tvLook.y += (tv.look.y - this.tvLook.y) * (1 - Math.pow(0.000001, dt));

    const message = tv.message;
    const typing = message ? this.tvTyped(message) : 0;
    const speaking = Boolean(message) && typing < (message?.chars ?? 0);

    // Рот открывается и закрывается на каждую букву: чётная буква — рот открыт,
    // нечётная — закрыт. В покое рот закрыт, случайного «дыхания» нет.
    this.tvMouthOpen = speaking && Math.floor(typing) % 2 === 0;

    // Смена морды — полсекунды помех: рябь прячет и подгрузку картинки, и скачок.
    if (tv.emotion !== this.tvEmotion) {
      this.tvEmotion = tv.emotion;
      this.tvEmotionAt = now;
    }
    this.tvGlitch = clamp(1 - (now - this.tvEmotionAt) / GAME_TV_GLITCH_MS, 0, 1);
    this.tvPhase = tv.phase;
    this.tvProgress = tv.phase === 'waking' || tv.phase === 'sleeping' ? wakeProgress : 0;

    const furyTarget = tv.emotion === 'angry' && this.tvAwake > 0.4 ? 1 : 0;
    this.tvFury += (furyTarget - this.tvFury) * (1 - Math.pow(0.002, dt));

    // У maniac текст не просто висит: он идёт мелкой волной и подрагивает.
    const maniacTarget = tv.emotion === 'maniac' && this.tvAwake > 0.4 ? 1 : 0;
    this.tvManiac += (maniacTarget - this.tvManiac) * (1 - Math.pow(0.002, dt));

    // Озвучка: каждая новая буква — писк голоса телевизора (слышат все зрители).
    if (message) {
      if (this.tvBeeped.id !== message.id) {
        this.tvBeeped = { id: message.id, count: 0 };
      }
      const target = Math.min(typing, message.chars);
      if (target > this.tvBeeped.count) {
        const from = this.tvBeeped.count;
        for (let index = from; index < target; index += 1) {
          this.onTvBeep?.(index, message.emotion);
        }
        this.tvBeeped.count = target;
      }
    } else if (this.tvBeeped.id !== -1) {
      this.tvBeeped = { id: -1, count: 0 };
    }

    this.chats = this.chats.filter((chat) => serverNow < chat.expiresAt + 300);
  }

  /** Первый такт: куб с ускорением въезжает в плоскость барьера. */
  private applyDeathPosition(view: PlayerView, death: DeathAnim, now: number): void {
    const t = now - death.startedAt;
    if (t < DEATH_ENTER_MS) {
      const k = Math.pow(clamp(t / DEATH_ENTER_MS, 0, 1), 2.1);
      view.x = death.from.x + (death.at.x - death.from.x) * k;
      view.y = death.from.y + (death.at.y - death.from.y) * k;
      return;
    }
    view.x = death.at.x;
    view.y = death.at.y;
  }

  /** Переключение тактов: осколки, затем «приземление» куба на спавн. */
  private advanceDeaths(now: number): void {
    for (const death of this.deaths.values()) {
      const t = now - death.startedAt;

      if (!death.burst && t >= DEATH_ENTER_MS) {
        death.burst = true;
        this.spawnShards(death.at, death.color);
        this.flash = 1;
        // Стекло получает разряд: дрожь по плоскости и красный налёт.
        this.barrierTouchedAt = now;
        this.barrierTouchY = death.at.y;
      }

      if (!death.landed && t >= DEATH_TOTAL_MS) {
        death.landed = true;
        const view = this.views.get(death.key);
        if (view) {
          // Приземляемся туда, где куб на самом деле (мастер мог увести его).
          const landing = cellCenter(view.cell);
          view.x = landing.x;
          view.y = landing.y;
          view.targetX = landing.x;
          view.targetY = landing.y;
          // Куб уже в полный рост: комета долетела — значит он на месте.
          view.appearAt = now - 300;
        }
      }

      if (t >= DEATH_TEXT_MS + 160) this.deaths.delete(death.key);
    }
  }

  private render(time: number, nowMs: number): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, this.width, this.height);

    this.drawRoomFloor();
    this.drawGrid();
    this.drawSpawnPads();
    this.drawPlates(time);
    this.drawComets(nowMs);
    this.drawShards();
    this.drawPlayers(time, nowMs);
    // Электричество вселения — сразу поверх кубика, под стрелки и туман:
    // это вспышка вокруг того, в кого только что вошёл мастер.
    this.drawPossessions(nowMs);
    this.drawArrows(time);
    // Туман — мягкой маской поверх мира: он гасит всё, что игрок не видит,
    // но не трогает ни телевизор, ни надписи, ни реплики.
    this.drawFog();
    // Барьер виден всегда — он светится сквозь темноту и сквозь стены, пока
    // ворота закрыты: это ориентир, а не декорация.
    this.drawBarrier(time, nowMs);
    this.drawTv(time, nowMs);
    this.drawFlash();
    this.drawDeathLabels(nowMs);
    this.drawChats();
    this.drawTvMessage(nowMs);
  }

  // ------------------------------------------------------------------- pieces

  private drawRoomFloor(): void {
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;

    ctx.save();
    for (let y = 0; y < GAME_WORLD.maxY; y += 1) {
      for (let x = GAME_WORLD.minX; x < GAME_WORLD.maxX; x += 1) {
        if (!isWalkable(x, y)) continue;
        const alpha = this.cellAlpha(x, y);
        if (alpha <= 0) continue;
        const sx = this.screenX(x);
        const sy = this.screenY(y);
        if (sx > this.width || sy > this.height || sx + cell < 0 || sy + cell < 0) continue;

        ctx.globalAlpha = alpha;

        if (isCorridorCell(x, y)) {
          // Коридор — тот же пол, но плоский.
          ctx.fillStyle = 'rgba(9, 9, 12, 0.95)';
          ctx.fillRect(sx, sy, cell + 0.5, cell + 0.5);
          continue;
        }

        // Едва заметная «глубина» пола: центр чуть светлее краёв. Плитка
        // рисуется один раз на размер клетки, иначе на кадр приходилось бы по
        // объекту градиента на каждую видимую клетку.
        ctx.drawImage(this.floorTile(cell), sx, sy, cell + 0.5, cell + 0.5);
      }
    }
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  /** Плитка пола: тот же градиент, что раньше считался на каждую клетку. */
  private floorTile(cellPx: number): HTMLCanvasElement {
    const px = Math.max(2, Math.round((cellPx + 0.5) * this.dpr));
    if (this.floorTileCanvas && this.floorTilePx === px) return this.floorTileCanvas;
    const canvas = this.floorTileCanvas ?? document.createElement('canvas');
    canvas.width = px;
    canvas.height = px;
    const tctx = canvas.getContext('2d');
    if (tctx) {
      tctx.setTransform(1, 0, 0, 1, 0, 0);
      tctx.clearRect(0, 0, px, px);
      const half = px / 2;
      const grad = tctx.createRadialGradient(half, half, px * 0.1, half, half, px * 0.95);
      grad.addColorStop(0, 'rgba(20, 21, 26, 0.55)');
      grad.addColorStop(1, 'rgba(6, 6, 8, 0.9)');
      tctx.fillStyle = grad;
      tctx.fillRect(0, 0, px, px);
    }
    this.floorTileCanvas = canvas;
    this.floorTilePx = px;
    return canvas;
  }

  private drawGrid(): void {
    const ctx = this.ctx;

    ctx.save();
    ctx.lineCap = 'butt';

    // Рёбра собираем в корзины по прозрачности: раньше каждая линия была
    // отдельной обводкой, а «жирные» ещё и с тенью — до восьмидесяти дорогих
    // вызовов на кадр. Теперь это несколько путей и одна псевдотень-обводка.
    const thinBuckets = new Map<number, number[]>();
    const thickBuckets = new Map<number, number[]>();
    const bucket = (
      into: Map<number, number[]>,
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      alpha: number
    ) => {
      if (alpha <= 0) return;
      const key = Math.round(clamp(alpha, 0, 1) * 25) / 25;
      const list = into.get(key);
      if (list) list.push(x1, y1, x2, y2);
      else into.set(key, [x1, y1, x2, y2]);
    };
    const drawEdge = (x1: number, y1: number, x2: number, y2: number, thick: boolean, alpha = 1) => {
      if (alpha <= 0) return;
      bucket(thick ? thickBuckets : thinBuckets, x1, y1, x2, y2, alpha);
    };

    // Ребро между двумя клетками видно так же хорошо, как лучшая из них:
    // берём максимум, чтобы память тумана не «съедала» границу комнаты.
    const alphaAt = (cx: number, cy: number): number => (isWalkable(cx, cy) ? this.cellAlpha(cx, cy) : 0);

    // Верхняя граница мира отрицательная (над комнатой B висит телевизор),
    // поэтому стартуем с целой клетки: иначе сетка съезжает на полклетки.
    for (let y = Math.floor(GAME_WORLD.minY); y < GAME_WORLD.maxY; y += 1) {
      for (let x = GAME_WORLD.minX; x < GAME_WORLD.maxX; x += 1) {
        if (!isWalkable(x, y)) continue;
        const own = alphaAt(x, y);
        if (own <= 0) continue;

        // Внутренние (тонкие) рёбра рисуем один раз — с востока и с юга.
        if (isWalkable(x + 1, y)) drawEdge(x + 1, y, x + 1, y + 1, false, Math.max(own, alphaAt(x + 1, y)));
        if (isWalkable(x, y + 1)) drawEdge(x, y + 1, x + 1, y + 1, false, Math.max(own, alphaAt(x, y + 1)));

        // Внешние (жирные) рёбра — там, где пространство заканчивается.
        if (!isWalkable(x - 1, y)) drawEdge(x, y, x, y + 1, true, own);
        if (!isWalkable(x, y - 1)) drawEdge(x, y, x + 1, y, true, own);
        if (!isWalkable(x, y + 1)) drawEdge(x, y + 1, x + 1, y + 1, true, own);
        if (!isWalkable(x + 1, y)) drawEdge(x + 1, y, x + 1, y + 1, true, own);
      }
    }

    const strokeBuckets = (
      book: Map<number, number[]>,
      style: string,
      width: number,
      glow: boolean
    ) => {
      for (const [alpha, list] of book) {
        const path = () => {
          ctx.beginPath();
          for (let i = 0; i < list.length; i += 4) {
            ctx.moveTo(this.crisp(this.screenX(list[i])), this.crisp(this.screenY(list[i + 1])));
            ctx.lineTo(this.crisp(this.screenX(list[i + 2])), this.crisp(this.screenY(list[i + 3])));
          }
        };
        // Псевдосвечение вместо shadowBlur: широкая полупрозрачная обводка того
        // же пути. Читается так же, а тень (дорогая в Canvas2D) не считается.
        if (glow) {
          path();
          ctx.globalAlpha = alpha * 0.2;
          ctx.strokeStyle = 'rgba(190, 215, 255, 0.55)';
          ctx.lineWidth = width * 3.6;
          ctx.stroke();
        }
        path();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = style;
        ctx.lineWidth = width;
        ctx.stroke();
      }
    };
    strokeBuckets(thinBuckets, 'rgba(235, 242, 255, 0.16)', 1, false);
    strokeBuckets(thickBuckets, 'rgba(245, 248, 255, 0.62)', 2.4, true);

    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
    ctx.restore();
  }

  private drawSpawnPads(): void {
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;

    // Пятаки возрождения: три игрока и кубик мастера во второй комнате.
    const pads: Array<{ cell: GameCell; key: string; fallback: string }> = [
      ...GAME_PLAYER_IDS.map((pid) => ({
        cell: GAME_SPAWNS[pid],
        key: `p${pid}`,
        fallback: '#7a8296',
      })),
      { cell: GAME_DM_CUBE_SPAWN, key: cubeKeyOf(GAME_DM_CUBE_ID), fallback: GAME_DM_CUBE_COLOR },
    ];

    for (const { cell: spawn, key, fallback } of pads) {
      const view = this.views.get(key);
      const color = view?.color ?? fallback;
      const alpha = this.cellAlpha(spawn.x, spawn.y);
      if (alpha <= 0) continue;
      const sx = this.screenX(spawn.x);
      const sy = this.screenY(spawn.y);

      // Тёмная, почти чёрная клетка с оттенком владельца.
      const grad = ctx.createRadialGradient(
        sx + cell / 2,
        sy + cell / 2,
        0,
        sx + cell / 2,
        sy + cell / 2,
        cell * 0.72
      );
      grad.addColorStop(0, this.withAlpha(color, 0.16));
      grad.addColorStop(0.62, this.withAlpha(color, 0.06));
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = grad;
      ctx.fillRect(sx, sy, cell, cell);

      // Кольцо-«пятак» возрождения.
      ctx.beginPath();
      ctx.arc(sx + cell / 2, sy + cell / 2, cell * 0.31, 0, Math.PI * 2);
      ctx.strokeStyle = this.withAlpha(color, 0.34);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }
  }

  // ------------------------------------------------------------------- plates

  /**
   * Нажимные плиты. Полупрозрачный белый квадрат с тонкой рамкой и мягким
   * ореолом: свободная плита тихо дышит, продавленная — заливается ровным
   * светом, чуть проседает и подсвечивает углы.
   */
  private drawPlates(time: number): void {
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;

    for (const id of GAME_PLATE_IDS) {
      const plate = GAME_PLATES[id];
      const sx = this.screenX(plate.x);
      const sy = this.screenY(plate.y);
      if (sx > this.width || sy > this.height || sx + cell < 0 || sy + cell < 0) continue;

      const plateAlpha = this.cellAlpha(plate.x, plate.y);
      if (plateAlpha <= 0) continue;
      const level = clamp(this.plateLevel[id] ?? 0, 0, 1);
      // Свободная плита тихо дышит, нажатая — горит ровно.
      const breathe = 0.5 + 0.5 * Math.sin(time * 1.1 + (id === 'b1' ? 2.1 : 0));
      const lit = (0.34 + 0.2 * breathe) * (1 - level) + level;

      const inset = cell * (0.13 + 0.03 * level);
      const x0 = sx + inset;
      const y0 = sy + inset;
      const w = cell - inset * 2;
      const h = w;

      ctx.save();
      ctx.globalAlpha = plateAlpha;

      // 1. Мягкий ореол вокруг плиты: у свободной еле тлеет, у нажатой светит.
      const halo = ctx.createRadialGradient(
        sx + cell / 2,
        sy + cell / 2,
        cell * 0.2,
        sx + cell / 2,
        sy + cell / 2,
        cell * 0.72
      );
      halo.addColorStop(0, `rgba(226, 240, 255, ${0.07 + 0.2 * lit})`);
      halo.addColorStop(0.6, `rgba(206, 228, 255, ${0.03 + 0.07 * lit})`);
      halo.addColorStop(1, 'rgba(206, 228, 255, 0)');
      ctx.fillStyle = halo;
      ctx.fillRect(sx, sy, cell, cell);

      // 2. Стеклянная подушка плиты: сверху светлее, книзу уходит в тень.
      const body = ctx.createLinearGradient(0, y0, 0, y0 + h);
      body.addColorStop(0, `rgba(255, 255, 255, ${0.15 + 0.26 * lit})`);
      body.addColorStop(0.5, `rgba(244, 250, 255, ${0.09 + 0.17 * lit})`);
      body.addColorStop(1, `rgba(226, 240, 255, ${0.05 + 0.1 * lit})`);
      ctx.fillStyle = body;
      ctx.fillRect(x0, y0, w, h);

      // 3. Нажатие: светлый центр и тёмные края — плита читается как утопленная.
      if (level > 0.02) {
        const pressed = ctx.createRadialGradient(
          x0 + w / 2,
          y0 + h / 2,
          0,
          x0 + w / 2,
          y0 + h / 2,
          w * 0.75
        );
        pressed.addColorStop(0, `rgba(255, 255, 255, ${0.16 * level})`);
        pressed.addColorStop(0.62, `rgba(255, 255, 255, ${0.02 * level})`);
        pressed.addColorStop(1, `rgba(0, 0, 0, ${0.22 * level})`);
        ctx.fillStyle = pressed;
        ctx.fillRect(x0, y0, w, h);
      }

      // 4. Верхняя грань — толщина стекла.
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.35 + 0.45 * lit})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0 + 1, y0 + 0.5);
      ctx.lineTo(x0 + w - 1, y0 + 0.5);
      ctx.stroke();

      // 5. Рамка с холодным свечением.
      ctx.strokeStyle = `rgba(240, 248, 255, ${0.42 + 0.45 * lit})`;
      ctx.shadowColor = `rgba(214, 236, 255, ${0.2 + 0.5 * level})`;
      ctx.shadowBlur = 6 + 12 * level;
      ctx.strokeRect(x0 + 0.5, y0 + 0.5, w - 1, h - 1);
      ctx.shadowBlur = 0;

      // 6. Уголки-риски: четыре штриха, по ним видно «активную» плиту.
      const tick = Math.max(4, cell * 0.075);
      ctx.strokeStyle = `rgba(248, 252, 255, ${0.45 + 0.45 * lit})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const [cx0, cy0, dx, dy] of [
        [x0, y0, 1, 1],
        [x0 + w, y0, -1, 1],
        [x0, y0 + h, 1, -1],
        [x0 + w, y0 + h, -1, -1],
      ] as const) {
        ctx.moveTo(cx0 + dx * tick, cy0);
        ctx.lineTo(cx0, cy0);
        ctx.lineTo(cx0, cy0 + dy * tick);
      }
      ctx.stroke();

      ctx.restore();
    }
  }

  // ---------------------------------------------------------------- телевизор

  /** Моргание: раз в несколько секунд, не по таймеру, а по фазе часа. */
  private tvBlink(nowMs: number): number {
    const cycle = 4300 + 1200 * Math.sin(nowMs * 0.00011);
    const phase = (nowMs % cycle) / cycle;
    if (phase < 0.955) return 0;
    const k = (phase - 0.955) / 0.045;
    return Math.sin(k * Math.PI);
  }

  private drawTv(time: number, nowMs: number): void {
    if (!this.tv) return;
    const rect = this.tvRect();
    if (rect.x + rect.w < -60 || rect.y + rect.h < -60 || rect.x > this.width + 60 || rect.y > this.height + 60) {
      return;
    }

    drawTelevision({
      ctx: this.ctx,
      x: rect.x,
      y: rect.y,
      w: rect.w,
      h: rect.h,
      awake: clamp(this.tvAwake, 0, 1),
      phase: this.tvPhase,
      progress: clamp(this.tvProgress, 0, 1),
      emotion: this.tv.emotion,
      mouthOpen: this.tvMouthOpen,
      blink: this.tvBlink(nowMs),
      look: this.tvLook,
      glitch: this.tvGlitch,
      time,
    });

    // Мастеру подсказка: корпус, который можно взять под контроль, подсвечен.
    if (this.isDm && this.tvHover) {
      const ctx = this.ctx;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 5]);
      ctx.strokeRect(rect.x - 6.5, rect.y - 6.5, rect.w + 12, rect.h + 12);
      ctx.restore();
    }
  }

  /** Реплики игроков: поверх клеток и всего остального, над своим кубиком. */
  private drawChats(): void {
    if (this.chats.length === 0) return;
    const ctx = this.ctx;
    const cellPx = this.cell * this.zoom;
    const serverNow = this.serverNow();

    for (const chat of this.chats) {
      const left = chat.expiresAt - serverNow;
      if (left <= 0) continue;

      const mine = chat.playerId === this.selfPlayerId;
      if (!this.isDm && !mine && this.cellAlpha(chat.cell.x, chat.cell.y) < 0.5) continue;

      const age = serverNow - chat.startedAt;
      const alpha = Math.min(clamp(age / 150, 0, 1), clamp(left / 340, 0, 1));
      const rise = clamp(age / GAME_CHAT_MS, 0, 1) * cellPx * 0.1;
      const size = clamp(cellPx * 0.2, 12, 18);
      const cx = this.screenX(chat.cell.x + 0.5);
      const cy = this.screenY(chat.cell.y) - cellPx * 0.3 - rise;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.font = `500 ${size}px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';

      // Реплика лежит в рамке: короткая строка не «расползается» по карте, а
      // длинная не выглядит обрывком текста.
      const lines = this.wrapPlain(chat.text, Math.min(this.width * 0.42, cellPx * 4.2));
      const lineHeight = size * 1.25;
      let widest = 0;
      for (const line of lines) widest = Math.max(widest, ctx.measureText(line).width);
      const padX = size * 0.62;
      const padY = size * 0.44;
      const boxW = widest + padX * 2;
      const boxH = lines.length * lineHeight + padY * 2;
      const boxTop = cy - lines.length * lineHeight - padY;

      const radius = size * 0.34;
      ctx.beginPath();
      ctx.moveTo(cx - boxW / 2 + radius, boxTop);
      ctx.arcTo(cx + boxW / 2, boxTop, cx + boxW / 2, boxTop + boxH, radius);
      ctx.arcTo(cx + boxW / 2, boxTop + boxH, cx - boxW / 2, boxTop + boxH, radius);
      ctx.arcTo(cx - boxW / 2, boxTop + boxH, cx - boxW / 2, boxTop, radius);
      ctx.arcTo(cx - boxW / 2, boxTop, cx + boxW / 2, boxTop, radius);
      ctx.closePath();
      ctx.fillStyle = 'rgba(6, 7, 11, 0.82)';
      ctx.fill();
      ctx.strokeStyle = this.withAlpha(chat.color, 0.55);
      ctx.lineWidth = 1;
      ctx.stroke();

      // Полоска цвета игрока сверху рамки — видно, чья реплика.
      ctx.fillStyle = this.withAlpha(chat.color, 0.85);
      ctx.fillRect(cx - boxW / 2 + size * 0.34, boxTop, boxW - size * 0.68, Math.max(1, size * 0.08));

      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowBlur = 6;
      lines.forEach((line, index) => {
        const y = cy - (lines.length - 1 - index) * lineHeight;
        ctx.fillStyle = chat.color;
        ctx.fillText(line, cx, y);
      });
      ctx.restore();
    }
  }

  /** Перенос обычной строки по словам под ширину. */
  private wrapPlain(text: string, maxWidth: number): string[] {
    const ctx = this.ctx;
    const words = text.split(/\s+/).filter(Boolean);
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width > maxWidth && line) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
    return lines.slice(0, 4);
  }

  /**
   * Раскладка сообщения телевизора: куски своего цвета, уже напечатанные буквы,
   * перенос по словам. Возвращает строки с сегментами — их и рисуем справа.
   */
  private layoutRuns(
    runs: GameTextRun[],
    typed: number,
    maxWidth: number,
    tracking = 0
  ): Array<{ segments: Array<{ text: string; color: string }>; width: number }> {
    const ctx = this.ctx;
    const lines: Array<{ segments: Array<{ text: string; color: string }>; width: number }> = [];
    let current: { segments: Array<{ text: string; color: string }>; width: number } = {
      segments: [],
      width: 0,
    };
    let remaining = typed;

    const append = (text: string, color: string, width: number) => {
      const last = current.segments[current.segments.length - 1];
      if (last && last.color === color) last.text += text;
      else current.segments.push({ text, color });
      current.width += width;
    };
    const measure = (text: string) => ctx.measureText(text).width + tracking * text.length;

    for (const run of runs) {
      if (remaining <= 0) break;
      const tokens = run.text.match(/\s+|\S+/g) ?? [];
      for (const token of tokens) {
        if (remaining <= 0) break;
        const take = Math.min(token.length, remaining);
        remaining -= take;
        const text = token.slice(0, take);
        const space = text.trim() === '';

        // Пробел в начале строки не рисуем — иначе текст уезжает от края.
        if (space && current.segments.length === 0) continue;

        const width = measure(text);
        if (!space && current.segments.length > 0 && current.width + width > maxWidth) {
          lines.push(current);
          current = { segments: [], width: 0 };
        }

        // Слово целиком не влезает в пустую строку — режем по буквам, чтобы
        // строка никогда не вылезала за ширину блока.
        if (!space && width > maxWidth + 0.01) {
          for (const char of text) {
            const charWidth = measure(char);
            if (current.segments.length > 0 && current.width + charWidth > maxWidth) {
              lines.push(current);
              current = { segments: [], width: 0 };
            }
            append(char, run.color, charWidth);
          }
          continue;
        }

        append(text, run.color, width);
      }
    }

    if (current.segments.length > 0) lines.push(current);
    return lines;
  }

  /**
   * Текст телевизора справа от экрана: печатается по букве, куски красятся
   * так, как их покрасил мастер. У злой эмоции строки мелко трясутся.
   */
  private drawTvMessage(nowMs: number): void {
    const message = this.tv?.message;
    if (!message || this.tvAwake < 0.55) return;

    const serverNow = this.serverNow();
    const left = message.expiresAt - serverNow;
    if (left <= 0) return;

    const typed = this.tvTyped(message);
    if (typed <= 0) return;

    // Корпус ушёл за край — текст в пустоте не висит.
    const tvRect = this.tvRect();
    if (tvRect.x + tvRect.w < 0 || tvRect.x > this.width || tvRect.y + tvRect.h < 0 || tvRect.y > this.height) {
      return;
    }

    const ctx = this.ctx;
    // Чуть мельче, чем раньше: сообщение живёт рядом с корпусом и не спорит с ним.
    const size = clamp(Math.min(this.width, this.height) * 0.026, 12, 21);
    const lineHeight = size * 1.45;
    const alpha =
      Math.min(clamp((serverNow - message.startedAt) / 160, 0, 1), clamp(left / 420, 0, 1)) *
      clamp((this.tvAwake - 0.4) / 0.6, 0, 1);
    if (alpha <= 0.01) return;

    // Текст всплывает справа от экрана и упирается в правую стену комнаты:
    // дальше длины комнаты он не идёт и в пустоту за картой не уезжает.
    const margin = clamp(this.width * 0.03, 12, 40);
    const gap = Math.max(12, size * 0.8);
    const roomRight = Math.min(this.screenX(GAME_ROOM_B_X + GAME_ROOM_SIZE), this.width) - margin;
    const rightEdge = tvRect.x + tvRect.w + gap;
    let blockEdge: number;
    let blockWidth: number;
    let leftAligned: boolean;
    if (roomRight - rightEdge >= 90) {
      leftAligned = true;
      blockEdge = rightEdge;
      blockWidth = roomRight - rightEdge;
    } else {
      // Справа места нет (камеру увели) — уходим влево от корпуса.
      leftAligned = false;
      blockEdge = tvRect.x - gap;
      blockWidth = Math.max(90, blockEdge - Math.max(margin, this.screenX(GAME_ROOM_B_X) + margin));
    }

    // Шрифт и начертание — как у надписи «Доступ / заблокирован»: та же
    // гарнитура, вес 500 и разрядка, поэтому буквы выглядят так же гладко.
    const tracking = size * 0.12;
    ctx.save();
    ctx.font = `500 ${size}px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    const lines = this.layoutRuns(message.runs, typed, blockWidth, tracking);
    const total = lines.length * lineHeight;
    // По вертикали — середина корпуса; если строк много, блок прижимается к
    // нижнему краю экрана, а не уезжает за него.
    const top = clamp(
      tvRect.y + tvRect.h / 2 - total / 2 + size,
      margin + size,
      Math.max(margin + size, this.height - margin - total + size * 0.2)
    );

    const shake = clamp(this.tvFury, 0, 1);
    // maniac: каждая буква плывёт по синусоиде и мелко дрожит — своя фаза у
    // каждой, поэтому строка «дышит» волной, а не прыгает целиком.
    const maniac = clamp(this.tvManiac, 0, 1);
    const waveLength = Math.max(14, size * 1.9);
    const waveAmp = size * 0.26 * maniac;
    const jitterAmp = size * 0.07 * maniac;

    lines.forEach((line, index) => {
      const offsetX = shake * Math.sin(nowMs / 37 + index * 1.7) * 2.1;
      const offsetY = shake * Math.cos(nowMs / 29 + index * 2.3) * 1.4;
      let x = (leftAligned ? blockEdge : blockEdge - line.width) + offsetX;
      const y = top + index * lineHeight + offsetY;

      for (const segment of line.segments) {
        ctx.globalAlpha = alpha;
        // По букве, как в надписи о смерти: разрядка и мягкое свечение дают
        // ту же гладкость контура.
        for (const char of segment.text) {
          // Волна бежит вдоль строки слева направо и во времени.
          const phase = (x - blockEdge) / waveLength - nowMs / 260 + index * 0.9;
          const waveY = maniac > 0.01 ? Math.sin(phase) * waveAmp : 0;
          const waveX = maniac > 0.01 ? Math.cos(phase * 0.7) * waveAmp * 0.25 : 0;
          const jitterX = maniac > 0.01 ? Math.sin(nowMs / 33 + x * 0.11 + index) * jitterAmp : 0;
          const jitterY = maniac > 0.01 ? Math.cos(nowMs / 27 + x * 0.09) * jitterAmp : 0;
          ctx.fillStyle = segment.color;
          ctx.shadowColor =
            shake > 0.05
              ? 'rgba(255, 70, 74, 0.55)'
              : maniac > 0.05
                ? 'rgba(214, 232, 255, 0.6)'
                : this.withAlpha(segment.color, 0.5);
          ctx.shadowBlur = size * (shake > 0.05 ? 0.7 : 0.45);
          ctx.fillText(char, x + waveX + jitterX, y + waveY + jitterY);
          x += ctx.measureText(char).width + tracking;
        }
      }

      // Курсор печати — маленький мигающий блок в конце последней строки.
      if (index === lines.length - 1 && typed < message.chars) {
        const blinkOn = Math.floor(nowMs / 320) % 2 === 0;
        if (blinkOn) {
          ctx.globalAlpha = alpha * 0.8;
          ctx.fillStyle = 'rgba(245, 248, 255, 0.85)';
          ctx.shadowBlur = 0;
          ctx.fillRect(x + tracking * 0.5, y - size * 0.62, size * 0.34, size * 0.72);
        }
      }
    });

    ctx.restore();
  }

  // ------------------------------------------------------------------ barrier

  /** Насколько стекло «налилось» красным после удара: плавный вход, медленный выход. */
  private barrierHeat(now: number): number {
    const since = (now - this.barrierTouchedAt) / 1000;
    if (since < 0 || since > 2.4) return 0;
    return since < 0.24 ? since / 0.24 : Math.max(0, 1 - (since - 0.24) / 2.0);
  }

  /** Затухающая дрожь плоскости: разряд пробегает и стихает. */
  private barrierShake(now: number): number {
    const since = now - this.barrierTouchedAt;
    if (since < 0 || since > 900) return 0;
    const k = 1 - since / 900;
    return k * k;
  }

  private drawBarrier(time: number, now: number): void {
    const ctx = this.ctx;
    // Барьер существует, только пока его держат плиты: открытый гаснет целиком.
    const fade = clamp(this.gateFade, 0, 1);
    if (fade <= 0.01) return;
    const bx = this.screenX(GAME_BARRIER_X);
    const zone = BARRIER_ZONE * this.zoom;
    if (bx + zone < 0 || bx - zone > this.width) return;

    // Полотно рисуем в отдельный слой и гасим сверху/снизу маской: так у
    // «стекла» нет резких прямоугольных краёв — оно уходит в темноту.
    const left = Math.max(0, Math.floor(bx - zone));
    const right = Math.min(this.width, Math.ceil(bx + zone));
    const bandW = Math.max(2, right - left);
    const bandH = this.height;

    if (!this.barrierCanvas) this.barrierCanvas = document.createElement('canvas');
    // Стекло — сплошное свечение и шум: на пониженном разрешении разницы не
    // видно, а растеризуется оно втрое дешевле (тени и разряды — на всех
    // пикселях полосы, каждый кадр).
    const barrierScale = Math.min(this.dpr, 1.25);
    const scaledW = Math.max(1, Math.round(bandW * barrierScale));
    const scaledH = Math.max(1, Math.round(bandH * barrierScale));
    if (this.barrierCanvas.width !== scaledW || this.barrierCanvas.height !== scaledH) {
      this.barrierCanvas.width = scaledW;
      this.barrierCanvas.height = scaledH;
    }
    const bctx = this.barrierCanvas.getContext('2d');
    if (!bctx) return;

    bctx.setTransform(barrierScale, 0, 0, barrierScale, 0, 0);
    bctx.globalCompositeOperation = 'source-over';
    bctx.clearRect(0, 0, bandW, bandH);
    bctx.globalCompositeOperation = 'lighter';

    const cx = bx - left;
    const breathe = 0.5 + 0.5 * Math.sin(time * 1.15);
    const pulse = 0.5 + 0.5 * Math.sin(time * 0.47 + 1.1);
    const zoom = this.zoom;

    // След разряда: сколько красного в стекле и насколько оно ещё дрожит.
    const heat = this.barrierHeat(now);
    const shake = this.barrierShake(now);
    const shockY = this.screenY(this.barrierTouchY);
    const cellPx = this.cell * zoom;
    // Смещение ядра: вибрация сильнее всего у точки касания и гаснет вдали.
    const shockOffset = (y: number): number => {
      if (shake <= 0.001) return 0;
      const falloff = Math.exp(-Math.abs(y - shockY) / (cellPx * 1.4));
      const wave = Math.sin(y * 0.085 + now * 0.05) + 0.55 * Math.sin(y * 0.23 - now * 0.09);
      return wave * falloff * shake * 8;
    };

    // 1. Объёмное свечение плоскости.
    const glow = bctx.createLinearGradient(cx - zone, 0, cx + zone, 0);
    glow.addColorStop(0, 'rgba(70, 110, 180, 0)');
    glow.addColorStop(0.3, `rgba(120, 170, 235, ${0.02 + 0.014 * breathe})`);
    glow.addColorStop(0.46, `rgba(190, 225, 255, ${0.09 + 0.05 * breathe})`);
    glow.addColorStop(0.5, `rgba(255, 255, 255, ${0.28 + 0.1 * breathe})`);
    glow.addColorStop(0.54, `rgba(190, 225, 255, ${0.09 + 0.05 * breathe})`);
    glow.addColorStop(0.7, `rgba(120, 170, 235, ${0.02 + 0.014 * breathe})`);
    glow.addColorStop(1, 'rgba(70, 110, 180, 0)');
    bctx.fillStyle = glow;
    bctx.fillRect(0, 0, bandW, bandH);

    // 2. Само «стекло»: узкая полоса с градиентом поперёк.
    const sheetWidth = 20 * zoom;
    const sheet = bctx.createLinearGradient(cx - sheetWidth / 2, 0, cx + sheetWidth / 2, 0);
    sheet.addColorStop(0, 'rgba(200, 228, 255, 0)');
    sheet.addColorStop(0.34, `rgba(226, 241, 255, ${0.07 + 0.05 * breathe})`);
    sheet.addColorStop(0.5, `rgba(255, 255, 255, ${0.22 + 0.10 * breathe})`);
    sheet.addColorStop(0.66, `rgba(226, 241, 255, ${0.07 + 0.05 * breathe})`);
    sheet.addColorStop(1, 'rgba(200, 228, 255, 0)');
    bctx.fillStyle = sheet;
    bctx.fillRect(cx - sheetWidth / 2, 0, sheetWidth, bandH);

    // 3. Каустика: тонкие волнистые линии — свет «преломляется» в толще.
    for (let line = 0; line < 7; line += 1) {
      const offset = (line - 3) * 4.6 * zoom;
      const phase = line * 1.7;
      bctx.beginPath();
      for (let y = -8; y <= bandH + 8; y += 11) {
        const wobble =
          Math.sin(y * 0.028 + time * 2.6 + phase) * (1.1 + line * 0.25) +
          Math.sin(y * 0.009 - time * 1.1 + phase * 0.6) * 1.8;
        const x = cx + offset + wobble * zoom;
        if (y <= -8) bctx.moveTo(x, y);
        else bctx.lineTo(x, y);
      }
      bctx.strokeStyle = `rgba(215, 238, 255, ${0.05 + 0.03 * Math.sin(time * 2 + line)})`;
      bctx.lineWidth = 0.7;
      bctx.stroke();
    }

    // 4. «Телевизионный» шум мембраны.
    for (let i = 0; i < 150; i += 1) {
      const y = Math.random() * bandH;
      const h = 3 + Math.random() * 38;
      const alpha = 0.012 + Math.random() * 0.085;
      const dx = (Math.random() - 0.5) * 12 * zoom;
      bctx.fillStyle = `rgba(232, 244, 255, ${alpha})`;
      bctx.fillRect(cx + dx, y, 0.9, h);
    }

    // 5. Дрожащее ядро.
    const corePath = () => {
      bctx.beginPath();
      for (let y = -10; y <= bandH + 10; y += 7) {
        const wobble =
          Math.sin(y * 0.021 + time * 2.3) * 1.2 +
          Math.sin(y * 0.0061 - time * 1.35) * 2.2 +
          Math.sin(y * 0.11 + time * 5.1) * 0.3;
        const x = cx + wobble * zoom + shockOffset(y);
        if (y <= -10) bctx.moveTo(x, y);
        else bctx.lineTo(x, y);
      }
    };

    corePath();
    bctx.strokeStyle = `rgba(255, 255, 255, ${0.68 + 0.28 * breathe})`;
    bctx.lineWidth = 2.2;
    bctx.shadowColor = 'rgba(206, 233, 255, 0.95)';
    bctx.shadowBlur = 22;
    bctx.stroke();

    // Призрачный «двойник» ядра — ощущение толщины.
    bctx.shadowBlur = 0;
    bctx.strokeStyle = `rgba(214, 236, 255, ${0.1 + 0.07 * breathe})`;
    bctx.lineWidth = 6;
    bctx.stroke();

    // 6. Хроматическая аберрация — стекло, а не линия.
    const fringe = (offset: number, color: string) => {
      bctx.beginPath();
      for (let y = -10; y <= bandH + 10; y += 9) {
        const wobble =
          Math.sin(y * 0.021 + time * 2.3) * 1.2 + Math.sin(y * 0.0061 - time * 1.35) * 2.2;
        const x = cx + (wobble + offset) * zoom + shockOffset(y);
        if (y <= -10) bctx.moveTo(x, y);
        else bctx.lineTo(x, y);
      }
      bctx.strokeStyle = color;
      bctx.lineWidth = 1.1;
      bctx.stroke();
    };
    fringe(-2.6, 'rgba(255, 72, 92, 0.2)');
    fringe(2.6, 'rgba(64, 204, 255, 0.2)');

    // 6.5. Разряд от удара: две волны света разбегаются по стеклу вверх и вниз.
    if (shake > 0.02) {
      const waveT = clamp((now - this.barrierTouchedAt) / 900, 0, 1);
      for (const dir of [-1, 1]) {
        const y = shockY + dir * waveT * bandH * 0.45;
        if (y < -20 || y > bandH + 20) continue;
        const reach = (72 + 46 * waveT) * zoom;
        const wave = bctx.createLinearGradient(cx - reach, 0, cx + reach, 0);
        wave.addColorStop(0, 'rgba(255, 90, 96, 0)');
        wave.addColorStop(0.5, `rgba(255, 176, 176, ${0.55 * shake})`);
        wave.addColorStop(1, 'rgba(255, 90, 96, 0)');
        bctx.fillStyle = wave;
        bctx.fillRect(cx - reach, y - 1.2, reach * 2, 2.4);
      }
    }

    // 7. Разряды, бегущие вдоль плоскости.
    for (let arc = 0; arc < 4; arc += 1) {
      const phase = time * (0.5 + arc * 0.17) + arc * 2.2;
      const span = 240 + 140 * Math.sin(time * 0.6 + arc);
      const y0 = ((phase * 150) % (bandH + 2 * span)) - span;
      bctx.beginPath();
      for (let i = 0; i <= 30; i += 1) {
        const t = i / 30;
        const y = y0 + span * t;
        const envelope = Math.sin(t * Math.PI);
        const x = cx + Math.sin(i * 0.82 + phase * 4.4) * 9 * envelope * zoom;
        if (i === 0) bctx.moveTo(x, y);
        else bctx.lineTo(x, y);
      }
      bctx.strokeStyle = `rgba(216, 238, 255, ${0.14 + 0.16 * (0.5 + 0.5 * Math.sin(time * 4 + arc))})`;
      bctx.lineWidth = 1.2;
      bctx.shadowColor = 'rgba(190, 225, 255, 0.9)';
      bctx.shadowBlur = 16;
      bctx.stroke();
    }
    bctx.shadowBlur = 0;

    // 8. Сканирующая линия, бегущая вверх по плоскости, — без резких краёв.
    for (let wave = 0; wave < 2; wave += 1) {
      const y = ((time * 150 + wave * (bandH / 2)) % (bandH + 300)) - 150;
      const halfW = 74 * zoom;
      const line = bctx.createLinearGradient(cx - halfW, 0, cx + halfW, 0);
      line.addColorStop(0, 'rgba(220, 238, 255, 0)');
      line.addColorStop(0.5, `rgba(235, 246, 255, ${0.16 + 0.1 * pulse})`);
      line.addColorStop(1, 'rgba(220, 238, 255, 0)');
      bctx.fillStyle = line;
      bctx.fillRect(cx - halfW, y, halfW * 2, 1.4);

      // Круглое свечение вокруг линии: без прямоугольных краёв.
      const halo = bctx.createRadialGradient(cx, y, 0, cx, y, halfW * 0.8);
      halo.addColorStop(0, `rgba(228, 243, 255, ${0.12 + 0.06 * pulse})`);
      halo.addColorStop(0.45, `rgba(214, 236, 255, ${0.05 + 0.03 * pulse})`);
      halo.addColorStop(1, 'rgba(210, 234, 255, 0)');
      bctx.fillStyle = halo;
      bctx.beginPath();
      bctx.arc(cx, y, halfW * 0.8, 0, Math.PI * 2);
      bctx.fill();
    }

    // 9. Короткие горизонтальные разряды-«трещины» поперёк мембраны.
    for (let i = 0; i < 9; i += 1) {
      const seed = i * 7.13 + Math.floor(time * 9);
      const y = hash01(seed) * bandH;
      const len = (6 + hash01(seed + 2) * 46) * zoom;
      const side = hash01(seed + 4) > 0.5 ? 1 : -1;
      const start = cx + side * (1 + hash01(seed + 6) * 3);
      const streak = bctx.createLinearGradient(start, 0, start + side * len, 0);
      streak.addColorStop(0, 'rgba(255, 255, 255, 0.5)');
      streak.addColorStop(1, 'rgba(200, 230, 255, 0)');
      bctx.strokeStyle = streak;
      bctx.lineWidth = 1;
      bctx.beginPath();
      bctx.moveTo(start, y);
      bctx.lineTo(start + side * len, y + (hash01(seed + 8) - 0.5) * 5);
      bctx.stroke();
    }

    // 10. Искры.
    for (let i = 0; i < 24; i += 1) {
      const seed = i * 12.9898;
      const speed = 0.05 + hash01(seed) * 0.1;
      const y = bandH - ((time * speed * bandH + hash01(seed + 3) * bandH) % (bandH + 80));
      const spread = (hash01(seed + 7) - 0.5) * 18;
      const alpha = 0.14 + 0.24 * hash01(seed + 11) * (0.6 + 0.4 * Math.sin(time * 6 + i));
      bctx.fillStyle = `rgba(238, 247, 255, ${clamp(alpha, 0, 0.45)})`;
      bctx.fillRect(cx + spread * zoom, y, 1.4, 1.4);
    }

    // Удар: стекло плавно наливается красным. source-atop красит только то,
    // что уже нарисовано, поэтому свечение и шум сохраняют свою форму.
    if (heat > 0.001) {
      bctx.globalCompositeOperation = 'source-atop';
      bctx.fillStyle = `rgba(255, 56, 64, ${0.8 * heat})`;
      bctx.fillRect(0, 0, bandW, bandH);
    }

    // Маска: мягкое затухание к верхнему и нижнему краю экрана.
    bctx.globalCompositeOperation = 'destination-in';
    const mask = bctx.createLinearGradient(0, 0, 0, bandH);
    mask.addColorStop(0, 'rgba(0, 0, 0, 0)');
    mask.addColorStop(0.16, 'rgba(0, 0, 0, 1)');
    mask.addColorStop(0.84, 'rgba(0, 0, 0, 1)');
    mask.addColorStop(1, 'rgba(0, 0, 0, 0)');
    bctx.fillStyle = mask;
    bctx.fillRect(0, 0, bandW, bandH);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = fade;
    ctx.drawImage(this.barrierCanvas, left, 0, bandW, bandH);
    ctx.restore();
  }

  // -------------------------------------------------------------------- comet

  /** Точка на дуге полёта: квадратичная кривая от барьера к точке возрождения. */
  private cometPoint(death: DeathAnim, u: number): { x: number; y: number } {
    const dx = death.respawn.x - death.at.x;
    const dy = death.respawn.y - death.at.y;
    const len = Math.hypot(dx, dy) || 1;
    // Нормаль к маршруту, повёрнутая «вверх»: дуга уходит над комнатой.
    const nx = -dy / len;
    const ny = dx / len;
    const sign = ny > 0 ? -1 : 1;
    const lift = Math.min(2.6, Math.max(1.1, len * 0.34));
    const cx = (death.at.x + death.respawn.x) / 2 + nx * lift * sign;
    const cy = (death.at.y + death.respawn.y) / 2 + ny * lift * sign;
    const iu = 1 - u;
    return {
      x: iu * iu * death.at.x + 2 * iu * u * cx + u * u * death.respawn.x,
      y: iu * iu * death.at.y + 2 * iu * u * cy + u * u * death.respawn.y,
    };
  }

  /**
   * Хвост кометы — не цепочка квадратиков, а цельная сужающаяся струя:
   * несколько слоёв с additive-смешиванием, ширина и прозрачность падают
   * от головы к кончику. Читается как полупрозрачный светящийся след.
   */
  private drawCometTail(death: DeathAnim, u: number, cellPx: number): void {
    const span = Math.min(u, 0.46);
    if (span <= 0.004) return;

    const ctx = this.ctx;
    const steps = 40;
    const points: Array<{ x: number; y: number; t: number }> = [];
    for (let i = 0; i <= steps; i += 1) {
      const k = i / steps;
      const at = clamp(u - span * (1 - k), 0, 1);
      const point = this.cometPoint(death, at);
      points.push({ x: this.screenX(point.x), y: this.screenY(point.y), t: k });
    }

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const layers = [
      { width: cellPx * 0.34, alpha: 0.03, color: death.color },
      { width: cellPx * 0.19, alpha: 0.07, color: death.color },
      { width: cellPx * 0.1, alpha: 0.13, color: this.mix(death.color, '#ffffff', 0.25) },
      { width: cellPx * 0.042, alpha: 0.24, color: this.mix(death.color, '#ffffff', 0.7) },
    ];

    for (const layer of layers) {
      ctx.strokeStyle = layer.color;
      for (let i = 1; i < points.length; i += 1) {
        const a = points[i - 1];
        const b = points[i];
        // 0 — кончик хвоста, 1 — голова: к голове струя толще и ярче.
        const taper = Math.pow((a.t + b.t) / 2, 1.25);
        ctx.globalAlpha = layer.alpha * (0.06 + 0.94 * taper);
        ctx.lineWidth = Math.max(0.35, layer.width * (0.06 + 0.94 * taper));
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  /** Маленький вращающийся куб с кометным хвостом летит от барьера на спавн. */
  private drawComets(now: number): void {
    if (this.deaths.size === 0) return;
    const ctx = this.ctx;
    const cellPx = this.cell * this.zoom;

    for (const death of this.deaths.values()) {
      const t = now - death.startedAt;
      const startAt = DEATH_ENTER_MS + DEATH_GAP_MS;
      if (t < startAt || t > DEATH_TOTAL_MS) continue;

      const raw = clamp((t - startAt) / DEATH_COMET_MS, 0, 1);
      // К финишу комета притормаживает — так прилёт читается.
      const u = 1 - Math.pow(1 - raw, 1.7);

      ctx.save();
      this.drawCometTail(death, u, cellPx);

      // Голова: кубик вращается вокруг своей оси.
      const head = this.cometPoint(death, u);
      const hx = this.screenX(head.x);
      const hy = this.screenY(head.y);
      const size = cellPx * 0.22 * (1 - 0.18 * raw);

      const halo = ctx.createRadialGradient(hx, hy, 0, hx, hy, size * 2.2);
      halo.addColorStop(0, this.withAlpha(death.color, 0.45));
      halo.addColorStop(0.45, this.withAlpha(death.color, 0.16));
      halo.addColorStop(1, this.withAlpha(death.color, 0));
      ctx.globalAlpha = 1;
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(hx, hy, size * 2.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.translate(hx, hy);
      ctx.rotate(t * 0.011);
      ctx.shadowColor = this.withAlpha(death.color, 0.95);
      ctx.shadowBlur = 18;
      ctx.fillStyle = death.color;
      ctx.fillRect(-size / 2, -size / 2, size, size);
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
      ctx.lineWidth = 1;
      ctx.strokeRect(-size / 2, -size / 2, size, size);

      ctx.restore();
    }
  }

  // ------------------------------------------------------------------- labels

  /**
   * Белая надпись у барьера. Живёт строго в пустоте: правый край упирается в
   * плоскость барьера, левый не заходит на стену комнаты, снизу — коридор.
   * Появляется под случайным наклоном и печатается по букве.
   */
  private drawDeathLabels(now: number): void {
    if (this.deaths.size === 0) return;
    const ctx = this.ctx;
    const cellPx = this.cell * this.zoom;

    for (const death of this.deaths.values()) {
      const local = now - death.startedAt - DEATH_ENTER_MS;
      if (local < 0 || local > DEATH_TEXT_MS) continue;

      const fadeOut = clamp((DEATH_TEXT_MS - local) / 900, 0, 1);
      const trackingRatio = 0.3;

      ctx.save();
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';

      // Подбираем кегль так, чтобы блок целиком влез в столбец пустоты.
      const glassX = this.screenX(death.at.x - 0.1);
      const wallX = this.screenX(5.1);
      const available = Math.max(48, glassX - wallX);

      let size = Math.max(7, cellPx * 0.105);
      let layout = this.measureLines(size, size * trackingRatio);
      if (layout.width > available) {
        size = Math.max(5, size * (available / layout.width) * 0.98);
        layout = this.measureLines(size, size * trackingRatio);
      }

      const tracking = size * trackingRatio;
      const lineHeight = size * 1.55;
      const blockHeight = lineHeight * layout.lines.length;

      // Габарит с наклоном — по нему и держим надпись внутри столбца.
      const sin = Math.abs(Math.sin(death.tilt));
      const cos = Math.abs(Math.cos(death.tilt));
      const halfW = (layout.width * cos + blockHeight * sin) / 2;
      const halfH = (layout.width * sin + blockHeight * cos) / 2;

      let centerX = glassX - halfW;
      centerX = Math.max(centerX, wallX + halfW);
      const centerY = clamp(this.screenY(death.at.y - 1.3), this.screenY(0.1) + halfH, this.screenY(1.95) - halfH);

      ctx.translate(centerX, centerY);
      ctx.rotate(death.tilt);
      ctx.font = `500 ${size}px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif`;

      const totalChars = layout.lines.reduce((sum, line) => sum + line.chars.length, 0);
      const typedCount = clamp(Math.floor(local / DEATH_TYPE_MS) + 1, 0, totalChars);
      const typingDone = local > totalChars * DEATH_TYPE_MS;

      let index = 0;
      for (let li = 0; li < layout.lines.length; li += 1) {
        const line = layout.lines[li];
        const lineY = (li - (layout.lines.length - 1) / 2) * lineHeight;
        let cursor = -line.width / 2;

        for (let ci = 0; ci < line.chars.length; ci += 1) {
          const appearAt = index * DEATH_TYPE_MS;
          const typed = clamp((local - appearAt) / 120, 0, 1);
          index += 1;

          if (typed > 0) {
            const alpha = 0.9 * typed * fadeOut;
            // Буква вылетает снизу вверх — как будто её впечатали.
            const dy = (1 - typed) * size * 0.55;
            ctx.fillStyle = `rgba(255, 104, 110, ${alpha})`;
            ctx.shadowColor = `rgba(255, 64, 72, ${0.55 * alpha})`;
            ctx.shadowBlur = 10;
            ctx.fillText(line.chars[ci], cursor, lineY + dy);
          }
          cursor += line.widths[ci] + tracking;
        }
      }

      // Курсор печатной машинки: мигает, пока идёт набор.
      if (!typingDone && typedCount > 0) {
        const doneLine = this.caretPosition(layout, typedCount - 1, tracking, lineHeight);
        const blink = 0.45 + 0.35 * Math.sin(local * 0.022);
        ctx.shadowBlur = 8;
        ctx.shadowColor = `rgba(255, 70, 78, ${0.6 * blink * fadeOut})`;
        ctx.fillStyle = `rgba(255, 122, 128, ${blink * fadeOut})`;
        ctx.fillRect(doneLine.x, doneLine.y - size * 0.52, Math.max(1, size * 0.1), size * 1.04);
      }

      ctx.restore();
    }
  }

  /** Ширины строк и общий блок — для подгонки кегля под столбец пустоты. */
  private measureLines(size: number, tracking: number): {
    lines: Array<{ chars: string[]; widths: number[]; width: number }>;
    width: number;
  } {
    const ctx = this.ctx;
    const previous = ctx.font;
    ctx.font = `500 ${size}px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif`;
    const lines = DEATH_TEXT_LINES.map((text) => {
      const chars = Array.from(text);
      const widths = chars.map((ch) => ctx.measureText(ch).width);
      const width = widths.reduce((sum, w) => sum + w, 0) + tracking * Math.max(0, chars.length - 1);
      return { chars, widths, width };
    });
    ctx.font = previous;
    return { lines, width: Math.max(...lines.map((line) => line.width)) };
  }

  /** Куда поставить курсор: сразу после `index`-й буквы. */
  private caretPosition(
    layout: { lines: Array<{ widths: number[]; width: number }> },
    index: number,
    tracking: number,
    lineHeight: number
  ): { x: number; y: number } {
    let remaining = index;
    for (let li = 0; li < layout.lines.length; li += 1) {
      const line = layout.lines[li];
      const lineY = (li - (layout.lines.length - 1) / 2) * lineHeight;
      if (remaining >= line.widths.length) {
        remaining -= line.widths.length;
        continue;
      }
      let cursor = -line.width / 2;
      for (let i = 0; i < remaining; i += 1) cursor += line.widths[i] + tracking;
      cursor += line.widths[remaining] + tracking * 0.3;
      return { x: cursor, y: lineY };
    }
    return { x: 0, y: 0 };
  }

  // ------------------------------------------------------------------- shards

  private drawShards(): void {
    if (this.shards.length === 0) return;
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;

    ctx.save();
    for (const shard of this.shards) {
      const alpha = clamp(shard.life / shard.max, 0, 1);
      const size = Math.max(1, shard.size * cell);
      const sx = this.screenX(shard.x);
      const sy = this.screenY(shard.y);
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(shard.rot);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = shard.color;
      ctx.shadowColor = shard.color;
      ctx.shadowBlur = 8;
      ctx.fillRect(-size / 2, -size / 2, size, size);
      ctx.restore();
    }
    ctx.restore();
  }

  private drawFlash(): void {
    if (this.flash <= 0) return;
    const ctx = this.ctx;
    const bx = this.screenX(GAME_BARRIER_X);
    const y = this.screenY(GAME_GATE_CELL.y + 0.5);
    const radius = 60 + (1 - this.flash) * 260;
    const grad = ctx.createRadialGradient(bx, y, 0, bx, y, radius);
    grad.addColorStop(0, `rgba(255, 255, 255, ${0.35 * this.flash})`);
    grad.addColorStop(0.4, `rgba(190, 220, 255, ${0.16 * this.flash})`);
    grad.addColorStop(1, 'rgba(160, 200, 255, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(bx, y, radius, 0, Math.PI * 2);
    ctx.fill();
  }

  // ------------------------------------------------------------------ players

  private drawPlayers(time: number, nowMs: number): void {
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;

    for (const view of this.views.values()) {
      // Между рассыпанием и приземлением куба нет — вместо него комета.
      const death = this.deaths.get(view.key);
      if (death && nowMs - death.startedAt < DEATH_TOTAL_MS && nowMs - death.startedAt >= DEATH_ENTER_MS) {
        continue;
      }

      // Туман: чужой куб видно, только пока он в поле зрения; свой — всегда.
      const mine = view.playerId === this.selfPlayerId;
      const visibility = this.isDm || mine ? 1 : this.cellAlpha(view.cell.x, view.cell.y);
      if (!this.isDm && visibility <= 0) continue;

      const isSelf = mine;
      const sx = this.screenX(view.x);
      const sy = this.screenY(view.y);

      const birth = clamp((nowMs - view.appearAt) / 420, 0, 1);
      const scale = 0.4 + 0.6 * (1 - Math.pow(1 - birth, 3));
      const size = cell * 0.666 * scale;
      if (size <= 0.5) continue;

      // `dim`: 0 — хозяин в комнате, 1 — ушёл. Гасим и тело, и свечение, и блик:
      // цвет остаётся узнаваемым, но куб явно «спит».
      const dim = clamp(view.dim, 0, 1);
      // Кубик мастера вне контроля гасим мягче: он должен читаться как бледно-
      // оранжевый даже «спящим», а не как серый камень.
      const color = this.mix(view.color, '#08090d', dim * (view.dmCube ? 0.5 : 0.82));
      ctx.save();
      ctx.globalAlpha = this.isDm || mine ? 1 : Math.max(0.2, visibility);
      ctx.translate(sx, sy);

      // Мягкая тень/ореол под кубом.
      const halo = ctx.createRadialGradient(0, 0, size * 0.3, 0, 0, size * 1.15);
      halo.addColorStop(0, this.withAlpha(color, (isSelf ? 0.42 : 0.3) * (1 - 0.7 * dim)));
      halo.addColorStop(1, this.withAlpha(color, 0));
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, size * 1.15, 0, Math.PI * 2);
      ctx.fill();

      // Сам куб: строгий квадрат с острыми углами, верх светлее низа — объём.
      const body = ctx.createLinearGradient(-size / 2, -size / 2, size / 2, size / 2);
      body.addColorStop(0, this.mix(color, '#ffffff', 0.42 * (1 - 0.72 * dim)));
      body.addColorStop(0.48, color);
      body.addColorStop(1, this.mix(color, '#000000', 0.58));
      ctx.shadowColor = this.withAlpha(color, 0.75 * (1 - 0.65 * dim));
      ctx.shadowBlur = (isSelf ? 22 : 14) * (1 - 0.6 * dim);
      ctx.fillStyle = body;
      ctx.fillRect(-size / 2, -size / 2, size, size);
      ctx.shadowBlur = 0;

      // Тонкий блик по верхней грани.
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.35 * (1 - 0.8 * dim)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(-size / 2 + 1, -size / 2 + 1.5);
      ctx.lineTo(size / 2 - 1, -size / 2 + 1.5);
      ctx.stroke();

      // Ушедший игрок: поверх куба ещё и лёгкая тень, чтобы он читался как
      // «пустой» рядом с живыми даже на тёмной карте.
      if (dim > 0.01) {
        ctx.fillStyle = `rgba(0, 0, 0, ${0.38 * dim})`;
        ctx.fillRect(-size / 2, -size / 2, size, size);
        // и тонкая холодная рамка — контур не теряется на чёрном
        ctx.strokeStyle = `rgba(190, 200, 210, ${0.06 * dim})`;
        ctx.lineWidth = 1;
        ctx.strokeRect(-size / 2 + 0.5, -size / 2 + 0.5, size - 1, size - 1);
      }

      // Готовность к шагу: почти невидимое кольцо личного таймера. Отсчёт идёт
      // от момента, когда кубик встал на клетку, — у каждого игрока свой.
      const now = this.serverNow();
      if (isSelf && view.readyAt > now) {
        const progress = readyProgress(now, view.readyAt);
        ctx.beginPath();
        ctx.arc(0, 0, size * 0.74, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * progress);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  // ------------------------------------------------------------- вселение

  /**
   * Вспышка вселения: вокруг кубика бьёт электричество — та же школа, что у
   * барьера, только вместо полосы на весь экран маленькая сфера под кубик.
   *
   * Слои те же, что у стекла: объёмное свечение, мембрана, хроматическая
   * аберрация, каустика, шум, дрожащее ядро, бегущие разряды, искры и
   * ударные волны. Собирается всё на отдельном полотне размером в пару клеток:
   * так свечение накладывается аддитивно, а «блум» получается тремя
   * масштабами одной картинки — без полноэкранного размытия.
   */
  spawnPossession(x: number, y: number, color: string): void {
    this.possessions.push({
      x,
      y,
      color,
      startedAt: performance.now(),
      seed: Math.random() * 100,
    });
    if (this.possessions.length > 6) this.possessions.shift();
    // Короткая вспышка на всём поле — как удар стекла, только мягче.
    this.flash = Math.max(this.flash, 0.22);
  }

  private drawPossessions(now: number): void {
    if (this.possessions.length === 0) return;
    const ctx = this.ctx;
    const cellPx = this.cell * this.zoom;

    for (const burst of this.possessions) {
      const elapsed = now - burst.startedAt;
      const t = clamp(elapsed / POSSESSION_MS, 0, 1);
      if (t >= 1) continue;

      const sx = this.screenX(burst.x);
      const sy = this.screenY(burst.y);
      const reach = cellPx * 1.2;
      const px = Math.max(48, Math.ceil(reach * 2 * this.dpr));

      if (!this.possessionCanvas) this.possessionCanvas = document.createElement('canvas');
      if (this.possessionCanvas.width !== px || this.possessionCanvas.height !== px) {
        this.possessionCanvas.width = px;
        this.possessionCanvas.height = px;
      }
      const pctx = this.possessionCanvas.getContext('2d');
      if (!pctx) continue;

      pctx.setTransform(1, 0, 0, 1, 0, 0);
      pctx.globalCompositeOperation = 'source-over';
      pctx.clearRect(0, 0, px, px);
      pctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      pctx.translate(reach, reach);
      // Всё, что светится, складывается: так разряды не «съедают» друг друга
      // и в центре появляется честное пересвечивание.
      pctx.globalCompositeOperation = 'lighter';
      this.paintPossession(pctx, burst, t, elapsed, cellPx, reach);

      // Компоновка: три масштаба одной картинки вместо размытия. Мягкий ореол
      // стоит один drawImage, а не полноэкранный фильтр.
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.translate(sx, sy);
      const blit = (scale: number, alpha: number) => {
        ctx.globalAlpha = clamp(alpha, 0, 1);
        const side = reach * 2 * scale;
        ctx.drawImage(this.possessionCanvas as HTMLCanvasElement, -side / 2, -side / 2, side, side);
      };
      blit(1, 1);
      blit(1.16, 0.34);
      blit(1.55, 0.17);
      ctx.restore();
    }

    this.possessions = this.possessions.filter((burst) => now - burst.startedAt < POSSESSION_MS);
  }

  /**
   * Сама сцена разряда. `t` — прогресс 0…1, `elapsed` — миллисекунды: по нему
   * дёргаются молнии (пересобираются каждые 45 мс, как настоящий разряд).
   */
  private paintPossession(
    pctx: CanvasRenderingContext2D,
    burst: { color: string; seed: number },
    t: number,
    elapsed: number,
    cellPx: number,
    reach: number
  ): void {
    const TAU = Math.PI * 2;
    const seed = burst.seed;
    const color = burst.color;
    const white = '#f4f9ff';
    const crackle = Math.floor(elapsed / 45);

    // Огибающие: короткий поджиг, плотное тело, длинный хвост.
    const ignite = clamp(t / 0.07, 0, 1);
    const body = t < 0.6 ? 1 : clamp(1 - (t - 0.6) / 0.4, 0, 1);
    const coreFade = clamp(1 - t / 0.55, 0, 1);
    const tail = clamp(1 - t, 0, 1) ** 2;

    // 1. Объёмное свечение: тёплое пятно цвета кубика, растёт и остывает.
    const haloR = reach * (0.62 + 0.3 * Math.min(1, t * 2.2));
    const halo = pctx.createRadialGradient(0, 0, 0, 0, 0, haloR);
    // Кубик должен читаться сквозь вспышку: центр не выжигаем в белый.
    halo.addColorStop(0, this.withAlpha('#ffffff', 0.3 * ignite * (0.5 + 0.5 * coreFade)));
    halo.addColorStop(0.22, this.withAlpha(color, 0.34 * body));
    halo.addColorStop(0.55, this.withAlpha(color, 0.13 * body));
    halo.addColorStop(1, this.withAlpha(color, 0));
    pctx.fillStyle = halo;
    pctx.beginPath();
    pctx.arc(0, 0, haloR, 0, TAU);
    pctx.fill();

    // 2. Мембрана: у сферы появляется край — она читается как объём, а не как
    //    пятно света. Край светится сильнее снизу-справа: свет приходит извне.
    const rimR = reach * (0.44 + 0.4 * t);
    const rim = pctx.createRadialGradient(0, 0, rimR * 0.72, 0, 0, rimR);
    rim.addColorStop(0, this.withAlpha(color, 0));
    rim.addColorStop(0.78, this.withAlpha('#cfe4ff', 0.1 * body));
    rim.addColorStop(0.93, this.withAlpha(white, 0.34 * body * (0.6 + 0.4 * Math.sin(elapsed * 0.006))));
    rim.addColorStop(1, this.withAlpha(color, 0));
    pctx.fillStyle = rim;
    pctx.beginPath();
    pctx.arc(0, 0, rimR, 0, TAU);
    pctx.fill();

    // 3. Хроматическая аберрация на краю: стекло, а не линия.
    pctx.lineWidth = Math.max(0.7, cellPx * 0.01);
    pctx.strokeStyle = `rgba(255, 76, 96, ${0.3 * body})`;
    pctx.beginPath();
    pctx.arc(-1.4, 0, rimR * 0.97, 0, TAU);
    pctx.stroke();
    pctx.strokeStyle = `rgba(86, 206, 255, ${0.3 * body})`;
    pctx.beginPath();
    pctx.arc(1.4, 0, rimR * 0.97, 0, TAU);
    pctx.stroke();

    // 3.5. Бегущий блик по мембране: узкая дуга, которая обходит сферу, —
    //      тот же приём, что сканирующая линия у стекла. Она и «оживляет»
    //      кадр между ударными волнами.
    if (body > 0.02) {
      const sweep = elapsed * 0.0045 + seed;
      const arcSpan = 0.85;
      const steps = 10;
      for (let i = 0; i < steps; i += 1) {
        const from = sweep - arcSpan * ((i + 1) / steps);
        const to = sweep - arcSpan * (i / steps);
        pctx.beginPath();
        pctx.arc(0, 0, rimR * 0.99, from, to);
        pctx.strokeStyle = `rgba(238, 249, 255, ${(0.3 * body * (1 - i / steps)) / steps})`;
        pctx.lineWidth = Math.max(1, cellPx * 0.02);
        pctx.stroke();
      }
    }

    // 4. Ударные волны: две, вторая отстаёт. Каждая волна тройная — красная,
    //    белая, голубая: та же аберрация, что у разряда по стеклу.
    for (let wave = 0; wave < 2; wave += 1) {
      const local = (t - wave * 0.11) / 0.72;
      if (local <= 0 || local >= 1) continue;
      const rr = reach * (0.2 + 0.92 * local);
      const fade = (1 - local) ** 2;
      const width = Math.max(0.7, cellPx * 0.024 * (1 - local) + 0.5);
      pctx.lineWidth = width;
      pctx.strokeStyle = `rgba(255, 92, 110, ${0.34 * fade})`;
      pctx.beginPath();
      pctx.arc(-1.6, 0.4, rr, 0, TAU);
      pctx.stroke();
      pctx.strokeStyle = `rgba(250, 252, 255, ${0.72 * fade})`;
      pctx.beginPath();
      pctx.arc(0, 0, rr, 0, TAU);
      pctx.stroke();
      pctx.strokeStyle = `rgba(92, 204, 255, ${0.34 * fade})`;
      pctx.beginPath();
      pctx.arc(1.6, -0.4, rr, 0, TAU);
      pctx.stroke();
    }

    // 5. Каустика: тонкие волнистые жилки, ползущие по сфере.
    for (let filament = 0; filament < 5; filament += 1) {
      const base = seed + filament * 1.93;
      const rr = reach * (0.28 + 0.3 * hash01(base));
      const span = 1.4 + 0.9 * hash01(base + 4.2);
      pctx.beginPath();
      for (let i = 0; i <= 20; i += 1) {
        const k = i / 20;
        const angle = base + t * 1.1 + k * span;
        const radius = rr + Math.sin(k * 7 + elapsed * 0.005 + base) * reach * 0.07;
        const px = Math.cos(angle) * radius;
        const py = Math.sin(angle) * radius * 0.92;
        if (i === 0) pctx.moveTo(px, py);
        else pctx.lineTo(px, py);
      }
      pctx.strokeStyle = `rgba(216, 238, 255, ${0.1 * body})`;
      pctx.lineWidth = Math.max(0.6, cellPx * 0.008);
      pctx.stroke();
    }

    // 6. Молнии: из центра наружу, с изломами и ветвями. Каждая — двумя
    //    проходами: широкий полупрозрачный (свечение) и тонкий яркий (жила).
    const bolts = 9;
    for (let bolt = 0; bolt < bolts; bolt += 1) {
      const boltSeed = seed + bolt * 7.13;
      const angle = (bolt / bolts) * TAU + seed * 0.4 + t * 0.5;
      const flicker = 0.55 + 0.45 * Math.sin(elapsed * 0.05 + boltSeed);
      const length = reach * (0.6 + 0.45 * hash01(boltSeed));
      const segments = 7;
      const jitter = reach * (0.16 + 0.1 * hash01(boltSeed + 2.7));

      const tracePath = (fromAngle: number, fromDistance: number, len: number, steps: number, jit: number, salt: number) => {
        pctx.beginPath();
        for (let step = 0; step <= steps; step += 1) {
          const k = step / steps;
          // Изломы сильнее к середине: у центра и у кончика разряд ровный.
          const spread = jit * (1 - Math.abs(k - 0.5) * 1.4);
          const wobble =
            (hash01(salt + step * 3.71 + crackle * 0.83) - 0.5) * spread +
            Math.sin(k * 9 + elapsed * 0.012 + salt) * jit * 0.22;
          const distance = fromDistance + len * k;
          const px = Math.cos(fromAngle) * distance - Math.sin(fromAngle) * wobble;
          const py = Math.sin(fromAngle) * distance + Math.cos(fromAngle) * wobble;
          if (step === 0) pctx.moveTo(px, py);
          else pctx.lineTo(px, py);
        }
      };

      tracePath(angle, reach * 0.06, length, segments, jitter, boltSeed);
      pctx.lineWidth = Math.max(1.2, cellPx * 0.045);
      pctx.strokeStyle = this.withAlpha(color, 0.16 * body * flicker * ignite);
      pctx.stroke();
      pctx.lineWidth = Math.max(0.7, cellPx * 0.013);
      pctx.strokeStyle = `rgba(240, 249, 255, ${(0.25 + 0.6 * flicker) * body})`;
      pctx.stroke();

      // Ветви: короткие отростки на 45–70% длины — без них разряд выглядит
      // нарисованным, а не электрическим.
      if (hash01(boltSeed + 9.1) > 0.35) {
        const branchAt = 0.45 + 0.25 * hash01(boltSeed + 1.3);
        const branchAngle = angle + (hash01(boltSeed + 5.5) - 0.5) * 1.1;
        tracePath(branchAngle, length * branchAt, length * 0.3, 4, jitter * 0.7, boltSeed + 17);
        pctx.lineWidth = Math.max(0.6, cellPx * 0.009);
        pctx.strokeStyle = `rgba(226, 243, 255, ${0.45 * body * flicker})`;
        pctx.stroke();
      }
    }

    // 7. Радиальные лучи: короткие световые спицы вокруг ядра.
    for (let beam = 0; beam < 12; beam += 1) {
      const beamSeed = seed + beam * 2.31;
      const angle = (beam / 12) * TAU + seed;
      const inner = reach * 0.14;
      const outer = reach * (0.3 + 0.22 * hash01(beamSeed) + 0.12 * Math.sin(elapsed * 0.008 + beam));
      const alpha = 0.1 * body * (0.4 + 0.6 * hash01(beamSeed + crackle * 0.11));
      pctx.beginPath();
      pctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
      pctx.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer);
      pctx.strokeStyle = `rgba(236, 248, 255, ${alpha})`;
      pctx.lineWidth = Math.max(0.6, cellPx * 0.007);
      pctx.stroke();
    }

    // 8. Шум мембраны: мелкое зерно внутри сферы — «электрическая пыль».
    for (let speck = 0; speck < 48; speck += 1) {
      const speckSeed = seed + speck * 0.77;
      const angle = hash01(speckSeed) * TAU;
      const radius = reach * 0.85 * Math.sqrt(hash01(speckSeed + 1.7));
      const flick = hash01(speckSeed + crackle * 0.37);
      if (flick < 0.55) continue;
      const size = Math.max(0.7, cellPx * 0.012 * (0.5 + flick));
      pctx.fillStyle = `rgba(240, 250, 255, ${0.16 * body * flick})`;
      pctx.fillRect(Math.cos(angle) * radius, Math.sin(angle) * radius, size, size);
    }

    // 9. Ядро: дрожащая замкнутая жила, гаснет первой. Три прохода — объём,
    //    тело и белая жила: так центр читается горячим даже на светлом кубе.
    if (coreFade > 0.01) {
      const coreR = reach * (0.1 + 0.05 * (1 - coreFade));
      const corePath = () => {
        pctx.beginPath();
        for (let i = 0; i <= 26; i += 1) {
          const angle = (i / 26) * TAU;
          const wobble =
            Math.sin(angle * 3 + elapsed * 0.02) * 0.16 +
            Math.sin(angle * 5 - elapsed * 0.013) * 0.09 +
            Math.sin(angle * 2 + seed) * 0.06;
          const radius = coreR * (1 + wobble);
          const px = Math.cos(angle) * radius;
          const py = Math.sin(angle) * radius;
          if (i === 0) pctx.moveTo(px, py);
          else pctx.lineTo(px, py);
        }
        pctx.closePath();
      };

      const coreGlow = pctx.createRadialGradient(0, 0, 0, 0, 0, reach * 0.3);
      coreGlow.addColorStop(0, `rgba(255, 255, 255, ${0.26 * coreFade})`);
      coreGlow.addColorStop(0.42, this.withAlpha(color, 0.22 * coreFade));
      coreGlow.addColorStop(1, this.withAlpha(color, 0));
      pctx.fillStyle = coreGlow;
      pctx.beginPath();
      pctx.arc(0, 0, reach * 0.3, 0, TAU);
      pctx.fill();

      corePath();
      pctx.lineJoin = 'round';
      pctx.lineWidth = Math.max(2, cellPx * 0.05);
      pctx.strokeStyle = this.withAlpha(color, 0.3 * coreFade);
      pctx.stroke();
      pctx.lineWidth = Math.max(1, cellPx * 0.018);
      pctx.strokeStyle = `rgba(232, 246, 255, ${0.7 * coreFade})`;
      pctx.stroke();
      pctx.lineWidth = Math.max(0.7, cellPx * 0.008);
      pctx.strokeStyle = `rgba(255, 255, 255, ${0.85 * coreFade})`;
      pctx.stroke();
      pctx.lineJoin = 'miter';
    }

    // 10. Искры: разлетаются наружу и вниз, гаснут по пути.
    for (let spark = 0; spark < 14; spark += 1) {
      const sparkSeed = seed + spark * 3.17;
      const angle = hash01(sparkSeed) * TAU;
      const speed = 0.55 + 0.8 * hash01(sparkSeed + 1.1);
      const distance = reach * (0.1 + speed * t) * (0.7 + 0.4 * hash01(sparkSeed + 2.3));
      if (distance > reach * 0.95) continue;
      const drift = -reach * 0.08 * t * t;
      const px = Math.cos(angle) * distance;
      const py = Math.sin(angle) * distance * 0.9 + drift;
      const tailX = px - Math.cos(angle) * reach * 0.08 * (1 - t);
      const tailY = py - Math.sin(angle) * reach * 0.08 * (1 - t);
      pctx.beginPath();
      pctx.moveTo(tailX, tailY);
      pctx.lineTo(px, py);
      pctx.strokeStyle = `rgba(226, 242, 255, ${0.3 * tail * (0.4 + 0.6 * hash01(sparkSeed + 4.4))})`;
      pctx.lineWidth = Math.max(0.6, cellPx * 0.008);
      pctx.stroke();
    }
  }

  /**
   * Стрелки шага. Живут ровно на белой линии между клетками: маленький
   * залитый треугольник цвета куба, остриё смотрит в сторону шага.
   * Игрок видит только свои стрелки; мастер — стрелки всех кубов сразу,
   * и без ожидания.
   */
  private drawArrows(time: number): void {
    this.arrowHits = [];
    const now = this.serverNow();

    const targets: PlayerView[] = [];
    if (this.isDm) {
      for (const view of this.views.values()) targets.push(view);
    } else {
      const me = this.selfView();
      if (me) targets.push(me);
    }
    if (targets.length === 0) return;

    const ctx = this.ctx;
    const cellPx = this.cell * this.zoom;
    const breathe = 0.82 + 0.18 * Math.sin(time * 3.4);

    for (const view of targets) {
      // Пока куб летит в стекло, стрелок у него нет ни у кого; как только он
      // встал на точку возрождения — дальше решает только личный таймер.
      // `startedAt` живёт на локальных часах (`performance.now`), `readyAt` —
      // на серверных, поэтому и сравниваем каждое с его собственной шкалой.
      const death = this.deaths.get(view.key);
      if (death && performance.now() - death.startedAt < DEATH_TOTAL_MS) continue;
      // Личный таймер: пока не истёк — стрелок нет.
      if (!this.isDm && view.readyAt > now) continue;
      // В тумане чужие стрелки не рисуем: их куба всё равно не видно.
      if (!this.isDm && view.playerId !== this.selfPlayerId) {
        if (this.cellAlpha(view.cell.x, view.cell.y) < 0.5) continue;
      }

      const selfOccupied = makeOccupancyCheck(
        this.players.map((player) => ({ key: player.key, cell: player.cell })),
        view.key
      );
      const cx = this.screenX(view.x);
      const cy = this.screenY(view.y);

      for (const { dir, dx, dy } of GAME_DIRS) {
        const outcome = evaluateStep(view.cell, dir, view.playerId, selfOccupied, this.gateOpen);
        if (outcome.kind === 'blocked') continue;

        // Точка ровно на границе клеток: половина клетки от центра куба.
        const ax = cx + dx * cellPx * 0.5;
        const ay = cy + dy * cellPx * 0.5;
        const size = Math.max(6, cellPx * 0.105);
        // Шаг в барьер — не движение, а взаимодействие со стеклом.
        const interaction = outcome.kind === 'cross';

        // Кнопки погасшего куба гаснут вместе с ним — иначе мастер видит
        // яркие знаки вокруг тёмного куба.
        const arrowDim = clamp(view.dim, 0, 1);
        const arrowColor = this.mix(view.color, '#08090d', arrowDim * 0.7);
        const glow = 0.9 * (1 - 0.7 * arrowDim);
        const blur = 12 * (1 - 0.6 * arrowDim);

        ctx.save();
        ctx.translate(ax, ay);
        ctx.globalAlpha = breathe;

        if (interaction) {
          // Взаимодействие: тот же залитый стиль и то же место на линии, но
          // вместо стрелки — «?». Кегль в полтора раза крупнее стрелки, чтобы
          // знак читался как отдельная кнопка, а не как мелкая точка.
          const fontPx = Math.max(13, cellPx * 0.23);
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.font = `700 ${fontPx}px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif`;
          const mark = ctx.createLinearGradient(0, -fontPx * 0.5, 0, fontPx * 0.5);
          mark.addColorStop(0, this.mix(arrowColor, '#ffffff', 0.3 * (1 - 0.7 * arrowDim)));
          mark.addColorStop(1, this.mix(arrowColor, '#000000', 0.18));
          ctx.fillStyle = mark;
          ctx.shadowColor = this.withAlpha(arrowColor, glow);
          ctx.shadowBlur = blur;
          ctx.fillText('?', 0, fontPx * 0.06);
          // Тонкий глиф сам по себе легче треугольника — подталкиваем контуром.
          ctx.lineWidth = Math.max(1, fontPx * 0.055);
          ctx.strokeStyle = mark;
          ctx.strokeText('?', 0, fontPx * 0.06);
        } else {
          ctx.rotate(dx === 1 ? Math.PI / 2 : dx === -1 ? -Math.PI / 2 : dy === 1 ? Math.PI : 0);
          // Чуть наружу от линии: остриё не упирается в сам куб.
          ctx.translate(0, -size * 0.22);

          // Залитый треугольник в цвете куба — остриё наружу, к следующей клетке.
          ctx.beginPath();
          ctx.moveTo(0, -size * 1.05);
          ctx.lineTo(-size * 0.82, size * 0.52);
          ctx.lineTo(size * 0.82, size * 0.52);
          ctx.closePath();
          const body = ctx.createLinearGradient(0, -size, 0, size * 0.6);
          body.addColorStop(0, this.mix(arrowColor, '#ffffff', 0.3 * (1 - 0.7 * arrowDim)));
          body.addColorStop(1, this.mix(arrowColor, '#000000', 0.18));
          ctx.fillStyle = body;
          ctx.shadowColor = this.withAlpha(arrowColor, glow);
          ctx.shadowBlur = blur;
          ctx.fill();

          // Тёмная кромка: цвет остаётся цветом, а не белым пятном в свечении.
          ctx.shadowBlur = 0;
          ctx.globalAlpha = 0.4 * breathe;
          ctx.lineWidth = 1;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = this.mix(arrowColor, '#000000', 0.6);
          ctx.stroke();
        }
        ctx.restore();

        this.arrowHits.push({
          dir,
          playerId: view.playerId,
          x: ax,
          y: ay,
          radius: Math.max(interaction ? 24 : 20, cellPx * (interaction ? 0.22 : 0.2)),
          interaction,
        });
      }
    }
  }

  // -------------------------------------------------------------------- utils

  private withAlpha(hex: string, alpha: number): string {
    const { r, g, b } = this.parseHex(hex);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  private mix(hex: string, target: string, ratio: number): string {
    const a = this.parseHex(hex);
    const b = this.parseHex(target);
    const clampRatio = clamp(ratio, 0, 1);
    const r = Math.round(a.r + (b.r - a.r) * clampRatio);
    const g = Math.round(a.g + (b.g - a.g) * clampRatio);
    const bl = Math.round(a.b + (b.b - a.b) * clampRatio);
    return `rgb(${r}, ${g}, ${bl})`;
  }

  /**
   * Разбирает и `#rrggbb`, и результат `mix()` (`rgb(r, g, b)`): цвета после
   * смешивания снова попадают в `withAlpha`/`mix`, и без этого они тихо
   * превращались в мусор.
   */
  private parseHex(hex: string): { r: number; g: number; b: number } {
    const raw = hex.trim();
    const fn = raw.match(/^rgba?\(([^)]+)\)$/i);
    if (fn) {
      const [r = 0, g = 0, b = 0] = fn[1].split(',').map((part) => Number.parseFloat(part.trim()));
      return {
        r: Number.isFinite(r) ? clamp(r, 0, 255) : 0,
        g: Number.isFinite(g) ? clamp(g, 0, 255) : 0,
        b: Number.isFinite(b) ? clamp(b, 0, 255) : 0,
      };
    }
    const cleaned = raw.replace('#', '');
    if (cleaned.length === 3) {
      return {
        r: parseInt(cleaned[0] + cleaned[0], 16) || 0,
        g: parseInt(cleaned[1] + cleaned[1], 16) || 0,
        b: parseInt(cleaned[2] + cleaned[2], 16) || 0,
      };
    }
    if (cleaned.length >= 6) {
      return {
        r: parseInt(cleaned.slice(0, 2), 16) || 0,
        g: parseInt(cleaned.slice(2, 4), 16) || 0,
        b: parseInt(cleaned.slice(4, 6), 16) || 0,
      };
    }
    return { r: 255, g: 255, b: 255 };
  }
}
