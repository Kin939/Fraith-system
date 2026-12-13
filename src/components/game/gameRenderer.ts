import {
  GAME_BARRIER_X,
  GAME_BRIDGE_YS,
  GAME_BRIDGE_X,
  GAME_CHAT_MS,
  GAME_DIRS,
  GAME_ENTITY_BEAM_MS,
  GAME_ENTITY_BOB,
  GAME_ENTITY_BOB_MS,
  GAME_ENTITY_CENTER,
  GAME_ENTITY_DEATH_SPEED,
  GAME_ENTITY_TRIGGER_CELL,
  GAME_ENTITY_TYPE_MS,
  GAME_ENTITY_WAVE_MS,
  GAME_GATE_CELL,
  GAME_LOCK_BARRIER_X,
  GAME_LOCK_PAD_CELL,
  GAME_LOCK_PAD_HEIGHT,
  GAME_PLATE_IDS,
  GAME_PLATES,
  GAME_PLAYER_IDS,
  GAME_RADIO_CELL,
  GAME_ROOM_B_X,
  GAME_ROOM_C,
  GAME_ROOM_SIZE,
  GAME_SPAWNS,
  GAME_STEP_COOLDOWN_MS,
  GAME_TV_CENTER,
  GAME_TV_GLITCH_MS,
  GAME_TV_RECT,
  GAME_TV_SYLLABLE_CHARS,
  GAME_TV_TYPE_MS,
  GAME_TV_WAKE_MS,
  GAME_VISION_DEATH_HOLD_MS,
  GAME_VISION_RADIUS,
  GAME_WORLD,
  cellCenter,
  clampTvPoint,
  cubeKeyOf,
  evaluateStep,
  evaluateTeleport,
  gameCellKey,
  isBridgeCell,
  isCorridorCell,
  isFloorCell,
  isGateOpen,
  isLockCorridorCell,
  isNearLockPad,
  isNearRadio,
  isRadioCell,
  isRoomCCell,
  makeOccupancyCheck,
  plateAt,
  readyProgress,
  tvPointAt,
  visionFrom,
  visionFromPoint,
  visionPolygonFrom,
  visionPolygonFromPoint,
  type GameCell,
  type GameCubeId,
  type GameDir,
  type GamePlayerId,
  type GameTvPoint,
} from '../../lib/gameMap';
import type {
  GameChatEntry,
  GameEntityState,
  GameLockState,
  GamePlayerState,
  GameRadioState,
  GameShatterPayload,
  GameTextRun,
  GameTvEmotion,
  GameTvMessage,
  GameTeleportPayload,
  GameTvPhase,
  GameTvState,
} from '../../lib/gameProtocol';
import {
  GAME_RADIO_CHANNELS,
  GAME_MORSE_UNIT_MS,
  morseLampOn,
  morseSignalIndexAt,
  radioSignalAt,
  radioTransmissionMs,
  type MorseTone,
} from '../../lib/morse';
import { drawEntitySketch } from './entitySketch';
import { drawTelevision } from './tvView';
import {
  boltTree,
  clamp01,
  drawSparks,
  impactEnvelope,
  pointGlow,
  ribbon,
  spawnSparks,
  stepSparks,
  strokeBolt,
  type Spark,
  type VfxPoint,
} from './vfx';

/**
 * Морды телевизора — картинки из `public/tv`. Приложение пусть подставит свою
 * фабрику заранее, если хочет отрисовать телевизор до загрузки спрайтов.
 */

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

/** Сколько живёт электричество вселения. */
const POSSESSION_MS = 1100;
/**
 * Размер кубика в клетках (`size = cell * 0.666`). Эффект вселения всегда
 * берёт размер у самого предмета, поэтому у телевизора он свой — широкий.
 */
const POSSESSION_CUBE_SIZE = { w: 0.666, h: 0.666 };
/** Прыжок тока между предметами: сколько он живёт и сколько помним «прошлый». */
const POSSESSION_LINK_MS = 560;
const POSSESSION_LINK_GRACE_MS = 900;

export interface GameRendererOptions {
  canvas: HTMLCanvasElement;
  isDm: boolean;
  selfPlayerId: GamePlayerId | null;
  /** Игрок шагает своим кубом; мастер — любым (второй аргумент). */
  onMove: (dir: GameDir, playerId?: GameCubeId) => void;
  /** Мастер кликнул по корпусу телевизора — берёт его под контроль. */
  onTvClick?: () => void;
  /** Мастер кликнул по кубику игрока — выбрать его для действий. */
  onCubeClick?: (playerId: GameCubeId) => void;
  /** Мастер в режиме телепорта кликнул по допустимой клетке. */
  onTeleportTarget?: (cell: GameCell) => void;
  /** Клик мимо допустимой клетки (или Esc) — выйти из режима телепорта. */
  onTeleportCancel?: () => void;
  /**
   * Мастер выбрал точку для телевизора: корпус летит туда две секунды.
   * Точка — любая на карте, не клетка.
   */
  onTvMoveTarget?: (point: GameTvPoint) => void;
  /** Клик мимо карты (или Esc) — выйти из режима перелёта. */
  onTvMoveCancel?: () => void;
  /** Куда смотрит мастер: нормированный вектор от центра корпуса (для сервера). */
  onTvLook?: (x: number, y: number) => void;
  /** Очередная буква голоса телевизора — озвучка у всех, кто видит экран. */
  onTvBeep?: (index: number, emotion: GameTvEmotion) => void;
  /** Очередной сигнал морзянки на лампочке радио: точка или тире. */
  onRadioSignal?: (index: number, tone: MorseTone) => void;
  /** Очередная буква реплики сущности в пустоте — грубый машинный голос. */
  onEntityBeep?: (index: number) => void;
  /** Мастер кликнул по панели замка на карте: журнал нажатий справа. */
  onLockClick?: () => void;
  /** Мастер кликнул по корпусу радио на карте: только посмотреть, за себя. */
  onRadioClick?: () => void;
  /** Клик по «?» у мебели: открыть интерфейс без шага, за конкретный кубик. */
  onInteract?: (what: 'radio' | 'lock', playerId: GameCubeId) => void;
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

/**
 * Пылинка пустоты. Живёт в нормализованных координатах экрана: камера
 * сдвинулась — пыль плывёт с небольшим параллаксом, поэтому поле не выглядит
 * наклейкой поверх картинки.
 */
/** Сколько глаз держится открытым: секунда, как и просили. */
const EYE_OPEN_MS = 1_000;
/** Промежуток между раскрытиями: глаза идут непрерывно, но не разом. */
const EYE_GAP_MIN_MS = 200;
const EYE_GAP_MAX_MS = 520;
/** Больше этого числа глаз одновременно не держим: кадр не резиновый. */
const EYE_MAX_OPEN = 8;
/**
 * Запас в пикселях, с которым глаз рождается: центр обязан быть в пустоте так,
 * чтобы габарит целиком остался вне пола и стен. Иначе половина ромба лежала бы
 * на стене, и глаз читался бы наклейкой поверх карты.
 */
const EYE_BIRTH_RADIUS = 14;

interface VoidMote {
  nx: number;
  ny: number;
  /** Дрейф в долях экрана за секунду. */
  vx: number;
  vy: number;
  /** Радиус в пикселях. */
  size: number;
  alpha: number;
  phase: number;
  twinkle: number;
  /** Пока глаз занял пылинку, она не рисуется: с `hiddenFrom` по `hiddenUntil`. */
  hiddenFrom: number;
  hiddenUntil: number;
}

/** Глаз: та же пылинка, но на секунду раскрывшаяся в глаз на картинке. */
interface VoidEye {
  nx: number;
  ny: number;
  radius: number;
  startedAt: number;
  seed: number;
  alpha: number;
  /** Наклон ромба: по нему же пересчитывается взгляд в координаты глаза. */
  rot: number;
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
  /** Высота пластины относительно ширины: осколок стекла, а не квадрат. */
  aspect: number;
  color: string;
  rot: number;
  vr: number;
  /** Горячий осколок: белая кромка и хроматический сдвиг в первые кадры. */
  hot: boolean;
}

/**
 * Смерть кубика о барьер — клиентский спектакль из трёх тактов:
 *  1. куб плавно въезжает в стекло (DEATH_ENTER_MS);
 *  2. в точке касания он рассыпается осколками и вспышкой;
 *  3. маленький вращающийся куб с кометным хвостом летит дугой к спавну.
 * Полёт сервер уже отработал — здесь только представление.
 */
/** Общая форма «кометы»: маленький куб летит дугой от точки `at` к `respawn`. */
interface CometPath {
  color: string;
  startedAt: number;
  at: { x: number; y: number };
  respawn: { x: number; y: number };
}

interface DeathAnim extends CometPath {
  key: string;
  /**
   * `barrier` — кубик въезжает в стекло; `lightning` — мастер убил его
   * разрядом на месте, и кубик стоит, пока в него бьёт ток; `laser` — сжёг
   * глаз сущности: кубик стоит, пока в него летит луч из глаза (никаких
   * молний сверху), и вся сцена идёт вдвое медленнее.
   */
  kind: 'barrier' | 'lightning' | 'laser';
  /** Множитель длительности: у лазера — вдвое медленнее барьера. */
  speed: number;
  /** Последний «такт» искр вдоль полёта — чтобы не сыпать по каждой кадре. */
  sparkSlice?: number;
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

/** Перенос кубика мастером: маленький куб летит с хвостом — как возврат после смерти. */
interface FlightAnim extends CometPath {
  key: string;
  landed: boolean;
  /** Последний «такт» искр вдоль полёта. */
  sparkSlice?: number;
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

/**
 * «?» у мебели — не стрелка, а кнопка, ровно как «?» вместо стрелки у барьера.
 * Стоит на линии между клетками: сбоку от радио (кубик в той же строке) или
 * сверху над кубиком (под радио и при подходе наискосок); у панели замка —
 * только сверху. Клик по нему открывает интерфейс, кубик остаётся на месте.
 */
interface FurnitureMark {
  what: 'radio' | 'lock';
  playerId: GameCubeId;
  /** С какой стороны куба знак: в эту сторону шага нет, а нажатие — нажимает. */
  dir: GameDir;
  x: number;
  y: number;
  radius: number;
}

const BARRIER_ZONE = 280;

/* Такты смерти кубика о барьер. */
const DEATH_ENTER_MS = 360;
const DEATH_GAP_MS = 90;
const DEATH_COMET_MS = 820;
const DEATH_TOTAL_MS = DEATH_ENTER_MS + DEATH_GAP_MS + DEATH_COMET_MS;
/**
 * Сколько хвост кометы втягивается в куб после прилёта. Иначе хвост просто
 * исчезает вместе с кометой, и прилёт читается обрывом.
 */
const COMET_ABSORB_MS = 210;
const DEATH_TEXT_MS = 3100;
/** Сколько строка телевизора вылетает из-за корпуса и встаёт на место (мс). */
const TV_LINE_FLY_MS = 280;
/** Предельный наклон строки: у каждой свой, поэтому блок идёт веером. */
const TV_LINE_TILT_MAX = 0.11;
/** Перенос мастером: короткий разбег, полёт и приземление. */
const FLIGHT_MS = 620;
/** Разряд молнии мастера живёт столько же, сколько вход кубика в барьер. */
const LIGHTNING_MS = 460;
/** Сколько луч сущности догорает после того, как широкая волна дошла. */
const LASER_AFTERGLOW_MS = 620;
/** Сколько вспышка царапин в кубике втягивается в него после удара. */
const LASER_BURST_MS = 360;
/**
 * Штрихи луча «кипят»: рисунок пересобирается четырнадцать раз в секунду, как
 * у сущности и глаз телевизора. Кольца и заливок здесь нет вовсе — только
 * дрожащие линии от руки.
 */
const LASER_BOIL_MS = 70;
/** Сколько белых нитей в стволе луча и сколько искр-царапин вдоль него. */
const LASER_THREADS = 3;
const LASER_CRACKLES = 5;
/** Пучок царапин на переднем крае волны и в точке попадания. */
const LASER_CREST_SCRATCHES = 7;
const LASER_BURST_SCRATCHES = 9;

/**
 * Псевдослучайное число по семени: в пределах одного такта «кипения» штрих
 * дрожит одинаково, а на следующем такте — уже по-другому.
 */
const strokeNoise = (seed: number): number => {
  let x = (seed | 0) || 0x9e3779b9;
  x ^= x << 13;
  x >>>= 0;
  x ^= x >>> 17;
  x ^= x << 5;
  x >>>= 0;
  return x / 4_294_967_296;
};

/**
 * Момент, когда кубик исчезает: у барьера он доезжает до стекла за
 * `DEATH_ENTER_MS`, у разряда — вспыхивает раньше, как только бьёт ток.
 */
const deathBurstAt = (death: { kind: 'barrier' | 'lightning' | 'laser' }): number => {
  if (death.kind === 'lightning') return LIGHTNING_MS * 0.45;
  // Волна уже дошла до кубика: он вспыхивает сразу, в середине догорания.
  if (death.kind === 'laser') return LASER_AFTERGLOW_MS * 0.45;
  return DEATH_ENTER_MS;
};
/** Длительность смерти со всеми её тактами: у лазера всё вдвое медленнее. */
const deathTotal = (death: { speed?: number }): number => DEATH_TOTAL_MS * (death.speed ?? 1);
/** Надпись печатается по букве: шаг между буквами. */
const DEATH_TYPE_MS = 46;
/** Две строки: в пустоте над коридором помещается только узкий столбец. */
const DEATH_TEXT_LINES = ['Доступ', 'заблокирован'];
/**
 * Гарнитура «рукописного» текста: реплики сущности и телевизора, надпись на
 * стекле. Neucha — рукописная кириллическая гарнитура, которая уже лежит в
 * бандле для доски (`src/lib/boardFonts.ts`), поэтому новых файлов не
 * прибавляется, а буквы перестают быть гладкими и типографскими.
 */
const NPC_FONT = '"Neucha", "Inter", system-ui, sans-serif';
/** Neucha рисует буквы мельче Inter — кегль компенсируем, иначе текст «сыплется». */
const NPC_FONT_SCALE = 1.12;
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
  private readonly onCubeClick?: (playerId: GameCubeId) => void;
  private readonly onTeleportTarget?: (cell: GameCell) => void;
  private readonly onTeleportCancel?: () => void;
  private readonly onTvMoveTarget?: (point: GameTvPoint) => void;
  private readonly onTvMoveCancel?: () => void;
  private readonly onTvLook?: (x: number, y: number) => void;
  private readonly onTvBeep?: (index: number, emotion: GameTvEmotion) => void;
  private readonly onRadioSignal?: (index: number, tone: MorseTone) => void;
  private readonly onEntityBeep?: (index: number) => void;
  // Оба — только мастеру и только на просмотр: корпус мебели не кнопка.
  private readonly onLockClick?: () => void;

  private readonly onRadioClick?: () => void;

  private readonly onInteract?: (what: 'radio' | 'lock', playerId: GameCubeId) => void;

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
  /**
   * Электричество вселения: вспышки вокруг предмета, в который вошёл мастер.
   * `size` — размер самого предмета в клетках: эффект копирует его, поэтому
   * кубик и телевизор получают разные полотна.
   */
  private possessions: Array<{
    x: number;
    y: number;
    color: string;
    size: { w: number; h: number };
    startedAt: number;
    seed: number;
    /** Последний «такт» искр вокруг предмета. */
    sparkSlice?: number;
  }> = [];
  /** Прыжок тока от предмета к предмету при переключении без отпускания. */
  private possessionLinks: Array<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    color: string;
    startedAt: number;
    seed: number;
  }> = [];
  /** Предмет, в котором сейчас мастер: от него считается прыжок тока. */
  private possessionOwner: { x: number; y: number; color: string; active: boolean; changedAt: number } | null = null;
  /** Полотно разряда: маленький квадрат под эффект, собирается аддитивно. */
  private possessionCanvas: HTMLCanvasElement | null = null;
  /** Кубик игрока, который мастер выбрал для действий (панель справа). */
  private selectedCube: GameCubeId | null = null;
  /**
   * Кубик, глазами которого смотрит мастер: камера и обзор берутся у него.
   * `null` — мастер-наблюдатель, который видит всю карту.
   */
  private perspectiveCube: GameCubeId | null = null;
  /** Пыль пустоты: мелкие белые точки в чёрном поле вокруг комнаты. */
  private motes: VoidMote[] = [];
  private motesAnchor = { x: 0, y: 0 };
  private motesCount = 0;
  /**
   * Глаза, в которые на секунду превращается пыль. Только у мастера — и когда
   * он наблюдатель, и когда смотрит из кубика игрока.
   */
  private eyes: VoidEye[] = [];
  private nextEyesAt = 0;
  /** Режим телепорта: подсвечены клетки, куда можно перенести выбранный куб. */
  private teleportMode = false;
  /** Клетка под курсором в режиме телепорта — подсвечивается ярче. */
  private hoverCell: GameCell | null = null;
  /** Режим перелёта телевизора: мастер выбирает точку на карте, а не клетку. */
  private tvMoveMode = false;
  /** Точка под курсором в режиме перелёта (мировые координаты). */
  private tvMoveHover: GameTvPoint | null = null;
  /** Полёты кометой: перенос мастером (маленький куб с хвостом). */
  private flights: FlightAnim[] = [];
  /** Открыт ли барьер (по плитам) и насколько он уже проявился: 1 — закрыт. */
  private gateOpen = false;
  private gateFade = 1;
  /** Насколько продавлена каждая плита, 0…1 — плавно догоняет состояние. */
  private plateLevel: Record<string, number> = { a1: 0, a2: 0, b1: 0 };
  /** Когда и на какой высоте кубик коснулся стекла — для разряда. */
  /**
   * След удара по стеклу. Второй барьер тоже стекло, и раньше удар по нему
   * красил красным первый — поэтому помним, какой именно барьер пробили.
   */
  private barrierTouchedAt = -1e9;
  private barrierTouchY = 2.5;
  private barrierTouchWhich: 'gate' | 'lock' = 'gate';
  /** Положение стрелки настройки на ручке радио: плавно догоняет канал. */
  /** Плавно едущий указатель шкалы радио в каналах, а не в пикселях. */
  private radioChannelShown = 0;
  private flash = 0;
  /** Искры мира: живут в координатах клеток, рисуются штрихами по скорости. */
  private sparks: Spark[] = [];
  /** Точечная вспышка в мире (удар молнии, приземление кометы). */
  private bursts: Array<{ x: number; y: number; color: string; radius: number; startedAt: number; life: number }> = [];
  /** Засветка всего кадра: один кадр удара, без мигания. */
  private exposure = 0;
  /** Тряска камеры: короткий толчок в сторону удара, а не вечная дрожь. */
  private shake = { amp: 0, dirX: 0, dirY: 0 };
  private arrowHits: ArrowHit[] = [];
  /** «?» поверх мебели: рисуются последними и ловят клик раньше стрелок. */
  private furnitureMarks: FurnitureMark[] = [];
  private pointerDown: { x: number; y: number; cameraX: number; cameraY: number } | null = null;
  private dragging = false;

  private barrierCanvas: HTMLCanvasElement | null = null;
  /** Второй барьер рисуется в свой слой: у каждого своя плоскость и свой фейд. */
  private barrierCanvas2: HTMLCanvasElement | null = null;

  // ------------------------------------------------------------- телевизор и обзор
  /** Состояние телевизора с сервера; `null` — игрок не в той комнате. */
  private tv: GameTvState | null = null;

  /** Радио, замок и сущность: приходят снапшотом, как телевизор. */
  private radio: GameRadioState | null = null;
  private lock: GameLockState | null = null;
  private entity: GameEntityState | null = null;
  /** Второй барьер: 1 — стоит, 0 — открыт кодом. Гаснет плавно, как первый. */
  private lockFade = 1;
  /**
   * Интерфейс радио открыт у этого клиента. Тогда морзянку ему видно нельзя:
   * лампочка на карте не мигает, даже если карта просвечивает сквозь затемнение.
   */
  private radioFocused = false;
  /** Сколько сигналов морзянки уже озвучено — чтобы писк шёл ровно по лампочке. */
  private radioBeeped = { session: 0, count: 0 };
  /** Сколько букв реплики сущности уже озвучено. */
  private entityBeeped = { id: -1, count: 0 };
  /** Панель замка под курсором мастера — подсвечиваем и разрешаем клик. */
  private lockPadHover = false;
  private lockPadCanvas: HTMLCanvasElement | null = null;
  /** Взгляд глаз: плавно догоняет серверный, чтобы движение было живым. */
  private tvLook = { x: 0, y: 0 };
  /** 0 — спит (шум), 1 — проснулся. */
  private tvAwake = 0;
  /** Телевизор печатает реплику: зрачок в это время пульсирует. */
  private tvSpeaking = false;
  /** Взгляд, который сейчас показываем, — по его смене включаются помехи. */
  private tvEmotion: GameTvEmotion = 'neutral';
  /** Когда сменили взгляд (performance.now), — от этого живут помехи. */
  private tvEmotionAt = -1e9;
  /** Помехи 0…1: сразу после смены взгляда — единица, через полсекунды — ноль. */
  private tvGlitch = 0;
  /** Фаза и прогресс перехода — от них считается, насколько экран проснулся. */
  private tvPhase: GameTvPhase = 'off';
  private tvProgress = 0;
  /** Дрожь текста у злого взгляда. */
  private tvFury = 0;
  /** 0…1: текст идёт волной и мелко трясётся — у немигающего взгляда. */
  private tvStare = 0;
  private tvHover = false;
  private tvLookSentAt = 0;
  /** Сколько букв последнего сообщения уже «прозвучало» — для озвучки. */
  private tvBeeped = { id: -1, count: 0 };
  private chats: ChatView[] = [];

  /**
   * Клетки в обзоре игрока прямо сейчас (у мастера пусто — он видит всё).
   * Памяти о пройденном больше нет: туман заменён на зрение куба — видно
   * ровно то, что попадает в круг радиусом десять клеток и не закрыто стеной.
   */
  private visibleCells = new Set<string>();
  private fogKey = '';
  /** Круг света игрока в мировых координатах: стены дают тени. */
  private visionPolygon: Array<{ x: number; y: number }> = [];
  /** Центр круга света — от него свет гаснет к краю. */
  private visionCenter = { x: 0, y: 0 };

  private resizeObserver: ResizeObserver | null = null;
  /** Маска обзора в низком разрешении: растягивается — значит, края мягкие. */
  private fogCanvas: HTMLCanvasElement | null = null;
  /** Готовый размытый слой маски: пересобирается только при смене кадра. */
  private fogLayerCanvas: HTMLCanvasElement | null = null;
  /** Подпись кадра обзора (камера, зрение, размер): пока та же — не считаем. */
  private fogSignature = '';
  /** Плитка пола: один градиент на размер клетки вместо градиента на клетку. */
  private floorTileCanvas: HTMLCanvasElement | null = null;
  private floorTilePx = 0;

  constructor(options: GameRendererOptions) {
    this.canvas = options.canvas;
    const ctx = this.canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D недоступен');
    this.ctx = ctx;
    this.isDm = options.isDm;
    this.selfPlayerId = options.selfPlayerId;
    this.onMove = options.onMove;
    this.onTvClick = options.onTvClick;
    this.onCubeClick = options.onCubeClick;
    this.onTeleportTarget = options.onTeleportTarget;
    this.onTeleportCancel = options.onTeleportCancel;
    this.onTvMoveTarget = options.onTvMoveTarget;
    this.onTvMoveCancel = options.onTvMoveCancel;
    this.onTvLook = options.onTvLook;
    this.onTvBeep = options.onTvBeep;
    this.onRadioSignal = options.onRadioSignal;
    this.onEntityBeep = options.onEntityBeep;
    this.onLockClick = options.onLockClick;
    this.onRadioClick = options.onRadioClick;
    this.onInteract = options.onInteract;
  }

  // ----------------------------------------------------------------- lifecycle

  start(): void {
    if (this.running) return;
    this.running = true;
    // Морда телевизора грузится сразу при входе в комнату, а не в момент
    // пробуждения: иначе глаза и рот «дорисовываются» на глазах.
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
        // Материализация: куб «собирается» из света — короткие искры по
        // будущим углам и мягкая вспышка в клетке.
        {
          const cellPx = this.cell * this.zoom;
          const half = cellPx * 0.3;
          for (const [dx, dy] of [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ] as const) {
            spawnSparks(this.sparks, {
              x: target.x + (dx * half) / cellPx,
              y: target.y + (dy * half) / cellPx,
              color: player.color,
              count: 2,
              speed: 1.4,
              life: 0.3,
              size: 0.024,
              seed: player.playerId * 17 + dx * 3 + dy,
              gravity: 0.3,
            });
          }
        }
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
          dim: player.online && player.present !== false ? 0 : 1,
          appearAt: performance.now(),
        });
        continue;
      }

      existing.color = player.color;
      existing.cell = player.cell;
      existing.readyAt = player.readyAt;
      existing.online = player.online;
      existing.present = player.present !== false;
      existing.targetX = target.x;
      existing.targetY = target.y;

      // Пока идёт анимация смерти, позицию куба ведёт она сама.
      const death = this.deaths.get(player.key);
      if (death && performance.now() - death.startedAt < deathTotal(death)) continue;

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
    // Точка берётся у самого корпуса: он мог улететь в другой конец карты.
    const center = this.tvAnchor();
    if (state && (state.phase === 'sleeping' || state.phase === 'off')) {
      this.releasePossessionOwner(center.x, center.y);
    }
    if (state && previous !== 'waking' && state.phase === 'waking') {
      this.spawnPossession(center.x, center.y, '#cfd9e8', {
        w: GAME_TV_RECT.w,
        h: GAME_TV_RECT.h,
      });
    }
  }

  /**
   * Радио: открыт ли интерфейс и кто за ним сидит. Новая сессия начинается с
   * чистого счётчика — иначе морзянка продолжала бы считать от прошлой.
   */
  /** Открыт ли интерфейс радио у этого клиента: гасит морзянку на карте. */
  setRadioFocus(open: boolean): void {
    this.radioFocused = open;
  }

  /**
   * Горит ли лампочка морзянки прямо сейчас.
   *
   * Морзянкой на карте мигает **только она**: экран радио больше не дёргается
   * вместе с передачей. Тому, кто сидит в интерфейсе, лампочка не мигает
   * вовсе — иначе он читал бы передачу прямо из-под панели.
   */
  radioLampOn(): boolean {
    const radio = this.radio;
    if (!radio || !radio.active || this.radioFocused) return false;
    return morseLampOn(this.radioPhase());
  }

  setRadio(state: GameRadioState | null): void {
    this.radio = state;
    if (!state || !state.active || state.startedAt !== this.radioBeeped.session) {
      this.radioBeeped = { session: state?.startedAt ?? 0, count: 0 };
    }
  }

  /** Кодовый замок: решён ли код и что уже нажал игрок. */
  setLock(state: GameLockState | null): void {
    this.lock = state;
  }

  /** Сущность в пустоте: её реплика и луч. */
  setEntity(state: GameEntityState | null): void {
    this.entity = state;
  }

  /** Экранная рамка панели замка — она висит над клеткой-подставкой. */
  lockPadRect(): { x: number; y: number; w: number; h: number } {
    const cellPx = this.cell * this.zoom;
    const inset = cellPx * 0.04;
    return {
      x: this.screenX(GAME_LOCK_PAD_CELL.x) + inset,
      y: this.screenY(GAME_LOCK_PAD_CELL.y - GAME_LOCK_PAD_HEIGHT) + inset,
      w: cellPx - inset * 2,
      h: cellPx * GAME_LOCK_PAD_HEIGHT - inset * 2,
    };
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

  // ------------------------------------------------------------------- обзор

  /**
   * Пересчёт обзора. У мастера маски нет вовсе, у игрока — круг радиусом
   * десять клеток по проходимым клеткам: стены и закрытые барьеры зрение не
   * пропускают. Памяти о пройденном нет — обзор живёт только здесь и сейчас.
   */
  private updateFog(): void {
    const me = this.visionView();
    // Открытые ворота открывают и обзор: видно узкий проход, а за ним коридор.
    const gate = this.gateOpen;
    const lock = Boolean(this.lock?.solved);
    if (this.isDm && this.perspectiveCube === null) {
      if (this.fogKey !== 'dm') {
        this.fogKey = 'dm';
        this.visibleCells = new Set();
        this.visionPolygon = [];
      }
      return;
    }
    const key = me ? `${me.playerId}:${me.cell.x}:${me.cell.y}:${gate ? 1 : 0}:${lock ? 1 : 0}` : '';
    // Своего кубика в снапшоте ещё нет (первый кадр, переподключение): зрение
    // не сбрасываем — иначе маска гаснет целиком и на кадр открывает всю карту.
    if (!me) return;

    // Кубик погиб — обзор ещё полторы секунды стоит там, где его настигли, и
    // только потом возвращается к кубу на точке возрождения. Без этого экран
    // чернел целиком, и кометы из чёрной комнаты не было видно.
    const death = this.visionDeath();
    const deathKey = death
      ? `d:${death.key}:${death.at.x.toFixed(2)}:${death.at.y.toFixed(2)}:${gate ? 1 : 0}:${lock ? 1 : 0}`
      : '';
    const nextKey = deathKey || key;
    if (nextKey === this.fogKey) return;
    this.fogKey = nextKey;

    if (death) {
      this.visibleCells = visionFromPoint(death.at, GAME_VISION_RADIUS, gate, lock);
      this.visionPolygon = visionPolygonFromPoint(death.at, GAME_VISION_RADIUS, gate, lock);
      this.visionCenter = { x: death.at.x, y: death.at.y };
    } else {
      this.visibleCells = visionFrom(me.cell, GAME_VISION_RADIUS, gate, lock);
      this.visionPolygon = visionPolygonFrom(me.cell, GAME_VISION_RADIUS, gate, lock);
      this.visionCenter = { x: me.cell.x + 0.5, y: me.cell.y + 0.5 };
    }
  }

  /**
   * Туман — мягкая маска поверх мира. Дырка в ней — круг света игрока
   * многоугольником: стены и закрытый барьер отбрасывают из него тень, а к
   * краю радиуса свет гаснет. Маска считается в низком разрешении и
   * растягивается с размытием, поэтому границ клеток не видно.
   */
  private drawFog(): void {
    // Мастер-наблюдатель видит всю карту; но если он смотрит глазами кубика,
    // маска обзора — его собственная, как у игрока.
    if (this.visionCubeId() === null) return;
    // Никаких «нечего рисовать — пропустим кадр»: раньше маска исчезала на
    // первом кадре (и при переподключении), и карта на миг открывалась целиком.
    // Маска рисуется всегда: нет света — значит темнота.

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
    // Смерть своего кубика светит сквозь маску: пока идёт её анимация, подпись
    // меняется вместе с фазой, иначе свет «застыл» бы на первом кадре.
    const deathLight = this.visionDeath();
    const deathPhase = deathLight ? Math.round((performance.now() - deathLight.startedAt) / 40) : -1;
    const signature = `${fw}x${fh}|${camX}|${camY}|${this.zoom.toFixed(3)}|${this.fogKey}|${this.gateOpen ? 1 : 0}|${this.lock?.solved ? 1 : 0}|${this.dpr}|${deathPhase}`;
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

    // Свет смерти: пока свой кубик рассыпается и летит кометой, вокруг точки
    // смерти и точки возрождения маска расступается — иначе комету не видно.
    this.punchDeathLights(fctx, scale);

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

  /** Смерть своего кубика, пока идёт её анимация (null — её нет). */
  private selfDeath(): DeathAnim | null {
    if (this.selfPlayerId === null) return null;
    const death = this.deaths.get(cubeKeyOf(this.selfPlayerId));
    if (!death) return null;
    const t = performance.now() - death.startedAt;
    return t >= 0 && t <= deathTotal(death) + COMET_ABSORB_MS ? death : null;
  }

  /**
   * Свет смерти: два пятна в маске обзора — там, где кубик погиб, и там, где
   * он встанет снова. Комета летит между ними, и раньше половина пути шла по
   * сплошной черноте.
   */
  private punchDeathLights(fctx: CanvasRenderingContext2D, scale: number): void {
    const death = this.visionDeath();
    if (!death) return;
    const t = performance.now() - death.startedAt;
    const total = deathTotal(death) + COMET_ABSORB_MS;
    // Свет не вспыхивает и не гаснет рывком: вход за 200 мс, выход к концу.
    const strength = Math.min(1, t / 200) * clamp01((total - t) / 700);
    if (strength <= 0.01) return;

    const spot = (x: number, y: number, radiusCells: number, power: number) => {
      const px = this.screenX(x) * scale;
      const py = this.screenY(y) * scale;
      const radius = Math.max(2, radiusCells * this.cell * this.zoom * scale);
      const light = fctx.createRadialGradient(px, py, 0, px, py, radius);
      light.addColorStop(0, `rgba(0, 0, 0, ${power})`);
      light.addColorStop(0.55, `rgba(0, 0, 0, ${power * 0.82})`);
      light.addColorStop(1, 'rgba(0, 0, 0, 0)');
      fctx.fillStyle = light;
      fctx.beginPath();
      fctx.arc(px, py, radius, 0, Math.PI * 2);
      fctx.fill();
    };

    fctx.save();
    fctx.globalCompositeOperation = 'destination-out';
    // Вокруг самой смерти свет уже стоит полем зрения (см. updateFog); здесь
    // остаётся точка возрождения — она проявляется к началу полёта кометы,
    // чтобы прилёт было видно, а не только вылет.
    const cometStart = (DEATH_ENTER_MS + DEATH_GAP_MS) * (death.speed ?? 1);
    if (t > cometStart - 200) spot(death.respawn.x, death.respawn.y, 3.2, strength);
    fctx.restore();
  }

  /** 1 — клетка в обзоре куба прямо сейчас, 0 — её не видно (и не видно было). */
  private cellAlpha(x: number, y: number): number {
    if (this.visionCubeId() === null) return 1;
    return this.visibleCells.has(gameCellKey(x, y)) ? 1 : 0;
  }

  /**
   * Смерть, пока обзор стоит на её месте. Обзор держится полторы секунды после
   * удара, а дальше возвращается к кубу — за это время комета успевает
   * оторваться от стены, а игрок понимает, что произошло.
   */
  private visionDeath(): DeathAnim | null {
    const id = this.visionCubeId();
    if (id === null) return null;
    const death = this.deaths.get(cubeKeyOf(id));
    if (!death) return null;
    return performance.now() - death.startedAt < GAME_VISION_DEATH_HOLD_MS ? death : null;
  }

  // ------------------------------------------------------------ пыль пустоты

  /**
   * Пыль вокруг комнаты. Когда-то там не было ничего, и пустота выглядела
   * дырой в кадре; теперь в ней медленно и хаотично летят белые пылинки.
   * Живут они в координатах экрана: камера сдвинулась — пыль уезжает с
   * небольшим параллаксом, поэтому поле читается объёмным, а не наклейкой.
   */
  private ensureMotes(): void {
    const area = this.width * this.height;
    const target = Math.round(clamp(area / 24_000, 40, 150));
    if (this.motesCount === target && this.motes.length === this.motesCount) return;
    const motes: VoidMote[] = [];
    for (let i = 0; i < target; i += 1) {
      motes.push({
        nx: Math.random(),
        ny: Math.random(),
        // Хаос: направление любое, скорость и яркость у каждой свои.
        vx: (Math.random() - 0.5) * 0.026,
        vy: (Math.random() - 0.5) * 0.026,
        size: 0.7 + Math.random() * 1.9,
        alpha: 0.2 + Math.random() * 0.65,
        phase: Math.random() * Math.PI * 2,
        twinkle: 0.6 + Math.random() * 2.4,
        hiddenFrom: 0,
        hiddenUntil: 0,
      });
    }
    this.motes = motes;
    this.motesCount = target;
    this.motesAnchor = { x: this.camera.x, y: this.camera.y };
  }

  /** Дрейф пыли. Медленный и неровный: у каждой пылинки свой ход и своё мерцание. */
  private stepMotes(dt: number): void {
    this.ensureMotes();
    for (const mote of this.motes) {
      mote.nx += mote.vx * dt;
      mote.ny += mote.vy * dt;
      // Совсем немного «дыхания» — курс пылинки потихоньку меняется.
      mote.vx += (Math.random() - 0.5) * 0.0009;
      mote.vy += (Math.random() - 0.5) * 0.0009;
      mote.vx = clamp(mote.vx, -0.03, 0.03);
      mote.vy = clamp(mote.vy, -0.03, 0.03);
      if (mote.nx < 0) mote.nx += 1;
      if (mote.nx > 1) mote.nx -= 1;
      if (mote.ny < 0) mote.ny += 1;
      if (mote.ny > 1) mote.ny -= 1;
    }
  }

  /**
   * Раз в ~5 секунд случайная стая пыли превращается в глаза. Глаза
   * раскрываются на секунду и закрываются — и снова становятся пылью.
   * Только у мастера: наблюдателем он видит всю карту, а из кубика игрока —
   * ровно то же поле, и пустота должна жить в обоих режимах. Игроки смотрят из
   * кубика и в пустоту не заглядывают.
   */
  private maybeSpawnEyes(nowMs: number): void {
    // Мастер — всегда зритель пустоты: и наблюдателем, и когда смотрит из
    // кубика игрока. Раньше в перспективе куба глаза гасились, и пустота там
    // оставалась мёртвой.
    const observer = this.isDm;
    if (!observer) {
      if (this.eyes.length > 0) this.eyes = [];
      this.nextEyesAt = 0;
      return;
    }
    this.ensureMotes();
    // Погасшие глаза убираем сразу: их место в пыли уже свободно.
    this.eyes = this.eyes.filter((eye) => nowMs - eye.startedAt <= EYE_OPEN_MS);
    if (this.nextEyesAt === 0) {
      // Первый глаз ждёт недолго: пустота должна ожить почти сразу.
      this.nextEyesAt = nowMs + 300 + Math.random() * 500;
      return;
    }
    if (nowMs < this.nextEyesAt) return;
    // Интервала больше нет: глаза появляются непрерывно, каждый в свой
    // случайный момент — то гуще, то реже, но всегда.
    this.nextEyesAt = nowMs + EYE_GAP_MIN_MS + Math.random() * (EYE_GAP_MAX_MS - EYE_GAP_MIN_MS);
    if (this.eyes.length >= EYE_MAX_OPEN) return;

    const free = this.motes.filter(
      (mote) =>
        !(mote.hiddenFrom <= nowMs && mote.hiddenUntil > nowMs) && this.isVoidPoint(mote.nx, mote.ny)
    );
    if (free.length === 0) return;
    const mote = free[Math.floor(Math.random() * free.length)];
    mote.hiddenFrom = nowMs;
    mote.hiddenUntil = nowMs + EYE_OPEN_MS + 60;
    this.eyes.push({
      nx: mote.nx,
      ny: mote.ny,
      // Маленькие: точка пыли превращается в глаз, а не в блюдце.
      radius: 7 + Math.random() * 8,
      startedAt: nowMs,
      seed: Math.floor(Math.random() * 1_000_000),
      alpha: 0.55 + Math.random() * 0.45,
      rot: -0.055 + (Math.random() - 0.5) * 0.16,
    });
  }

  /** Параллакс пыли: насколько сдвинулась камера с момента, когда поле засеяли. */
  private moteParallax(): { x: number; y: number } {
    const px = this.cell * this.zoom;
    return {
      x: (this.camera.x - this.motesAnchor.x) * px * 0.24,
      y: (this.camera.y - this.motesAnchor.y) * px * 0.24,
    };
  }

  /** Точка экрана, куда сейчас легла пылинка с координатами `nx, ny`. */
  private motePoint(nx: number, ny: number, par: { x: number; y: number }): { x: number; y: number } {
    const w = Math.max(1, this.width);
    const h = Math.max(1, this.height);
    return {
      x: (((nx * w - par.x) % w) + w) % w,
      y: (((ny * h - par.y) % h) + h) % h,
    };
  }

  /**
   * Насколько точка экрана «в пустоте»: 1 — чистый космос, 0 — карта и её
   * предметы. Гаснет плавно за полклетки, поэтому глаз не прыгает с карты, а
   * истаивает у самой стены. Радиус глаза вычитается из расстояния: габарит
   * остаётся в пустоте целиком, а не налезает на стену наполовину.
   *
   * Раньше это проверялось только при рождении глаза и без параллакса, поэтому
   * стоило мастеру двинуть камеру — и глаза уезжали на комнату, поверх пола,
   * стен и мебели.
   */
  private voidFadeAt(x: number, y: number, radiusPx = 0): number {
    const px = this.cell * this.zoom;
    if (!(px > 0)) return 0;
    const wx = this.camera.x + (x - this.width / 2) / px;
    const wy = this.camera.y + (y - this.height / 2) / px;
    const cx = Math.floor(wx);
    const cy = Math.floor(wy);
    let best = Number.POSITIVE_INFINITY;
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        const gx = cx + dx;
        const gy = cy + dy;
        if (!isFloorCell(gx, gy)) continue;
        // Расстояние от точки до прямоугольника клетки — и до пола, и до стен,
        // и до мебели, которая стоит на полу.
        const nx = clamp(wx, gx, gx + 1);
        const ny = clamp(wy, gy, gy + 1);
        const distance = Math.hypot(wx - nx, wy - ny);
        if (distance < best) best = distance;
      }
    }
    if (best === Number.POSITIVE_INFINITY) return 1;
    return clamp((best - radiusPx / px - 0.06) / 0.42, 0, 1);
  }

  /** Точка пыли в пустоте, а не над полом комнаты. */
  private isVoidPoint(nx: number, ny: number): boolean {
    if (nx < 0.02 || nx > 0.98 || ny < 0.14 || ny > 0.94) return false;
    // Положение считаем так же, как его увидит отрисовка, — с параллаксом.
    const point = this.motePoint(nx, ny, this.moteParallax());
    return this.voidFadeAt(point.x, point.y, EYE_BIRTH_RADIUS) >= 0.999;
  }

  /** Пыль и глаза — сразу над маской обзора: пустота светится в темноте. */
  private drawVoidDust(nowMs: number): void {
    this.ensureMotes();
    this.maybeSpawnEyes(nowMs);
    const ctx = this.ctx;
    const px = this.cell * this.zoom;
    // Параллакс: насколько сдвинулась камера с момента, когда поле засеяли.
    const par = this.moteParallax();
    const fogOn = this.visionCubeId() !== null;
    // Куда смотреть глазам: экранные центры всех кубиков. Ближайший к глазу
    // кубик и становится его целью — глаза провожают того, кто рядом.
    const targets: Array<{ x: number; y: number }> = [];
    for (const view of this.views.values()) {
      const x = this.screenX(view.x);
      const y = this.screenY(view.y);
      if (Number.isFinite(x) && Number.isFinite(y)) targets.push({ x, y });
    }

    // Пылинки — точки и штрихи, а не картинки: `drawImage` в кадре дорог, а
    // белая точка на чёрном и так читается. Аддитивное сложение даёт свечение
    // там, где пылинки ложатся близко друг к другу.
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = '#ffffff';
    for (const mote of this.motes) {
      if (mote.hiddenFrom <= nowMs && mote.hiddenUntil > nowMs) continue;
      const point = this.motePoint(mote.nx, mote.ny, par);
      const x = point.x;
      const y = point.y;
      // Над комнатой пыль почти не видна: она живёт в пустоте, а не в комнате.
      const wx = this.camera.x + (x - this.width / 2) / px;
      const wy = this.camera.y + (y - this.height / 2) / px;
      const lit = fogOn
        ? this.visibleCells.has(gameCellKey(Math.floor(wx), Math.floor(wy)))
        : isFloorCell(Math.floor(wx), Math.floor(wy));
      const twinkle = 0.6 + 0.4 * Math.sin(nowMs * 0.0008 * mote.twinkle + mote.phase);
      const alpha = mote.alpha * twinkle * (lit ? 0.1 : 1);
      if (alpha <= 0.01) continue;
      const half = mote.size * 1.6;
      // Мягкий ореол — едва заметный квадрат побольше, ядро — точка в пиксель.
      ctx.globalAlpha = Math.min(0.5, alpha * 0.33);
      ctx.fillRect(Math.round(x - half), Math.round(y - half), Math.max(2, Math.round(half * 2)), Math.max(2, Math.round(half * 2)));
      ctx.globalAlpha = Math.min(1, alpha * 1.15);
      const core = Math.max(1, Math.round(mote.size * 0.7));
      ctx.fillRect(Math.round(x), Math.round(y), core, core);
      // Самые яркие — редкие искорки: крестик из двух тонких штрихов.
      if (mote.twinkle > 2.7 && alpha > 0.35) {
        ctx.globalAlpha = Math.min(1, alpha * 0.55);
        const arm = Math.round(mote.size * 2.2) + 1;
        ctx.fillRect(Math.round(x) - arm, Math.round(y), arm * 2 + 1, 1);
        ctx.fillRect(Math.round(x), Math.round(y) - arm, 1, arm * 2 + 1);
      }
    }
    ctx.restore();

    // Глаза идут поверх пыли: это её же точки, только раскрывшиеся.
    for (const eye of this.eyes) {
      const t = nowMs - eye.startedAt;
      if (t < 0 || t > EYE_OPEN_MS) continue;
      const point = this.motePoint(eye.nx, eye.ny, par);
      const x = point.x;
      const y = point.y;
      // Карта под глазом — не место для глаза. Камера сдвинулась, пылинка
      // уехала на комнату, и глаз обязан истаять, а не лежать поверх пола, стен
      // и мебели. Гаснет он плавно — за полклетки до стены.
      const fade = this.voidFadeAt(x, y, eye.radius);
      if (fade <= 0.01) continue;
      // Раскрылся за 130 мс, держится, закрывается за последние 220 мс.
      const open = Math.min(1, t / 130) * Math.min(1, (EYE_OPEN_MS - t) / 220);
      const gaze = this.eyeGaze(x, y, eye.rot, targets);
      this.drawSketchEye(ctx, x, y, eye.radius, Math.max(0, open), eye.alpha * fade, eye.seed, eye.rot, gaze);
    }
    // Долго держать погасшие глаза незачем: следующая стая сеет их заново.
    this.eyes = this.eyes.filter((eye) => nowMs - eye.startedAt <= EYE_OPEN_MS);
  }

  /**
   * Куда смотрит глаз: зрачок ведёт к ближайшему кубику. Смещение считается в
   * координатах самого глаза (ромб повёрнут на `rot`), поэтому взгляд честно
   * указывает на кубик, а не на «примерно туда».
   */
  private eyeGaze(
    cx: number,
    cy: number,
    rot: number,
    targets: Array<{ x: number; y: number }>
  ): { x: number; y: number } {
    let best = Number.POSITIVE_INFINITY;
    let bx = 0;
    let by = 0;
    for (const target of targets) {
      const distance = Math.hypot(target.x - cx, target.y - cy);
      if (distance < best) {
        best = distance;
        bx = target.x;
        by = target.y;
      }
    }
    if (!Number.isFinite(best) || best < 1) return { x: 0, y: 0 };
    const dx = (bx - cx) / best;
    const dy = (by - cy) / best;
    // Экран → координаты глаза: обратный поворот ромба.
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const localX = dx * cos + dy * sin;
    const localY = -dx * sin + dy * cos;
    // Чем ближе кубик, тем охотнее глаз косит в его сторону.
    const near = clamp01(1 - best / (this.cell * this.zoom * 12));
    const pull = 0.45 + 0.55 * near;
    return {
      x: clamp(localX * 0.3 * pull, -0.3, 0.3),
      y: clamp(localY * 0.14 * pull, -0.14, 0.14),
    };
  }

  /**
   * Глаз с картинки: ромбовидный контур белыми штрихами, как от руки, и
   * вертикальный зрачок-щель. Каждый контур рисуется двумя-тремя проходами с
   * дрожью, углы с «перехлёстом» — поэтому линия живая, а не векторная.
   */
  private drawSketchEye(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    radius: number,
    open: number,
    alpha: number,
    seed: number,
    rot: number,
    gaze: { x: number; y: number },
  ): void {
    if (open <= 0.02) return;
    let state = seed >>> 0 || 1;
    const rand = () => {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      return state / 4_294_967_296;
    };
    // Ромб: левый и правый углы, верх и низ чуть смещены — глаз «повёрнут».
    const corners: Array<[number, number]> = [
      [-1.02, 0.1],
      [0.06, -0.66],
      [1.0, -0.02],
      [-0.04, 0.62],
    ];
    // Верхнее правое ребро на картинке прорисовано плотнее остальных — отсюда
    // и разное число проходов у рёбер.
    const edges: Array<[number, number, number]> = [
      [0, 1, 2],
      [1, 2, 3],
      [2, 3, 2],
      [3, 0, 2],
    ];
    ctx.save();
    ctx.translate(cx, cy);
    // Наклон пришёл при рождении глаза: стая не выглядит строем.
    ctx.rotate(rot);
    ctx.scale(radius, radius * open);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = `rgba(255, 255, 255, ${Math.min(1, alpha)})`;
    ctx.globalCompositeOperation = 'lighter';

    for (const [from, to, passes] of edges) {
      const a = corners[from];
      const b = corners[to];
      for (let pass = 0; pass < passes; pass += 1) {
        // Проход дрожит целиком: чуть другой наклон, чуть другой изгиб.
        const jx = (rand() - 0.5) * 0.05;
        const jy = (rand() - 0.5) * 0.05;
        const ax = a[0] + jx + (rand() - 0.5) * 0.055;
        const ay = a[1] + jy + (rand() - 0.5) * 0.055;
        const bx = b[0] + jx + (rand() - 0.5) * 0.055;
        const by = b[1] + jy + (rand() - 0.5) * 0.055;
        // Линия выходит за угол: на картинке штрихи перехлёстывают друг друга.
        const over = 0.06 + rand() * 0.12;
        const sx = ax + (ax - bx) * over;
        const sy = ay + (ay - by) * over;
        const ex = bx + (bx - ax) * over * 0.6;
        const ey = by + (by - ay) * over * 0.6;
        const mx = (sx + ex) / 2 + (rand() - 0.5) * 0.08;
        const my = (sy + ey) / 2 + (rand() - 0.5) * 0.08;
        // Глаза маленькие: штрих должен остаться штрихом, а не залить ромб.
        ctx.lineWidth = (0.75 + rand() * 0.75) / radius;
        ctx.globalAlpha = (0.5 + rand() * 0.5) * Math.min(1, alpha * 1.15);
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.quadraticCurveTo(mx, my, ex, ey);
        ctx.stroke();
      }
    }

    // Зрачок: узкая вертикальная щель — не тонкая линия, а вытянутый листок,
    // нарисованный двумя штрихами с тем же перехлёстом, что и контур.
    const pupilH = 0.36;
    const pupilW = 0.085 + rand() * 0.03;
    ctx.globalAlpha = Math.min(1, alpha * 1.1);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    for (let pass = 0; pass < 3; pass += 1) {
      // Зрачок стоит там, куда смотрит глаз: смещение ведёт к ближайшему кубику.
      const ox = gaze.x + (rand() - 0.5) * 0.05;
      const oy = gaze.y + (rand() - 0.5) * 0.04;
      const h = pupilH * (0.9 + rand() * 0.2);
      const w = pupilW * (0.85 + rand() * 0.35);
      ctx.beginPath();
      ctx.moveTo(ox, oy - h);
      ctx.quadraticCurveTo(ox + w * 2.6, oy - h * 0.15, ox + (rand() - 0.5) * 0.02, oy + h);
      ctx.quadraticCurveTo(ox - w * 2.6, oy + h * 0.15, ox, oy - h);
      ctx.fill();
    }
    ctx.restore();
  }

  // -------------------------------------------------------------- телевизор

  /**
   * Центр корпуса прямо сейчас. Мастер может увести телевизор в любую точку
   * карты: сервер присылает «куда» и «когда стартовал», а плавный ход за две
   * секунды считаем общей функцией `tvPointAt` — ею же считает и сервер,
   * поэтому повторный клик посреди полёта не дёргает корпус назад.
   */
  private tvAnchor(): GameTvPoint {
    const at = this.tv?.at;
    if (!at || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return { ...GAME_TV_CENTER };
    return tvPointAt(at, this.tv?.move, this.serverNow());
  }

  /** Экранная рамка корпуса телевизора: она едет вместе с его позицией. */
  private tvRect(): { x: number; y: number; w: number; h: number } {
    const center = this.tvAnchor();
    const cellPx = this.cell * this.zoom;
    const w = GAME_TV_RECT.w * cellPx;
    const h = GAME_TV_RECT.h * cellPx;
    return {
      x: this.screenX(center.x) - w / 2,
      y: this.screenY(center.y) - h / 2,
      w,
      h,
    };
  }

  /** Экранная точка → мировые координаты (дробные, не клетка). */
  private worldAt(px: number, py: number): GameTvPoint {
    const scale = this.cell * this.zoom;
    if (scale <= 0) return { ...this.tvAnchor() };
    return {
      x: (px - this.width / 2) / scale + this.camera.x,
      y: (py - this.height / 2) / scale + this.camera.y,
    };
  }

  /** Точка лежит в мире: за его краем выбирать нечего. */
  private inWorld(point: GameTvPoint): boolean {
    return (
      point.x >= GAME_WORLD.minX &&
      point.x <= GAME_WORLD.maxX &&
      point.y >= GAME_WORLD.minY &&
      point.y <= GAME_WORLD.maxY
    );
  }

  /**
   * Клик по кубику игрока: попадание считаем по экранному радиусу куба с
   * небольшим запасом. Возвращает кубик, по которому попали, если он есть.
   *
   * Погасший кубик тоже цель: игрок может быть не в сети или свернуть вкладку,
   * а перенос и разряд мастеру всё равно доступны — иначе по «спящему» кубу
   * нельзя было бы кликнуть вообще.
   */
  private cubeHitTest(px: number, py: number, radiusFactor = 0.36): GameCubeId | null {
    // 0.36 — чуть больше половины тела куба (0.333): попадание по самому кубу
    // не должно уезжать в шаг по стрелке, которая стоит в полклетки от центра.
    const radius = this.cell * this.zoom * radiusFactor;
    let best: GameCubeId | null = null;
    let bestDist = Infinity;
    for (const view of this.views.values()) {
      const dist = Math.hypot(this.screenX(view.x) - px, this.screenY(view.y) - py);
      if (dist <= radius && dist < bestDist) {
        best = view.playerId;
        bestDist = dist;
      }
    }
    return best;
  }

  /** Клетка карты под экранной точкой (для телепорта мастером). */
  private cellAt(px: number, py: number): GameCell | null {
    const scale = this.cell * this.zoom;
    if (scale <= 0) return null;
    const x = Math.floor((px - this.width / 2) / scale + this.camera.x);
    const y = Math.floor((py - this.height / 2) / scale + this.camera.y);
    if (x < GAME_WORLD.minX || x > GAME_WORLD.maxX || y < GAME_WORLD.minY || y > GAME_WORLD.maxY) return null;
    return { x, y };
  }

  /** Попал ли клик по панели кодового замка — мастеру и игроку одинаково. */
  private lockPadHitTest(px: number, py: number): boolean {
    const rect = this.lockPadRect();
    return px >= rect.x && px <= rect.x + rect.w && py >= rect.y && py <= rect.y + rect.h;
  }

  /**
   * Попал ли клик по корпусу радио. Корпус занимает почти всю клетку, поэтому
   * поле клика — эта клетка целиком: кнопку в углу экрана искать не нужно,
   * достаточно ткнуть в саму мебель.
   */
  private radioHitTest(px: number, py: number): boolean {
    const cell = this.cell * this.zoom;
    const sx = this.screenX(GAME_RADIO_CELL.x);
    const sy = this.screenY(GAME_RADIO_CELL.y);
    const pad = Math.max(2, cell * 0.06);
    return px >= sx - pad && px <= sx + cell + pad && py >= sy - pad && py <= sy + cell + pad;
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
    // Глаз сущности убивает лучом: кубик стоит, пока в него летит лазер, — и
    // никакой молнии сверху. У белого шума такт тот же, что у разряда мастера.
    let kind: 'barrier' | 'lightning' | 'laser';
    if (payload.kind === 'eye') kind = 'laser';
    else if (payload.kind === 'lightning' || payload.kind === 'noise') kind = 'lightning';
    else kind = 'barrier';
    // Казнь сущности тянется вдвое дольше: луч, вспышка и полёт кометы.
    const speed = kind === 'laser' ? GAME_ENTITY_DEATH_SPEED : 1;
    const tint =
      payload.kind === 'eye' ? '#ff4d4d' : payload.kind === 'noise' ? '#e9f4ff' : payload.color;

    const previous = this.deaths.get(key);
    // Кубик умирает, шагнув в барьер из соседней клетки, — это и есть его
    // «откуда». Позицию вида берём, только если она рядом с плоскостью:
    // иначе (гонка сообщений shatter/players успела отбросить куб на спавн)
    // получался кубик, уезжающий в стену из собственной точки возрождения.
    // `at` — мировая точка: у разряда это центр кубика (сервер уже прибавил
    // полклетки), у барьера — точка на его плоскости. Ничего не пересчитываем:
    // любая поправка тут сдвигает куб и уводит молнию в сторону.
    const strikeAt = { x: payload.at.x, y: payload.at.y };
    const approach = { x: strikeAt.x - 1, y: strikeAt.y };
    let from: { x: number; y: number };
    if (kind === 'lightning' || kind === 'laser') {
      // Разряд и луч бьют в кубик на его клетке — он не едет никуда до вспышки.
      from = strikeAt;
    } else if (previous && now - previous.startedAt < deathTotal(previous)) {
      from = { x: previous.at.x, y: previous.at.y };
    } else if (view && Math.hypot(view.x - strikeAt.x, view.y - strikeAt.y) <= 1.6) {
      from = { x: view.x, y: view.y };
    } else {
      from = approach;
    }

    this.deaths.set(key, {
      key,
      color: tint || '#ffffff',
      startedAt: now,
      from,
      at: strikeAt,
      respawn: cellCenter(payload.respawn),
      tilt: (Math.random() < 0.5 ? -1 : 1) * (0.06 + Math.random() * 0.13),
      kind,
      speed,
      burst: false,
      landed: false,
    });
  }

  // -------------------------------------------------------- панель мастера

  /** Мастер выбрал кубик игрока (панель действий). `null` — снять выделение. */
  setSelectedCube(playerId: GameCubeId | null): void {
    this.selectedCube = playerId;
    if (!playerId) this.teleportMode = false;
    this.hoverCell = null;
  }

  /** Режим телепорта: подсвечиваем клетки, куда перенос разрешён. */
  setTeleportMode(active: boolean): void {
    this.teleportMode = active;
    this.hoverCell = null;
    if (this.canvas) this.canvas.style.cursor = active ? 'crosshair' : 'grab';
  }

  /**
   * Режим перелёта телевизора: мастер выбирает точку на карте — любую, не
   * клетку. Под курсором висит призрак корпуса и пунктир от текущего места.
   */
  setTvMoveMode(active: boolean): void {
    this.tvMoveMode = active;
    this.tvMoveHover = null;
    this.hoverCell = null;
    if (active) this.teleportMode = false;
    if (this.canvas) this.canvas.style.cursor = active ? 'crosshair' : 'grab';
  }

  /**
   * Перенос кубика мастером. Кубик не «прыгает» на месте: он становится
   * маленькой кометой и летит из старой клетки в новую — тот же эффект, что
   * при возврате после смерти.
   */
  triggerTeleport(payload: GameTeleportPayload): void {
    const key = cubeKeyOf(payload.playerId);
    const view = this.views.get(key);
    const now = performance.now();
    this.flights = this.flights.filter((flight) => flight.key !== key);
    this.flights.push({
      key,
      color: payload.color || view?.color || '#ffffff',
      startedAt: now,
      at: { x: payload.from.x + 0.5, y: payload.from.y + 0.5 },
      respawn: { x: payload.to.x + 0.5, y: payload.to.y + 0.5 },
      landed: false,
    });
    if (view) {
      // Пока куб летит кометой, обычную отрисовку куба придержим.
      view.x = payload.from.x + 0.5;
      view.y = payload.from.y + 0.5;
      view.targetX = view.x;
      view.targetY = view.y;
    }
    this.teleportMode = false;
    this.hoverCell = null;
  }

  private flightFor(key: string): FlightAnim | undefined {
    return this.flights.find((flight) => flight.key === key);
  }

  private advanceFlights(now: number): void {
    for (const flight of this.flights) {
      const elapsed = now - flight.startedAt;
      if (elapsed < 0) continue;

      // Искры вдоль трассы: комета не просто светит, она «трёт» воздух.
      const slice = Math.floor(elapsed / 55);
      if (!flight.landed && slice > (flight.sparkSlice ?? -1)) {
        flight.sparkSlice = slice;
        const raw = clamp01(elapsed / FLIGHT_MS);
        const point = this.cometPoint(flight, 1 - Math.pow(1 - raw, 1.7));
        spawnSparks(this.sparks, {
          x: point.x,
          y: point.y,
          color: flight.color,
          count: 2,
          speed: 1.5,
          life: 0.34,
          size: 0.026,
          seed: elapsed + flight.at.x * 13 + flight.at.y,
          gravity: 0.6,
        });
      }

      if (flight.landed || elapsed < FLIGHT_MS) continue;
      flight.landed = true;
      const view = this.views.get(flight.key);
      if (view) {
        view.x = flight.respawn.x;
        view.y = flight.respawn.y;
        view.targetX = flight.respawn.x;
        view.targetY = flight.respawn.y;
        view.appearAt = now - 300;
      }
      // Приземление: пыль в стороны, короткий свет и толчок по ходу полёта.
      spawnSparks(this.sparks, {
        x: flight.respawn.x,
        y: flight.respawn.y,
        color: flight.color,
        count: 16,
        speed: 3.2,
        life: 0.42,
        size: 0.03,
        seed: flight.respawn.x * 7 + flight.respawn.y * 11,
        gravity: 1.2,
      });
      this.addBurst(flight.respawn.x, flight.respawn.y, flight.color, this.cell * 0.9, 360, 0.7);
      this.exposure = Math.max(this.exposure, 0.14);
      this.addShake(1.8, flight.respawn.x - flight.at.x, flight.respawn.y - flight.at.y);
    }
    this.flights = this.flights.filter((flight) => now - flight.startedAt < FLIGHT_MS + 260);
  }

  /** Кометы переноса: тот же хвост и та же голова, что у возврата после смерти. */
  private drawFlights(now: number): void {
    if (this.flights.length === 0) return;
    const cellPx = this.cell * this.zoom;

    for (const flight of this.flights) {
      const elapsed = now - flight.startedAt;
      const raw = clamp(elapsed / FLIGHT_MS, 0, 1);
      const u = 1 - Math.pow(1 - raw, 1.7);
      if (raw < 1) {
        this.drawCometTail(flight, u, cellPx);
        this.drawCometHead(flight, u, cellPx, now, 1 - raw * 0.8);
        continue;
      }
      // Прилёт: хвост входит в куб и растворяется в нём, а не пропадает рывком.
      const absorb = clamp01((elapsed - FLIGHT_MS) / COMET_ABSORB_MS);
      if (absorb >= 1) continue;
      const rest = 1 - absorb;
      this.drawCometTail(flight, 1, cellPx, 1 - 0.5 * rest, rest * rest);
    }
  }

  /**
   * Клетки, куда мастер может перенести выбранный кубик. Считаем на клиенте,
   * чтобы подсветить только разрешённые клетки; сервер всё равно проверит.
   */
  private teleportCandidates(): GameCell[] {
    if (!this.teleportMode || this.selectedCube === null) return [];
    const selfKey = cubeKeyOf(this.selectedCube);
    const view = this.views.get(selfKey);
    if (!view) return [];
    const occupied = makeOccupancyCheck(
      this.players.map((player) => ({ key: player.key, cell: player.cell })),
      selfKey
    );
    const cells: GameCell[] = [];
    // Границы мира дробные (сверху полоса под телевизор) — берём целые клетки.
    const minX = Math.ceil(GAME_WORLD.minX);
    const maxX = Math.floor(GAME_WORLD.maxX);
    const minY = Math.ceil(GAME_WORLD.minY);
    const maxY = Math.floor(GAME_WORLD.maxY);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const target = { x, y };
        const outcome = evaluateTeleport(
          view.playerId,
          view.cell,
          target,
          occupied,
          this.gateOpen,
          Boolean(this.lock?.solved)
        );
        if (outcome.kind === 'ok') cells.push(target);
      }
    }
    return cells;
  }

  /**
   * Подсветка допустимых клеток телепорта. Не рамками по корпусу клетки —
   * они спорят с сеткой: допустимая клетка получает едва заметную заливку и
   * точку в центре, а клетка под курсором — белую рамку. Недопустимые клетки
   * просто остаются пустыми, поэтому видно, куда можно, а куда нет.
   */
  private drawTeleportTargets(): void {
    if (!this.teleportMode) return;
    const cells = this.teleportCandidates();
    if (cells.length === 0) return;
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;
    const selected = this.selectedCube === null ? null : this.views.get(cubeKeyOf(this.selectedCube));

    ctx.save();
    ctx.fillStyle = 'rgba(150, 205, 255, 0.9)';
    for (const target of cells) {
      const sx = this.screenX(target.x);
      const sy = this.screenY(target.y);
      const hovered = this.hoverCell !== null && this.hoverCell.x === target.x && this.hoverCell.y === target.y;
      ctx.globalAlpha = hovered ? 0.22 : 0.07;
      ctx.fillRect(sx, sy, cell, cell);
      ctx.globalAlpha = hovered ? 0.95 : 0.42;
      const dot = Math.max(1.2, cell * (hovered ? 0.075 : 0.05));
      ctx.beginPath();
      ctx.arc(sx + cell / 2, sy + cell / 2, dot, 0, Math.PI * 2);
      ctx.fill();
    }

    // Клетка под курсором: чёткая белая рамка поверх заливки.
    if (this.hoverCell) {
      const hovered = cells.some((c) => c.x === this.hoverCell?.x && c.y === this.hoverCell?.y);
      if (hovered) {
        const hx = this.screenX(this.hoverCell.x);
        const hy = this.screenY(this.hoverCell.y);
        ctx.globalAlpha = 0.9;
        ctx.strokeStyle = '#eaf7ff';
        ctx.lineWidth = Math.max(1.4, cell * 0.045);
        ctx.strokeRect(hx + 1, hy + 1, cell - 2, cell - 2);

        // Тонкая наводка от выбранного кубика к цели — видно, кого ведут.
        if (selected) {
          ctx.globalAlpha = 0.35;
          ctx.setLineDash([cell * 0.13, cell * 0.13]);
          ctx.lineWidth = Math.max(1, cell * 0.035);
          ctx.strokeStyle = '#dff4ff';
          ctx.beginPath();
          ctx.moveTo(this.screenX(selected.x), this.screenY(selected.y));
          ctx.lineTo(hx + cell / 2, hy + cell / 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
    }

    ctx.restore();
    ctx.globalAlpha = 1;
  }

  /**
   * Осколки в точке удара. Это не «квадратики»: каждая пластина — кусочек
   * стекла со своей высотой, вращением и, в первый миг, горячей кромкой.
   * Часть летит быстро и далеко, часть — мелкая пыль, которая оседает рядом.
   */
  private spawnShards(at: { x: number; y: number }, color: string, spread = 1.1): void {
    const count = 54;
    for (let i = 0; i < count; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      // Осколки рождаются на оболочке куба, а не в его середине: иначе взрыв
      // читается белым пятном, а не разлетающимся предметом.
      const shell = 0.2 + Math.random() * 0.14;
      const speed = (0.5 + Math.random() * 3.4) * spread;
      const dust = i % 4 === 0;
      const life = (dust ? 0.45 : 0.7) + Math.random() * 0.9;
      this.shards.push({
        x: at.x + Math.cos(angle) * shell,
        y: at.y + Math.sin(angle) * shell * 1.15,
        vx: Math.cos(angle) * speed * 0.6,
        vy: Math.sin(angle) * speed - 0.4,
        life,
        max: life,
        size: dust ? 0.008 + Math.random() * 0.014 : 0.026 + Math.random() * 0.05,
        aspect: 0.35 + Math.random() * 1.05,
        color: i % 5 === 0 ? '#ffffff' : color,
        rot: angle + (Math.random() - 0.5) * 0.9,
        vr: (Math.random() - 0.5) * 9,
        hot: !dust && i % 3 === 0,
      });
    }
  }

  /** Толчок камеры: амплитуда в пикселях и направление удара. */
  private addShake(amp: number, dirX: number, dirY: number): void {
    const len = Math.hypot(dirX, dirY) || 1;
    // Берём максимум: два удара подряд не складываются в «землетрясение».
    if (amp >= this.shake.amp) {
      this.shake.amp = Math.min(14, amp);
      this.shake.dirX = dirX / len;
      this.shake.dirY = dirY / len;
    }
  }

  /** Точечная вспышка в мире: свет от удара, живёт мгновение. */
  private addBurst(
    x: number,
    y: number,
    color: string,
    radius: number,
    life = 420,
    strength = 1
  ): void {
    this.bursts.push({ x, y, color, radius: radius * strength, startedAt: performance.now(), life });
    if (this.bursts.length > 8) this.bursts.shift();
  }

  private drawBursts(now: number): void {
    if (this.bursts.length === 0) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const burst of this.bursts) {
      const k = clamp01(1 - (now - burst.startedAt) / burst.life);
      if (k <= 0) continue;
      const sx = this.screenX(burst.x);
      const sy = this.screenY(burst.y);
      // Свет уходит «выдохом»: сначала горячий центр, потом цвет предмета.
      pointGlow(ctx, sx, sy, burst.radius * (1.15 - 0.35 * k), this.withAlpha(burst.color, 0.4 * k), 0.7 * k);
    }
    ctx.restore();
  }

  /** Засветка кадра на удар молнии: один короткий подъём экспозиции. */
  private drawExposure(): void {
    if (this.exposure <= 0.01) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = Math.min(0.5, this.exposure * 0.32);
    ctx.fillStyle = '#bcd9ff';
    ctx.fillRect(0, 0, this.width, this.height);
    ctx.restore();
  }

  // ------------------------------------------------------------------- events

  private preventDefault = (event: Event) => event.preventDefault();

  private handleWheel = (event: WheelEvent) => {
    if (!this.isDm) return;
    event.preventDefault();
    // Наблюдатель крутит как хочет, а в перспективе куба камера как у игрока:
    // приблизить можно, отдалить — нет.
    const min = this.visionCubeId() === null ? 0.55 : 1;
    this.zoom = clamp(this.zoom * (event.deltaY > 0 ? 0.9 : 1.1), min, 2.1);
  };

  private handlePointerDown = (event: PointerEvent) => {
    const rect = this.canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;

    // Игроку всё просто: знак у мебели и стрелка важнее камеры, остальное — не
    // его дело. «?» проверяем первым: он висит на мебели, поверх всего кадра.
    if (!this.isDm) {
      for (const mark of this.furnitureMarks) {
        if (Math.hypot(mark.x - x, mark.y - y) <= mark.radius) {
          this.onInteract?.(mark.what, mark.playerId);
          return;
        }
      }
      for (const hit of this.arrowHits) {
        if (Math.hypot(hit.x - x, hit.y - y) <= hit.radius) {
          this.onMove(hit.dir);
          return;
        }
      }
      // Клик по корпусу мебели ничего не делает: взаимодействие — только знак
      // «?» на карте и клавиша взаимодействия. Так у мебели ровно одна кнопка.
      return;
    }

    // Мастер. Порядок такой:
    //  1. режим телепорта — он уже выбран и ждёт клетку;
    //  2. тело кубика — это выбор кубика (панель действий);
    //  3. стрелка — шаг за этот кубик;
    //  4. корпус телевизора — взять под контроль;
    //  5. всё остальное — камера.
    // Кубик раньше стрелки намеренно: стрелка стоит в полклетки от центра, и
    // без этого «клик по кубу» у самого края уезжал в шаг вместо панели.
    // Перелёт телевизора: клик по любой точке карты, не по клетке.
    if (this.tvMoveMode) {
      const point = this.worldAt(x, y);
      if (!this.inWorld(point)) {
        this.onTvMoveCancel?.();
      } else {
        this.onTvMoveTarget?.(clampTvPoint(point));
      }
      this.tvMoveMode = false;
      this.tvMoveHover = null;
      this.canvas.style.cursor = 'grab';
      return;
    }

    if (this.teleportMode) {
      const cell = this.cellAt(x, y);
      const allowed =
        cell !== null && this.teleportCandidates().some((c) => c.x === cell.x && c.y === cell.y);
      if (cell && allowed) this.onTeleportTarget?.(cell);
      else this.onTeleportCancel?.();
      return;
    }

    const cube = this.cubeHitTest(x, y);
    if (cube !== null) {
      this.onCubeClick?.(cube);
      return;
    }

    // «?» на мебели — раньше стрелок: знак лежит на корпусе, а не на линии.
    for (const mark of this.furnitureMarks) {
      if (Math.hypot(mark.x - x, mark.y - y) <= mark.radius) {
        this.onInteract?.(mark.what, mark.playerId);
        return;
      }
    }

    for (const hit of this.arrowHits) {
      if (Math.hypot(hit.x - x, hit.y - y) <= hit.radius) {
        if (!this.acceptDmStep(hit.playerId)) return;
        this.onMove(hit.dir, hit.playerId);
        return;
      }
    }

    // Корпус радио у мастера — только просмотр: интерфейс открывается ему
    // самому, сессии за кубик не создаётся (взаимодействие — по знаку «?»).
    if (this.radioHitTest(x, y)) {
      this.onRadioClick?.();
      return;
    }

    // Панель замка у мастера — журнал ввода справа, а не ввод за кубика.
    if (this.lockPadHitTest(x, y)) {
      this.onLockClick?.();
      return;
    }

    if (this.tvHitTest(x, y)) {
      this.onTvClick?.();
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
          this.furnitureMarks.some((mark) => Math.hypot(mark.x - x, mark.y - y) <= mark.radius) ||
          this.cubeHitTest(x, y) !== null;
        this.tvHover = this.tvHitTest(x, y);
        this.lockPadHover = this.lockPadHitTest(x, y);
        if (this.tvMoveMode) {
          const point = this.worldAt(x, y);
          this.tvMoveHover = this.inWorld(point) ? clampTvPoint(point) : null;
          this.canvas.style.cursor = this.tvMoveHover ? 'crosshair' : 'not-allowed';
          this.aimTv(x, y);
          return;
        }
        if (this.teleportMode) {
          const cell = this.cellAt(x, y);
          this.hoverCell = cell;
          const allowed =
            cell !== null && this.teleportCandidates().some((c) => c.x === cell.x && c.y === cell.y);
          this.canvas.style.cursor = allowed ? 'pointer' : 'not-allowed';
        } else {
          this.canvas.style.cursor = over || this.tvHover || this.lockPadHover ? 'pointer' : 'grab';
        }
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
    const over =
      this.arrowHits.some((hit) => Math.hypot(hit.x - x, hit.y - y) <= hit.radius) ||
      this.furnitureMarks.some((mark) => Math.hypot(mark.x - x, mark.y - y) <= mark.radius);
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

    // Глаза смотрят оттуда, где корпус висит сейчас, — он ведь летает.
    const anchor = this.tvAnchor();
    const dx = (worldX - anchor.x) / 2.1;
    const dy = (worldY - anchor.y) / 2.1;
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

  /**
   * Крупный план: наблюдатель мастера видит обе комнаты целиком, а тот, кто
   * смотрит из кубика (игрок или мастер в перспективе), — как игрок: близко
   * вокруг куба.
   */
  private framing(width: number, height: number): number {
    if (this.isDm && this.perspectiveCube === null) {
      return clamp(Math.min(width / (GAME_WORLD.maxX - GAME_WORLD.minX + 0.8), height / 6.9), 34, 132);
    }
    return clamp(Math.min(width / 7.2, height / 6.4), 52, 132);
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
    this.baseCell = this.framing(width, height);

    const me = this.visionView();
    if (me) {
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
   * Чьими глазами смотрит зритель: свой кубик у игрока, выбранный кубик у
   * мастера. `null` — свободный обзор мастера-наблюдателя.
   */
  private visionCubeId(): GameCubeId | null {
    return this.isDm ? this.perspectiveCube : this.selfPlayerId;
  }

  /** Снапшот того кубика, из которого сейчас смотрим. */
  private visionView(): PlayerView | null {
    const id = this.visionCubeId();
    if (id === null) return null;
    return this.views.get(cubeKeyOf(id)) ?? null;
  }

  /**
   * Мастер выбирает кубик, на чью перспективу перейти (панель с тремя кубами),
   * или `null` — вернуться в наблюдателя. Камера, обзор и маска — как у
   * игрока: ничего не переключаем и не ждём.
   */
  setPerspective(playerId: GameCubeId | null): void {
    const next = this.isDm ? playerId : null;
    if (this.perspectiveCube === next) return;
    this.perspectiveCube = next;
    // Подпись маски задаёт её кэш: пустая подпись заставляет собрать слой заново.
    this.fogKey = '';
    this.cameraInitialised = true;
    // Кадр переезжает вместе с перспективой: из кубика смотрим как игрок.
    this.baseCell = this.framing(this.width, this.height);
    this.zoom = clamp(this.zoom, this.visionCubeId() === null ? 0.55 : 1, 2.1);
    // Встаём на кубик сразу, без перелёта через полкарты: у игрока камера и так
    // стоит на его кубе.
    const view = this.visionView();
    if (view) {
      this.camera.x = view.x;
      this.camera.y = view.y;
    }
  }

  /**
   * Клавиатурный шаг: работает только там, где стрелка реально нарисована.
   * У мастера клавиша двигает кубик, чья стрелка ближе всего к центру экрана.
   */
  press(dir: GameDir): void {
    const hits = this.arrowHits.filter((entry) => entry.dir === dir);
    // Стрелки в эту сторону нет, а «?» есть: это и есть кнопка взаимодействия
    // на клавиатуре. Знак стоит с той стороны куба, где мебель, — туда шагнуть
    // нельзя (клетка мебели не пол), поэтому нажатие нажимает, как клик по знаку.
    if (hits.length === 0) {
      const mark = this.furnitureMarks.find((entry) => entry.dir === dir);
      if (mark && !this.isDm) this.onInteract?.(mark.what, mark.playerId);
      return;
    }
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

    // Второй барьер держится на коде: решён — гаснет, сброшен мастером — встаёт.
    const lockTarget = this.lock?.solved ? 0 : 1;
    this.lockFade += (lockTarget - this.lockFade) * (1 - Math.pow(0.0005, dt));

    for (const id of GAME_PLATE_IDS) {
      const pressed = this.players.some((p) => plateAt(p.cell.x, p.cell.y) === id);
      const level = this.plateLevel[id] ?? 0;
      this.plateLevel[id] = level + ((pressed ? 1 : 0) - level) * (1 - Math.pow(0.0002, dt));
    }

    for (const view of this.views.values()) {
      // Гаснет и зажигается плавно: пропажа игрока не должна «щёлкать».
      const away = view.online && view.present ? 0 : 1;
      view.dim += (away - view.dim) * (1 - Math.pow(0.0009, dt));

      const death = this.deaths.get(view.key);
      if (death && now - death.startedAt < deathTotal(death)) {
        this.applyDeathPosition(view, death, now);
        continue;
      }
      view.x += (view.targetX - view.x) * ease;
      view.y += (view.targetY - view.y) * ease;
    }

    this.advanceDeaths(now);
    this.advanceFlights(performance.now());
    this.stepMotes(dt);
    this.updateFog();
    this.updateTv(dt, now);
    this.updateRadio();
    this.updateEntityBeeps();

    // Камера едет за кубиком: у игрока — за своим, у мастера — за тем, чью
    // перспективу он выбрал. Свободный обзор остался только у наблюдателя.
    const me = this.visionView();
    if (me) {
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
    // Искры и вспышки живут по общим часам: кадр не «запоминает» их между
    // событиями, поэтому после удара экран действительно успокаивается.
    stepSparks(this.sparks, dt);
    this.exposure = Math.max(0, this.exposure - dt * 3.4);
    this.shake.amp *= Math.pow(0.02, dt);
    if (this.shake.amp < 0.05) this.shake.amp = 0;
    if (this.bursts.length > 0) {
      this.bursts = this.bursts.filter((burst) => performance.now() - burst.startedAt < burst.life);
    }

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
   * Морзянка: у каждого включения лампочки свой короткий писк. Считаем по тем
   * же часам, что и клиенты сервера, поэтому звук попадает в мигание у всех —
   * и у того, кто включил радио, и у того, кто просто стоит рядом.
   */
  private updateRadio(): void {
    const radio = this.radio;
    if (!radio || !radio.active) {
      this.radioBeeped = { session: 0, count: 0 };
      return;
    }
    const phase = this.radioPhase();
    const count = morseSignalIndexAt(phase);
    // Передача идёт по кругу: на стыке витков счётчик падал бы в ноль и писк
    // пропадал — поэтому начало нового витка считается новым сигналом.
    if (count < this.radioBeeped.count) this.radioBeeped.count = 0;
    if (count > this.radioBeeped.count) {
      const signals = count - this.radioBeeped.count;
      for (let index = 0; index < Math.min(signals, 4); index += 1) {
        // Точка звонче, тире ниже: по звуку слышно длину, которую видно глазом.
        const tone: MorseTone = (count - index) % 2 === 0 ? 'dot' : 'dash';
        this.onRadioSignal?.(this.radioBeeped.count + index, tone);
      }
      this.radioBeeped.count = count;
    }
  }

  /** Фаза внутри зацикленной передачи: 0…длина передачи. */
  private radioPhase(): number {
    const radio = this.radio;
    if (!radio || !radio.active) return 0;
    const loop = radioTransmissionMs();
    const elapsed = this.serverNow() - radio.startedAt;
    if (loop <= 0 || elapsed <= 0) return 0;
    return elapsed % loop;
  }

  /**
   * Голос сущности: по букве на такт, ровно как она печатает. Новый текст
   * начинается с нуля — короткое «(бесполезно)» не наследует счётчик прошлой
   * реплики, иначе оно молчало бы целиком.
   */
  private updateEntityBeeps(): void {
    const message = this.entity?.message;
    if (!message) {
      this.entityBeeped = { id: -1, count: 0 };
      return;
    }
    if (this.entityBeeped.id !== message.id) this.entityBeeped = { id: message.id, count: 0 };

    const elapsed = this.serverNow() - message.startedAt;
    if (elapsed <= 0) return;
    const typed = Math.min(message.text.length, Math.floor(elapsed / GAME_ENTITY_TYPE_MS));
    // Голос слышно только там, где видно саму реплику: из второй комнаты за
    // стенами не должно быть ни букв, ни писка.
    if (!this.entityVisible()) {
      this.entityBeeped.count = typed;
      return;
    }
    if (typed > this.entityBeeped.count) {
      // Если кадры пропущены, не выстреливаем очередью: три звука за кадр максимум.
      const from = Math.max(this.entityBeeped.count, typed - 3);
      for (let index = from; index < typed; index += 1) this.onEntityBeep?.(index);
      this.entityBeeped.count = typed;
    }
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
      this.tvSpeaking = false;
      this.tvGlitch = clamp(1 - (now - this.tvEmotionAt) / GAME_TV_GLITCH_MS, 0, 1);
      this.tvStare += (0 - this.tvStare) * (1 - Math.pow(0.002, dt));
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

    // Пока идёт печать, зрачок чуть пульсирует — рта у телевизора больше нет,
    // и «речь» видно именно по глазу.
    this.tvSpeaking = speaking;

    // Смена взгляда — полсекунды помех: рябь прячет и смену формы глаза.
    if (tv.emotion !== this.tvEmotion) {
      this.tvEmotion = tv.emotion;
      this.tvEmotionAt = now;
    }
    this.tvGlitch = clamp(1 - (now - this.tvEmotionAt) / GAME_TV_GLITCH_MS, 0, 1);
    this.tvPhase = tv.phase;
    this.tvProgress = tv.phase === 'waking' || tv.phase === 'sleeping' ? wakeProgress : 0;

    const furyTarget = tv.emotion === 'angry' && this.tvAwake > 0.4 ? 1 : 0;
    this.tvFury += (furyTarget - this.tvFury) * (1 - Math.pow(0.002, dt));

    // У «немигающего» взгляда текст не просто висит: он идёт мелкой волной.
    const stareTarget = tv.emotion === 'staring' && this.tvAwake > 0.4 ? 1 : 0;
    this.tvStare += (stareTarget - this.tvStare) * (1 - Math.pow(0.002, dt));

    // Озвучка: писк звучит на слог, ровно когда рот открывается. Раньше он
    // приходился на каждую букву — речь превращалась в треск.
    if (message) {
      if (this.tvBeeped.id !== message.id) {
        this.tvBeeped = { id: message.id, count: 0 };
      }
      const typed = Math.min(typing, message.chars);
      const syllables = Math.floor(typed / GAME_TV_SYLLABLE_CHARS);
      if (syllables > this.tvBeeped.count) {
        for (let index = this.tvBeeped.count; index < syllables; index += 1) {
          this.onTvBeep?.(index, message.emotion);
        }
        this.tvBeeped.count = syllables;
      }
    } else if (this.tvBeeped.id !== -1) {
      this.tvBeeped = { id: -1, count: 0 };
    }

    this.chats = this.chats.filter((chat) => serverNow < chat.expiresAt + 300);
  }

  /** Первый такт: куб с ускорением въезжает в плоскость барьера. */
  private applyDeathPosition(view: PlayerView, death: DeathAnim, now: number): void {
    const t = now - death.startedAt;
    if (death.kind === 'lightning' || death.kind === 'laser') {
      // Разряд и луч держат кубик на месте: он вспыхивает там, где стоял.
      view.x = death.at.x;
      view.y = death.at.y;
      return;
    }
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

      // Искры вдоль полёта кометы — по одному «такту» каждые 55 мс.
      const total = deathTotal(death);
      const cometStart = (DEATH_ENTER_MS + DEATH_GAP_MS) * (death.speed ?? 1);
      if (t > cometStart && t < total) {
        const slice = Math.floor((t - cometStart) / (55 * (death.speed ?? 1)));
        if (slice > (death.sparkSlice ?? -1)) {
          death.sparkSlice = slice;
          const raw = clamp01((t - cometStart) / (DEATH_COMET_MS * (death.speed ?? 1)));
          const point = this.cometPoint(death, 1 - Math.pow(1 - raw, 1.7));
          spawnSparks(this.sparks, {
            x: point.x,
            y: point.y,
            color: death.color,
            count: 2,
            speed: 1.4,
            life: 0.34,
            size: 0.024,
            seed: t + death.at.x * 3,
            gravity: 0.6,
          });
        }
      }

      if (!death.burst && t >= deathBurstAt(death)) {
        death.burst = true;
        if (death.kind === 'barrier') {
          this.spawnShards(death.at, death.color);
          this.flash = 1;
          // Стекло получает разряд: дрожь по плоскости и красный налёт.
          // Какой именно барьер — по тому, где точка удара.
          this.barrierTouchedAt = now;
          this.barrierTouchY = death.at.y;
          this.barrierTouchWhich =
            Math.abs(death.at.x - GAME_LOCK_BARRIER_X) < Math.abs(death.at.x - GAME_BARRIER_X)
              ? 'lock'
              : 'gate';
          // Брызги стекла: мелкие искры вдоль плоскости, вспышка в точке.
          spawnSparks(this.sparks, {
            x: death.at.x,
            y: death.at.y,
            color: death.color,
            count: 26,
            speed: 6,
            life: 0.5,
            size: 0.045,
            seed: death.at.y * 17 + 3,
            angle: -Math.PI / 2,
            spread: Math.PI,
          });
          this.addBurst(death.at.x, death.at.y, death.color, this.cell * 1.1, 380, 0.8);
          this.addShake(2.4, 1, 0);
        } else if (death.kind === 'laser') {
          // Луч из глаза: вспышка в точке попадания и искры, летящие от глаза
          // к кубику, — сила бьёт сбоку, а не сверху.
          const eye = this.entityCenter();
          this.barrierTouchedAt = 0;
          this.spawnShards(death.at, death.color, 0.5);
          const angle = Math.atan2(death.at.y - eye.y, death.at.x - eye.x);
          spawnSparks(this.sparks, {
            x: death.at.x,
            y: death.at.y,
            color: death.color,
            count: 34,
            speed: 5.4,
            life: 0.72,
            size: 0.046,
            seed: death.at.x * 31 + death.at.y * 7,
            angle,
            spread: Math.PI * 0.7,
            gravity: 0.9,
          });
          this.addBurst(death.at.x, death.at.y, death.color, this.cell * 0.95, 620, 0.75);
          this.exposure = Math.max(this.exposure, 0.5);
          this.addShake(3.4, 1, 0.4);
        } else {
          // Разряд: вспышка кадра, столб искр вверх, свет и толчок по вертикали.
          this.barrierTouchedAt = 0;
          this.spawnShards(death.at, death.color, 0.5);
          spawnSparks(this.sparks, {
            x: death.at.x,
            y: death.at.y,
            color: death.color,
            count: 44,
            speed: 7.5,
            life: 0.62,
            size: 0.05,
            seed: death.at.x * 31 + death.at.y * 7,
            angle: -Math.PI / 2,
            spread: Math.PI * 1.25,
            gravity: 2.6,
          });
          this.addBurst(death.at.x, death.at.y, death.color, this.cell * 0.95, 420, 0.75);
          this.exposure = Math.max(this.exposure, 0.55);
          this.addShake(5.5, 0, 1);
        }
      }

      if (!death.landed && t >= deathTotal(death)) {
        death.landed = true;
        // Прилёт: пыль у спавна и короткий свет — куб «встаёт» из света.
        spawnSparks(this.sparks, {
          x: death.respawn.x,
          y: death.respawn.y,
          color: death.color,
          count: 14,
          speed: 2.8,
          life: 0.4,
          size: 0.028,
          seed: death.respawn.x * 5 + t,
          gravity: 1.2,
        });
        this.addBurst(death.respawn.x, death.respawn.y, death.color, this.cell * 0.85, 340, 0.6);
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

      if (t >= Math.max(DEATH_TEXT_MS, total) + 160) this.deaths.delete(death.key);
    }
  }

  private render(time: number, nowMs: number): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, this.width, this.height);

    // Тряска: короткий толчок в сторону удара. Амплитуда гаснет за ~0.2 с,
    // поэтому это «удар», а не постоянная вибрация.
    if (this.shake.amp > 0.05) {
      const phase = nowMs * 0.09;
      const wobbleX = Math.sin(phase * 2.7) * 0.7 + Math.sin(phase * 6.1) * 0.3;
      const wobbleY = Math.cos(phase * 3.3) * 0.7 + Math.cos(phase * 7.7) * 0.3;
      ctx.translate(
        wobbleX * this.shake.amp * this.shake.dirX,
        wobbleY * this.shake.amp * this.shake.dirY
      );
    }

    this.drawRoomFloor();
    this.drawGrid();
    this.drawSpawnPads();
    this.drawPlates(time);
    // Мост в пустоту и белый шум на его конце — часть пола, как и всё
    // остальное: они гаснут под маской обзора вместе с комнатой.
    this.drawBridge(time, nowMs);
    this.drawTeleportTargets();
    this.drawFlights(nowMs);
    this.drawShards();
    this.drawPlayers(time, nowMs);
    // Искры и свет удара — поверх кубиков: разряд бьёт по ним, а не под ними.
    drawSparks(this.ctx, this.sparks, (x, y) => ({ x: this.screenX(x), y: this.screenY(y) }), this.cell * this.zoom);
    this.drawBursts(nowMs);
    // Электричество вселения — сразу поверх кубика, под стрелки и обзор:
    // это вспышка вокруг того, в кого только что вошёл мастер.
    this.drawPossessions(nowMs);
    this.drawArrows(time);
    // Обзор — мягкая маска поверх мира: она гасит всё, что куб сейчас не видит.
    // Памяти о пройденном нет: комнату видно, только пока она в круге зрения.
    this.drawFog();
    // Пыль и глаза пустоты — сразу над маской: вокруг комнаты темно, и только
    // в этой темноте что-то живёт.
    this.drawVoidDust(nowMs);
    // Радио и панель замка стоят в клетках, куда нельзя ступить: полигон
    // зрения такие клетки не накрывает, и маска съела бы их целиком. Поэтому
    // они идут поверх неё — но только там, где рядом есть свет: прозрачность
    // берётся у соседних клеток, а невидимое так и остаётся чёрным.
    this.drawRadio(time, nowMs);
    this.drawLockPad(time, nowMs);
    // Мебель — не декорация на чёрном поле: обратно кладём на неё ту же тьму
    // обзора, чтобы видно было ровно тот кусок, который попадает в круг зрения.
    this.shadeFurniture();
    // Барьер виден всегда — он светится сквозь темноту и сквозь стены, пока
    // ворота закрыты: это ориентир, а не декорация. Второй барьер — такой же.
    this.drawBarrier(time, nowMs);
    this.drawBarrier2(time, nowMs);
    // Комета смерти — поверх обзора: летящий куб и его хвост видны всегда, как
    // бы далеко ни унесло кубик от того места, где его настигли.
    this.drawComets(nowMs);
    this.drawFlash();
    this.drawExposure();
    this.drawDeathLabels(nowMs);
    this.drawChats();
    // Телевизор — самый верхний слой карты: корпус и его текст идут поверх
    // пола, маски обзора, кубиков, надписей и реплик. Мастер может увести его в
    // любую точку, и он не должен ни под кем оказываться.
    this.drawTvMoveTarget(nowMs);
    this.drawTv(time, nowMs);
    this.drawTvMessage(nowMs);
    // Сущность висит в пустоте над мостом: она светится и потому видна поверх
    // обзора — как и её реплика.
    this.drawEntity(time, nowMs);
    this.drawLaserDeath(nowMs);
    this.drawEntityText(nowMs);
    // Знак «?» — поверх вообще всего: он висит на корпусе мебели, лицом к
    // игроку, и его не должен закрашивать ни обзор, ни барьер, ни реплика.
    this.drawFurnitureMarks(time);
    // Разряд молнии мастера — самый верхний слой: убийство должно читаться
    // даже тогда, когда кубик стоит под телевизором или под сущностью.
    this.drawLightning(nowMs);
  }

  // ------------------------------------------------------------------- pieces

  private drawRoomFloor(): void {
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;

    ctx.save();
    // Мир начинается выше нуля: мост и белый шум живут в отрицательных y.
    for (let y = Math.floor(GAME_WORLD.minY); y < GAME_WORLD.maxY; y += 1) {
      for (let x = GAME_WORLD.minX; x < GAME_WORLD.maxX; x += 1) {
        // Радио стоит на полу второй комнаты: под ним тоже пол, иначе в стене
        // комнаты появлялся вырез, а само радио висело в пустоте.
        if (!isFloorCell(x, y)) continue;
        const alpha = this.cellAlpha(x, y);
        if (alpha <= 0) continue;
        const sx = this.screenX(x);
        const sy = this.screenY(y);
        if (sx > this.width || sy > this.height || sx + cell < 0 || sy + cell < 0) continue;

        ctx.globalAlpha = alpha;

        if (isCorridorCell(x, y) || isLockCorridorCell(x, y)) {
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
    // берём максимум, чтобы маска обзора не «съедала» границу комнаты.
    const alphaAt = (cx: number, cy: number): number => (isFloorCell(cx, cy) ? this.cellAlpha(cx, cy) : 0);

    // Верхняя граница мира отрицательная (над комнатой B висит телевизор),
    // поэтому стартуем с целой клетки: иначе сетка съезжает на полклетки.
    for (let y = Math.floor(GAME_WORLD.minY); y < GAME_WORLD.maxY; y += 1) {
      for (let x = GAME_WORLD.minX; x < GAME_WORLD.maxX; x += 1) {
        if (!isFloorCell(x, y)) continue;
        const own = alphaAt(x, y);
        if (own <= 0) continue;

        // Внутренние (тонкие) рёбра рисуем один раз — с востока и с юга.
        if (isFloorCell(x + 1, y)) drawEdge(x + 1, y, x + 1, y + 1, false, Math.max(own, alphaAt(x + 1, y)));
        if (isFloorCell(x, y + 1)) drawEdge(x, y + 1, x + 1, y + 1, false, Math.max(own, alphaAt(x, y + 1)));

        // Внешние (жирные) рёбра — там, где пространство заканчивается.
        if (!isFloorCell(x - 1, y)) drawEdge(x, y, x, y + 1, true, own);
        if (!isFloorCell(x, y - 1)) drawEdge(x, y, x + 1, y, true, own);
        if (!isFloorCell(x, y + 1)) drawEdge(x, y + 1, x + 1, y + 1, true, own);
        if (!isFloorCell(x + 1, y)) drawEdge(x + 1, y, x + 1, y + 1, true, own);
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
    const time = performance.now() / 1000;

    // Пятаки возрождения: по одному на каждого игрока.
    const pads: Array<{ cell: GameCell; key: string; fallback: string }> = GAME_PLAYER_IDS.map((pid) => ({
      cell: GAME_SPAWNS[pid],
      key: `p${pid}`,
      fallback: '#7a8296',
    }));

    for (const { cell: spawn, key, fallback } of pads) {
      const view = this.views.get(key);
      const color = view?.color ?? fallback;
      const alpha = this.cellAlpha(spawn.x, spawn.y);
      if (alpha <= 0) continue;
      const sx = this.screenX(spawn.x);
      const sy = this.screenY(spawn.y);
      const cx = sx + cell / 2;
      const cy = sy + cell / 2;
      // Пустой пятак «ждёт» хозяина и горит чуть теплее: по нему видно, что
      // кубик не стоит на месте возрождения.
      const waiting = view ? clamp01(view.dim) : 1;
      const breathe = 0.5 + 0.5 * Math.sin(time * 0.9 + spawn.y * 1.7);

      ctx.save();
      ctx.globalAlpha = alpha;

      // 1. Тёмная клетка с оттенком владельца.
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, cell * 0.72);
      grad.addColorStop(0, this.withAlpha(color, 0.16 + 0.06 * waiting));
      grad.addColorStop(0.62, this.withAlpha(color, 0.06));
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(sx, sy, cell, cell);

      // 2. Тонкое кольцо и две медленные дуги: пятак читается как «место
      //    возврата», а не как ещё одна клетка сетки.
      ctx.strokeStyle = this.withAlpha(color, 0.3 + 0.14 * waiting);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, cell * 0.31, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = this.withAlpha(color, 0.5 + 0.25 * waiting);
      ctx.lineWidth = Math.max(1, cell * 0.012);
      for (let i = 0; i < 2; i += 1) {
        const spin = time * (0.5 + i * 0.22) + spawn.y * 2 + i * Math.PI;
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.31, spin, spin + 0.55);
        ctx.stroke();
      }

      // 3. Уголки-риски по краям клетки: пятак «закреплён» в сетке.
      const inset = cell * 0.1;
      const tick = Math.max(3, cell * 0.06);
      ctx.strokeStyle = this.withAlpha(color, 0.2 + 0.18 * waiting);
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (const [ox, oy, dx, dy] of [
        [sx + inset, sy + inset, 1, 1],
        [sx + cell - inset, sy + inset, -1, 1],
        [sx + inset, sy + cell - inset, 1, -1],
        [sx + cell - inset, sy + cell - inset, -1, -1],
      ] as const) {
        ctx.moveTo(ox + dx * tick, oy);
        ctx.lineTo(ox, oy);
        ctx.lineTo(ox, oy + dy * tick);
      }
      ctx.stroke();

      // 4. Пылинки, всплывающие из пятака: три частицы по кругу, каждая со
      //    своей фазой — движение есть, шума нет.
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 3; i += 1) {
        const phase = (time * 0.34 + i / 3 + spawn.y * 0.13) % 1;
        const fade = Math.sin(Math.PI * phase) * (0.28 + 0.3 * waiting);
        const angle = i * 2.1 + spawn.x + time * 0.25;
        const radius = cell * (0.16 + 0.14 * Math.sin(phase * 3.1 + i));
        const px = cx + Math.cos(angle) * radius;
        const py = cy + Math.sin(angle) * radius * 0.55 - phase * cell * 0.42;
        ctx.globalAlpha = alpha * fade;
        ctx.fillStyle = this.mix(color, '#ffffff', 0.55);
        const size = Math.max(1, cell * 0.014);
        ctx.fillRect(px - size / 2, py - size / 2, size, size);
      }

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

      // 5.5. Нажатая плита живёт: по её кромке бегут короткие разряды — тот же
      //      язык, что у молнии Мастера, только шёпотом.
      if (level > 0.22) {
        const slice = Math.floor(time * 20);
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 2; i += 1) {
          const boltSeed = id.charCodeAt(0) * 13 + slice * 7 + i * 31;
          const edge = Math.floor(hash01(boltSeed) * 4);
          const corners: Array<[number, number]> = [
            [x0, y0],
            [x0 + w, y0],
            [x0 + w, y0 + h],
            [x0, y0 + h],
          ];
          const a = corners[edge];
          const b = corners[(edge + 1) % 4];
          const tree = boltTree(
            { x: a[0], y: a[1] },
            { x: b[0], y: b[1] },
            { depth: 3, jag: 0.3, branchChance: 0, seed: boltSeed }
          );
          strokeBolt(ctx, tree, {
            width: Math.max(0.6, cell * 0.011),
            color: '#cfe8ff',
            core: '#ffffff',
            alpha: 0.42 * level,
          });
        }
        ctx.globalCompositeOperation = 'source-over';
      }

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

  /**
   * Куда смотрят глаза: экранная точка ближайшего к корпусу кубика. Зрачки всех
   * глаз ведут к ней. Если кубиков в комнате нет вовсе, телевизор смотрит за
   * курсором мастера — в пустоту он не таращится.
   */
  private tvEyeTarget(rect: { x: number; y: number; w: number; h: number }): { x: number; y: number } {
    const anchor = this.tvAnchor();
    let best: PlayerView | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const view of this.views.values()) {
      const distance = Math.hypot(view.x - anchor.x, view.y - anchor.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = view;
      }
    }
    if (best) {
      return { x: this.screenX(best.x), y: this.screenY(best.y) };
    }
    return {
      x: rect.x + rect.w / 2 + this.tvLook.x * rect.w,
      y: rect.y + rect.h / 2 + this.tvLook.y * rect.h,
    };
  }

  /**
   * Прицел перелёта: мастер выбрал «Движение» и водит курсором по карте.
   * Показываем пунктир от корпуса к точке, призрак корпуса в натуральную
   * величину и перекрестие — видно и откуда, и куда, ещё до клика.
   */
  private drawTvMoveTarget(nowMs: number): void {
    if (!this.tvMoveMode) return;
    const ctx = this.ctx;
    const cellPx = this.cell * this.zoom;
    const anchor = this.tvAnchor();
    const fromX = this.screenX(anchor.x);
    const fromY = this.screenY(anchor.y);
    const w = GAME_TV_RECT.w * cellPx;
    const h = GAME_TV_RECT.h * cellPx;

    ctx.save();
    ctx.setLineDash([5, 6]);
    ctx.lineWidth = 1;
    // Сам корпус подчёркнут: видно, откуда полетит.
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.strokeRect(fromX - w / 2, fromY - h / 2, w, h);

    const target = this.tvMoveHover;
    if (target) {
      const toX = this.screenX(target.x);
      const toY = this.screenY(target.y);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.3)';
      ctx.beginPath();
      ctx.moveTo(fromX, fromY);
      ctx.lineTo(toX, toY);
      ctx.stroke();

      // Призрак корпуса: там он окажется после перелёта.
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(toX - w / 2, toY - h / 2, w, h);

      // Перекрестие по центру — точка выбирается точная, не клетка.
      const arm = Math.max(8, cellPx * 0.22);
      const blink = 0.55 + 0.35 * Math.sin(nowMs / 190);
      ctx.setLineDash([]);
      ctx.globalAlpha = blink;
      ctx.beginPath();
      ctx.moveTo(toX - arm, toY);
      ctx.lineTo(toX + arm, toY);
      ctx.moveTo(toX, toY - arm);
      ctx.lineTo(toX, toY + arm);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(toX, toY, arm * 0.42, 0, Math.PI * 2);
      ctx.stroke();

      // Подпись: сколько продлится полёт (и что это точка, а не клетка).
      const size = clamp(cellPx * 0.2, 10, 14);
      ctx.font = `500 ${size}px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.fillText('полёт 2 с', toX, toY + h / 2 + size * 0.5);
    }
    ctx.restore();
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
      speaking: this.tvSpeaking ? 1 : 0,
      // Глаза смотрят на ближайшего игрока: не на курсор, а на того, кто рядом.
      target: this.tvEyeTarget(rect),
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
      // Шрифт игрока не меняем: у него по-прежнему Inter. Рамки нет вовсе —
      // ни плашки, ни обводки, ни полоски сверху: над кубиком висит голая
      // строка его цвета.
      ctx.font = `500 ${size}px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';

      const lines = this.wrapPlain(chat.text, Math.min(this.width * 0.42, cellPx * 4.2));
      const lineHeight = size * 1.25;

      // Читаемость без плашки держит тень: сначала та же строка тёмным
      // ореолом, потом цветом — так буквы видны и на светлом полу, и на
      // пёстрой карте, но под текстом нет ни одного прямоугольника.
      ctx.shadowColor = 'rgba(0, 0, 0, 0.95)';
      ctx.shadowBlur = size * 0.6;
      ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
      for (const [index, line] of lines.entries()) {
        ctx.fillText(line, cx, cy - (lines.length - 1 - index) * lineHeight);
      }
      ctx.shadowBlur = size * 0.2;
      ctx.fillStyle = chat.color;
      for (const [index, line] of lines.entries()) {
        ctx.fillText(line, cx, cy - (lines.length - 1 - index) * lineHeight);
      }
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

    // Текст закреплён сбоку корпуса и упирается в правую стену комнаты: дальше
    // длины комнаты он не идёт и в пустоту за картой не уезжает. Ширину блока
    // при этом держим в разумных пределах — корпус теперь летает по всей карте,
    // и упереться ему «всей комнатой» в экран нельзя.
    const margin = clamp(this.width * 0.03, 12, 40);
    const gap = Math.max(12, size * 0.8);
    const roomRight = Math.min(this.screenX(GAME_ROOM_B_X + GAME_ROOM_SIZE), this.width) - margin;
    const rightEdge = tvRect.x + tvRect.w + gap;
    let blockEdge: number;
    let blockWidth: number;
    let leftAligned: boolean;
    // Полторы дюжины «эм» на строку: длинную реплику переносим, а не растягиваем
    // в сторону от корпуса до самой стены.
    const maxBlock = size * 16;
    if (roomRight - rightEdge >= 90) {
      leftAligned = true;
      blockEdge = rightEdge;
      blockWidth = Math.min(roomRight - rightEdge, maxBlock);
    } else {
      // Справа места нет (камеру увели) — уходим влево от корпуса.
      leftAligned = false;
      blockEdge = tvRect.x - gap;
      blockWidth = Math.min(
        Math.max(90, blockEdge - Math.max(margin, this.screenX(GAME_ROOM_B_X) + margin)),
        maxBlock
      );
    }

    // Шрифт и начертание — как у надписи «Доступ / заблокирован»: та же
    // рукописная гарнитура, поэтому буквы выглядят так же криво и от руки.
    // Разрядку держим маленькой: у рукописного шрифта большие пробелы между
    // буквами сразу читаются как «набрано в редакторе».
    const tracking = size * 0.05;
    ctx.save();
    ctx.font = `400 ${size * NPC_FONT_SCALE}px ${NPC_FONT}`;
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
    // staring: каждая буква плывёт по синусоиде и мелко дрожит — своя фаза у
    // каждой, поэтому строка «дышит» волной, а не прыгает целиком.
    const stare = clamp(this.tvStare, 0, 1);
    const waveLength = Math.max(14, size * 1.9);
    const waveAmp = size * 0.26 * stare;
    const jitterAmp = size * 0.07 * stare;

    // Сколько букв напечатано до строки: от этого момента строка и вылетает.
    let charsBefore = 0;
    const lineStarts = lines.map((line) => {
      const start = charsBefore;
      charsBefore += line.segments.reduce((sum, segment) => sum + segment.text.length, 0);
      return start;
    });

    lines.forEach((line, index) => {
      const offsetX = shake * Math.sin(nowMs / 37 + index * 1.7) * 2.1;
      const offsetY = shake * Math.cos(nowMs / 29 + index * 2.3) * 1.4;
      // Текст закреплён сбоку корпуса и вылетает из-за него: строка выезжает
      // от края экрана наружу под своим наклоном и постепенно встаёт ровно.
      const bornAt = message.startedAt + lineStarts[index] * GAME_TV_TYPE_MS;
      const fly = clamp01((serverNow - bornAt) / TV_LINE_FLY_MS);
      const ease = 1 - Math.pow(1 - fly, 3);
      // Наклон у каждой строки свой, но не такой, чтобы конец строки залезал
      // на соседнюю: длинная строка наклоняется меньше короткой.
      const tiltLimit = Math.atan((lineHeight * 0.34) / Math.max(1, line.width));
      const tilt = clamp(
        Math.sin(message.id * 1.7 + index * 2.3) * TV_LINE_TILT_MAX * (1.25 - 0.25 * ease),
        -tiltLimit,
        tiltLimit
      );
      const slide = (1 - ease) * Math.min(lineHeight, size * 1.9);

      ctx.save();
      // Точка вращения — край строки у корпуса: наклон читается как «вылет из
      // экрана», а не как поворот всего блока вокруг середины.
      ctx.translate(blockEdge + offsetX + (leftAligned ? -slide : slide), top + index * lineHeight + offsetY);
      ctx.rotate(tilt);
      let x = leftAligned ? 0 : -line.width;

      for (const segment of line.segments) {
        ctx.globalAlpha = alpha * (0.25 + 0.75 * ease);
        // По букве, как в надписи о смерти: разрядка и мягкое свечение дают
        // ту же гладкость контура.
        for (const char of segment.text) {
          // Волна бежит вдоль строки слева направо и во времени.
          const phase = x / waveLength - nowMs / 260 + index * 0.9;
          const waveY = stare > 0.01 ? Math.sin(phase) * waveAmp : 0;
          const waveX = stare > 0.01 ? Math.cos(phase * 0.7) * waveAmp * 0.25 : 0;
          const jitterX = stare > 0.01 ? Math.sin(nowMs / 33 + x * 0.11 + index) * jitterAmp : 0;
          const jitterY = stare > 0.01 ? Math.cos(nowMs / 27 + x * 0.09) * jitterAmp : 0;
          ctx.fillStyle = segment.color;
          ctx.shadowColor =
            shake > 0.05
              ? 'rgba(255, 70, 74, 0.55)'
              : stare > 0.05
                ? 'rgba(214, 232, 255, 0.6)'
                : this.withAlpha(segment.color, 0.5);
          ctx.shadowBlur = size * (shake > 0.05 ? 0.7 : 0.45);
          ctx.fillText(char, x + waveX + jitterX, waveY + jitterY);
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
          ctx.fillRect(x + tracking * 0.5, -size * 0.62, size * 0.34, size * 0.72);
        }
      }
      ctx.restore();
    });

    ctx.restore();
  }

  // ------------------------------------------------------------- мост и шум

  /**
   * Мост через пустоту: шесть клеток вверх от третьей комнаты. Пол под ними
   * рисует общий слой, здесь только то, что делает их мостом — доски, боковые
   * перила и свечение по кромке. Шестая клетка — белый шум: там перила
   * обрываются, и доски уходят в свет.
   */
  private drawBridge(time: number, nowMs: number): void {
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;

    for (const y of GAME_BRIDGE_YS) {
      const alpha = this.cellAlpha(GAME_BRIDGE_X, y);
      if (alpha <= 0) continue;
      const sx = this.screenX(GAME_BRIDGE_X);
      const sy = this.screenY(y);
      if (sx + cell < 0 || sy + cell < 0 || sx > this.width || sy > this.height) continue;
      const noise = y === GAME_BRIDGE_YS[GAME_BRIDGE_YS.length - 1];

      ctx.save();
      ctx.globalAlpha = alpha;

      if (noise) {
        this.drawNoiseCell(sx, sy, cell, time, alpha);
        ctx.restore();
        continue;
      }

      // Доски: три поперечные линии на клетку, едва заметные.
      ctx.strokeStyle = 'rgba(190, 210, 240, 0.1)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let plank = 1; plank <= 3; plank += 1) {
        const py = this.crisp(sy + (cell * plank) / 4);
        ctx.moveTo(sx + 2, py);
        ctx.lineTo(sx + cell - 2, py);
      }
      ctx.stroke();

      // Перила: две светлые линии по бокам, они и читаются как «мост».
      const rail = ctx.createLinearGradient(sx, sy, sx, sy + cell);
      rail.addColorStop(0, 'rgba(214, 232, 255, 0.5)');
      rail.addColorStop(0.5, 'rgba(186, 208, 240, 0.24)');
      rail.addColorStop(1, 'rgba(214, 232, 255, 0.5)');
      ctx.strokeStyle = rail;
      ctx.lineWidth = Math.max(1, cell * 0.022);
      ctx.beginPath();
      ctx.moveTo(this.crisp(sx + cell * 0.06), sy);
      ctx.lineTo(this.crisp(sx + cell * 0.06), sy + cell);
      ctx.moveTo(this.crisp(sx + cell * 0.94), sy);
      ctx.lineTo(this.crisp(sx + cell * 0.94), sy + cell);
      ctx.stroke();

      // Стойки перил: короткие перекладины наружу.
      ctx.strokeStyle = 'rgba(205, 226, 255, 0.16)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let post = 0; post < 2; post += 1) {
        const py = sy + cell * (0.28 + post * 0.44);
        ctx.moveTo(sx + cell * 0.06, py);
        ctx.lineTo(sx - cell * 0.06, py);
        ctx.moveTo(sx + cell * 0.94, py);
        ctx.lineTo(sx + cell * 1.06, py);
      }
      ctx.stroke();

      ctx.restore();
    }
  }

  /** Белый шум на конце моста: рябь, свечение и рамка, которая «дышит». */
  private drawNoiseCell(sx: number, sy: number, cell: number, time: number, alpha: number): void {
    const ctx = this.ctx;
    const tile = this.noiseTile(Math.floor(time * 14) % 4);

    ctx.save();
    ctx.globalAlpha = alpha * 0.9;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tile, sx + 1, sy + 1, cell - 2, cell - 2);

    // Мягкая вспышка поверх и по краю: шум не растворяется в темноте, а светит.
    ctx.globalCompositeOperation = 'lighter';
    const glow = ctx.createRadialGradient(
      sx + cell / 2,
      sy + cell / 2,
      0,
      sx + cell / 2,
      sy + cell / 2,
      cell * 0.85
    );
    const breathe = 0.5 + 0.5 * Math.sin(time * 2.1);
    glow.addColorStop(0, `rgba(236, 246, 255, ${0.3 + 0.12 * breathe})`);
    glow.addColorStop(0.6, 'rgba(200, 226, 255, 0.08)');
    glow.addColorStop(1, 'rgba(200, 226, 255, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(sx - cell * 0.3, sy - cell * 0.3, cell * 1.6, cell * 1.6);

    ctx.strokeStyle = `rgba(244, 250, 255, ${0.35 + 0.25 * breathe})`;
    ctx.lineWidth = Math.max(1, cell * 0.02);
    ctx.strokeRect(sx + cell * 0.04, sy + cell * 0.04, cell * 0.92, cell * 0.92);
    ctx.restore();
  }

  /** Кадры белого шума: четыре канвы под размер клетки, собранные один раз. */
  private noiseTiles: Array<HTMLCanvasElement | null> = [null, null, null, null];
  private noiseTileSize = 0;

  private noiseTile(index: number): HTMLCanvasElement {
    const size = Math.max(16, Math.round(this.cell * this.zoom));
    if (this.noiseTileSize !== size) {
      this.noiseTileSize = size;
      this.noiseTiles = [null, null, null, null];
    }
    const cached = this.noiseTiles[index];
    if (cached) return cached;

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const nctx = canvas.getContext('2d');
    if (nctx) {
      // Пиксель в пиксель: шум должен быть зерном, а не мозаикой из квадратов.
      // Канва собирается один раз на размер, поэтому в кадре только `drawImage`.
      const image = typeof nctx.createImageData === 'function' ? nctx.createImageData(size, size) : null;
      if (image?.data) {
        for (let i = 0; i < size * size; i += 1) {
          const value = Math.floor(hash01(i * 1.7 + index * 97.1) * 255);
          image.data[i * 4] = value;
          image.data[i * 4 + 1] = value;
          image.data[i * 4 + 2] = value;
          image.data[i * 4 + 3] = 255;
        }
        nctx.putImageData(image, 0, 0);
      } else {
        // Заглушка без ImageData (тесты рендерера): тот же шум по пикселям.
        for (let y = 0; y < size; y += 1) {
          for (let x = 0; x < size; x += 1) {
            const value = Math.floor(hash01(x * 31.7 + y * 12.3 + index * 97.1) * 255);
            nctx.fillStyle = `rgb(${value},${value},${value})`;
            nctx.fillRect(x, y, 1, 1);
          }
        }
      }
    }
    this.noiseTiles[index] = canvas;
    return canvas;
  }

  // ------------------------------------------------------------------ радио

  /**
   * Старинное радио в углу второй комнаты. Корпус — тёплое дерево, на экранчике
   * бегут волны, в углу мигает лампочка: она и передаёт Морзе. Пока передача
   * не началась, радио тёмное.
   *
   * Две мелочи, которые мастер просил спрятать: наклейка «A1Z26» — маленькая,
   * еле заметная, и выцарапанная ножом «IV» в углу корпуса.
   */
  /**
   * Радио в комнате.
   *
   * Корпус — тот же деревянный ящик, но лицевая панель повторяет интерфейс:
   * сверху шкала на десять каналов с красной линией настройки, под ней
   * маленький экранчик с белым шумом. Настроились на живой канал — шум стихает
   * и проступает число. Морзянкой мигает **только лампочка** в углу: экран
   * больше не дёргается вместе с передачей. Тому, кто сидит в интерфейсе,
   * лампочка не мигает вовсе — иначе карта просвечивала бы сквозь затемнение.
   */
  private drawRadio(time: number, nowMs: number): void {
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;
    // Радио стоит на полу второй комнаты: свет берём и у самой клетки, и у
    // соседей — мебель не держит луч, поэтому клетка видна вместе с комнатой.
    const alpha = Math.max(
      this.cellAlpha(GAME_RADIO_CELL.x, GAME_RADIO_CELL.y),
      this.cellAlpha(GAME_RADIO_CELL.x - 1, GAME_RADIO_CELL.y),
      this.cellAlpha(GAME_RADIO_CELL.x, GAME_RADIO_CELL.y + 1),
      this.cellAlpha(GAME_RADIO_CELL.x - 1, GAME_RADIO_CELL.y + 1)
    );
    if (alpha <= 0) return;

    const sx = this.screenX(GAME_RADIO_CELL.x);
    const sy = this.screenY(GAME_RADIO_CELL.y);
    if (sx + cell < 0 || sy + cell < 0 || sx > this.width || sy > this.height) return;

    const radio = this.radio;
    const active = Boolean(radio?.active);
    const lampOn = this.radioLampOn();

    const channel = clamp(Math.round(radio?.channel ?? 0), 0, GAME_RADIO_CHANNELS - 1);
    // Линия настройки догоняет сервер плавно — как и в интерфейсе, где она
    // переезжает на соседний отрезок анимацией, а не прыжком.
    this.radioChannelShown += (channel - this.radioChannelShown) * 0.22;
    if (Math.abs(this.radioChannelShown - channel) < 0.004) this.radioChannelShown = channel;

    // Живой канал и его число считаются из опорного времени: и на карте, и в
    // интерфейсе это одно и то же, поэтому экранчик показывает ровно то, что
    // видит тот, кто крутит шкалу.
    const signal = radioSignalAt(radio?.epoch ?? 0, this.serverNow());
    const tuned = active && signal.channel === channel;

    // Корпус занимает клетку целиком — квадрат, вписанный в разметку пола:
    // радио стоит в комнате как шкаф, а не лежит пятном посреди клетки.
    const bx = sx;
    const by = sy;
    const bw = cell;
    const bh = cell;

    ctx.save();
    ctx.globalAlpha = alpha;

    // Корпус: тёплое дерево с мягким верхним бликом.
    const body = ctx.createLinearGradient(bx, by, bx, by + bh);
    body.addColorStop(0, active ? '#3a2718' : '#241811');
    body.addColorStop(0.55, active ? '#2a1b11' : '#1a110c');
    body.addColorStop(1, active ? '#170f0a' : '#100a07');
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, Math.max(1.5, cell * 0.03));
    ctx.fill();
    ctx.strokeStyle = active ? 'rgba(255, 206, 150, 0.28)' : 'rgba(255, 206, 150, 0.12)';
    ctx.lineWidth = 1;
    ctx.stroke();
    // Внутренняя тень по краю: корпус вжат в пол, а не наклеен на него.
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
    ctx.beginPath();
    ctx.roundRect(bx + 1.5, by + 1.5, bw - 3, bh - 3, Math.max(1, cell * 0.02));
    ctx.stroke();

    // Шкала на десять каналов — та же, что в интерфейсе, только в клетку.
    const scaleX = bx + bw * 0.1;
    const scaleY = by + bh * 0.1;
    const scaleW = bw * 0.72;
    const scaleH = bh * 0.14;
    ctx.fillStyle = active ? 'rgba(5, 22, 17, 0.96)' : 'rgba(9, 12, 10, 0.9)';
    ctx.beginPath();
    ctx.roundRect(scaleX, scaleY, scaleW, scaleH, Math.max(1, cell * 0.02));
    ctx.fill();
    ctx.strokeStyle = active ? 'rgba(150, 255, 214, 0.24)' : 'rgba(150, 255, 214, 0.1)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const slot = scaleW / GAME_RADIO_CHANNELS;
    const gap = Math.max(0.7, slot * 0.18);
    for (let index = 0; index < GAME_RADIO_CHANNELS; index += 1) {
      const near = Math.abs(index - this.radioChannelShown) < 0.5;
      ctx.globalAlpha = alpha * (near ? 0.5 : 0.2);
      ctx.fillStyle = active ? '#8dffd0' : '#4d5b56';
      ctx.fillRect(scaleX + index * slot + gap / 2, scaleY + gap, slot - gap, scaleH - gap * 2);
    }

    // Красная линия настройки: ползёт по шкале в реальном времени вместе с тем,
    // кто двигает канал в интерфейсе.
    const lineW = Math.max(1.4, cell * 0.02);
    const lineX = scaleX + (this.radioChannelShown + 0.5) * slot;
    ctx.globalAlpha = alpha * (active ? 0.95 : 0.5);
    ctx.fillStyle = active ? '#ff4646' : 'rgba(180, 90, 90, 0.8)';
    ctx.shadowColor = active ? 'rgba(255, 70, 70, 0.85)' : 'rgba(0, 0, 0, 0)';
    ctx.shadowBlur = Math.max(3, cell * 0.08);
    ctx.fillRect(lineX - lineW / 2, scaleY - bh * 0.02, lineW, scaleH + bh * 0.04);
    ctx.shadowBlur = 0;

    // Экранчик: маленький прямоугольник по центру, прямо под шкалой.
    const scrW = bw * 0.44;
    const scrH = bh * 0.24;
    const scrX = bx + (bw - scrW) / 2;
    const scrY = by + bh * 0.34;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = active ? '#061410' : '#050807';
    ctx.beginPath();
    ctx.roundRect(scrX, scrY, scrW, scrH, Math.max(1, cell * 0.02));
    ctx.fill();
    ctx.strokeStyle = active ? 'rgba(150, 255, 214, 0.28)' : 'rgba(150, 255, 214, 0.1)';
    ctx.stroke();

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(scrX, scrY, scrW, scrH, Math.max(1, cell * 0.02));
    ctx.clip();

    if (active) {
      // Белый шум: горстка светлых и тёмных точек, пересобирается каждый кадр.
      const speck = Math.max(1, cell * 0.016);
      ctx.globalAlpha = alpha * (tuned ? 0.2 : 0.5);
      for (let index = 0; index < 26; index += 1) {
        const px = scrX + Math.random() * scrW;
        const py = scrY + Math.random() * scrH;
        ctx.fillStyle = Math.random() < 0.5 ? '#bfffe4' : '#0c3b2c';
        ctx.fillRect(px, py, speck, speck);
      }
      if (tuned) {
        // Живой канал: число проступает сквозь стихший шум.
        const fontPx = scrH * 0.84;
        ctx.globalAlpha = alpha;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = `700 ${fontPx}px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif`;
        ctx.fillStyle = '#c9ffe6';
        ctx.shadowColor = 'rgba(120, 255, 200, 0.9)';
        ctx.shadowBlur = Math.max(2, cell * 0.07);
        ctx.fillText(String(signal.value).padStart(2, '0'), scrX + scrW / 2, scrY + scrH * 0.54);
        ctx.shadowBlur = 0;
      }
    } else {
      // Выключенное радио: только слабый отсвет стекла.
      const sheen = ctx.createLinearGradient(scrX, scrY, scrX + scrW, scrY + scrH);
      sheen.addColorStop(0, 'rgba(200, 226, 255, 0.05)');
      sheen.addColorStop(0.45, 'rgba(200, 226, 255, 0.015)');
      sheen.addColorStop(1, 'rgba(200, 226, 255, 0)');
      ctx.fillStyle = sheen;
      ctx.fillRect(scrX, scrY, scrW, scrH);
    }

    // Сетка экрана: тонкие горизонтальные линии, как у старых трубок.
    ctx.globalAlpha = alpha * 0.16;
    ctx.strokeStyle = 'rgba(190, 255, 226, 0.5)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let line = 1; line < 3; line += 1) {
      const ly = this.crisp(scrY + (scrH * line) / 3);
      ctx.moveTo(scrX, ly);
      ctx.lineTo(scrX + scrW, ly);
    }
    ctx.stroke();
    ctx.restore();

    // Динамик: решётка из вертикальных штрихов внизу слева.
    ctx.globalAlpha = alpha * 0.5;
    ctx.strokeStyle = 'rgba(255, 226, 190, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const grille = { x: bx + bw * 0.1, y: by + bh * 0.66, w: bw * 0.34, h: bh * 0.2 };
    for (let slat = 0; slat <= 6; slat += 1) {
      const gx = this.crisp(grille.x + (grille.w * slat) / 6);
      ctx.moveTo(gx, grille.y);
      ctx.lineTo(gx, grille.y + grille.h);
    }
    ctx.stroke();

    // Ручка настройки справа внизу — повторяет канал, но уже как стрелка.
    ctx.globalAlpha = alpha * 0.65;
    const knobX = bx + bw * 0.82;
    const knobY = by + bh * 0.76;
    const knobR = Math.max(2, cell * 0.045);
    const knob = ctx.createRadialGradient(knobX - knobR * 0.3, knobY - knobR * 0.3, 0, knobX, knobY, knobR);
    knob.addColorStop(0, '#6b5238');
    knob.addColorStop(1, '#221709');
    ctx.fillStyle = knob;
    ctx.beginPath();
    ctx.arc(knobX, knobY, knobR, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 226, 190, 0.3)';
    ctx.stroke();
    const dial = -Math.PI / 2 + (this.radioChannelShown / Math.max(1, GAME_RADIO_CHANNELS - 1) * 2 - 1) * (Math.PI * 0.72);
    ctx.beginPath();
    ctx.moveTo(knobX, knobY);
    ctx.lineTo(knobX + Math.cos(dial) * knobR * 0.8, knobY + Math.sin(dial) * knobR * 0.8);
    ctx.stroke();

    // Лампочка в правом верхнем углу корпуса: морзянкой мигает только она.
    const lampX = bx + bw * 0.92;
    const lampY = by + bh * 0.055;
    const lampR = Math.max(1.5, cell * 0.026);
    if (lampOn) {
      ctx.globalCompositeOperation = 'lighter';
      const halo = ctx.createRadialGradient(lampX, lampY, 0, lampX, lampY, lampR * 4.2);
      halo.addColorStop(0, 'rgba(255, 226, 150, 0.95)');
      halo.addColorStop(0.45, 'rgba(255, 176, 90, 0.35)');
      halo.addColorStop(1, 'rgba(255, 140, 60, 0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(lampX, lampY, lampR * 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#fff4cf';
    } else {
      ctx.fillStyle = active ? 'rgba(122, 62, 32, 0.85)' : 'rgba(74, 40, 24, 0.7)';
    }
    ctx.beginPath();
    ctx.arc(lampX, lampY, lampR, 0, Math.PI * 2);
    ctx.fill();

    // Наклейка «A1Z26»: обрывок бумаги под экранчиком, между динамиком и ручкой.
    ctx.globalAlpha = alpha * 0.42;
    const stickerW = bw * 0.3;
    const stickerH = bh * 0.11;
    const stickerX = bx + bw * 0.48;
    const stickerY = by + bh * 0.63;
    ctx.save();
    ctx.translate(stickerX + stickerW / 2, stickerY + stickerH / 2);
    ctx.rotate(-0.1);
    ctx.fillStyle = 'rgba(238, 230, 208, 0.8)';
    ctx.fillRect(-stickerW / 2, -stickerH / 2, stickerW, stickerH);
    // Потрёпанный край: снизу бумага будто оторвана.
    ctx.fillStyle = 'rgba(238, 230, 208, 0.45)';
    ctx.fillRect(-stickerW * 0.44, stickerH * 0.5, stickerW * 0.2, stickerH * 0.22);
    ctx.fillStyle = 'rgba(28, 22, 16, 0.9)';
    ctx.font = `700 ${Math.max(3.2, cell * 0.07)}px "Inter", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('A1Z26', 0, stickerH * 0.06);
    ctx.restore();

    // «IV», выцарапанная ножом на дереве: внизу по центру, на пустом месте.
    ctx.globalAlpha = alpha * 0.55;
    ctx.strokeStyle = 'rgba(226, 214, 196, 0.75)';
    ctx.lineWidth = Math.max(0.7, cell * 0.012);
    ctx.beginPath();
    const carveX = bx + bw * 0.44;
    const carveY = by + bh * 0.86;
    const carveH = bh * 0.12;
    const carveW = bw * 0.026;
    // I
    ctx.moveTo(carveX, carveY);
    ctx.lineTo(carveX + 1, carveY + carveH);
    // V — двумя ломаными линиями, будто прорезано дважды.
    ctx.moveTo(carveX + carveW * 1.4, carveY);
    ctx.lineTo(carveX + carveW * 1.9, carveY + carveH * 0.9);
    ctx.lineTo(carveX + carveW * 2.6, carveY - carveH * 0.08);
    ctx.moveTo(carveX + carveW * 1.6, carveY - carveH * 0.05);
    ctx.lineTo(carveX + carveW * 2.05, carveY + carveH * 1.02);
    ctx.stroke();

    // Пара царапин вокруг цифры — след ножа.
    ctx.globalAlpha = alpha * 0.22;
    ctx.beginPath();
    ctx.moveTo(carveX - carveW * 0.6, carveY + carveH * 0.3);
    ctx.lineTo(carveX - carveW * 0.1, carveY + carveH * 0.42);
    ctx.moveTo(carveX + carveW * 2.4, carveY + carveH * 0.7);
    ctx.lineTo(carveX + carveW * 3.1, carveY + carveH * 0.55);
    ctx.stroke();

    ctx.restore();
  }

  // ------------------------------------------------------------------- замок

  /**
   * Полуклетка с кодовым замком: панель висит в пустоте над клеткой перед
   * вторым барьером. Она декоративная — ходить по ней нельзя, — но именно на
   * неё мастер жмёт, чтобы увидеть, что вводит игрок.
   */
  private drawLockPad(time: number, nowMs: number): void {
    const ctx = this.ctx;
    const rect = this.lockPadRect();
    if (rect.x + rect.w < 0 || rect.y + rect.h < 0 || rect.x > this.width || rect.y > this.height) {
      return;
    }
    const alpha = Math.max(
      this.cellAlpha(GAME_LOCK_PAD_CELL.x, GAME_LOCK_PAD_CELL.y),
      this.cellAlpha(GAME_LOCK_PAD_CELL.x - 1, GAME_LOCK_PAD_CELL.y)
    );
    if (alpha <= 0) return;

    const lock = this.lock;
    const solved = Boolean(lock?.solved);
    const typing = Boolean(lock?.owner);
    const cell = this.cell * this.zoom;

    ctx.save();
    ctx.globalAlpha = alpha;

    // Пластина панели: тёмный металл, скруглённые края, тонкая рамка.
    const plate = ctx.createLinearGradient(rect.x, rect.y, rect.x, rect.y + rect.h);
    plate.addColorStop(0, '#1b2027');
    plate.addColorStop(0.5, '#12161b');
    plate.addColorStop(1, '#0a0d10');
    ctx.fillStyle = plate;
    ctx.beginPath();
    ctx.roundRect(rect.x, rect.y, rect.w, rect.h, Math.max(2, cell * 0.03));
    ctx.fill();
    ctx.strokeStyle = solved ? 'rgba(120, 240, 180, 0.45)' : 'rgba(190, 214, 240, 0.26)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Болты по углам.
    ctx.fillStyle = 'rgba(196, 214, 236, 0.3)';
    const bolt = Math.max(1, cell * 0.014);
    for (const [ox, oy] of [
      [rect.x + cell * 0.05, rect.y + cell * 0.045],
      [rect.x + rect.w - cell * 0.05, rect.y + cell * 0.045],
      [rect.x + cell * 0.05, rect.y + rect.h - cell * 0.045],
      [rect.x + rect.w - cell * 0.05, rect.y + rect.h - cell * 0.045],
    ] as const) {
      ctx.beginPath();
      ctx.arc(ox, oy, bolt, 0, Math.PI * 2);
      ctx.fill();
    }

    // Матрица клавиш 3×4: декорация, но читается как настоящий замок.
    const padX = rect.x + rect.w * 0.1;
    const padY = rect.y + rect.h * 0.2;
    const padW = rect.w * 0.5;
    const padH = rect.h * 0.66;
    ctx.strokeStyle = 'rgba(200, 224, 255, 0.24)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let col = 1; col < 3; col += 1) {
      const gx = this.crisp(padX + (padW * col) / 3);
      ctx.moveTo(gx, padY);
      ctx.lineTo(gx, padY + padH);
    }
    for (let row = 1; row < 4; row += 1) {
      const gy = this.crisp(padY + (padH * row) / 4);
      ctx.moveTo(padX, gy);
      ctx.lineTo(padX + padW, gy);
    }
    ctx.stroke();
    ctx.strokeRect(this.crisp(padX), this.crisp(padY), padW, padH);

    // Экранчик замка: четыре точки, пока код не решён.
    const dispX = rect.x + rect.w * 0.66;
    const dispY = rect.y + rect.h * 0.24;
    const dispW = rect.w * 0.26;
    const dispH = rect.h * 0.5;
    ctx.fillStyle = 'rgba(6, 12, 10, 0.95)';
    ctx.fillRect(dispX, dispY, dispW, dispH);
    ctx.strokeStyle = 'rgba(160, 230, 210, 0.28)';
    ctx.strokeRect(this.crisp(dispX), this.crisp(dispY), dispW, dispH);

    if (solved) {
      ctx.fillStyle = 'rgba(120, 250, 190, 0.85)';
      ctx.fillRect(dispX + dispW * 0.18, dispY + dispH * 0.46, dispW * 0.64, Math.max(1, dispH * 0.12));
    } else {
      // Пока вводят — точка мигает, иначе просто ровный тусклый свет.
      const blink = typing ? (Math.floor(nowMs / 380) % 2 === 0 ? 1 : 0.25) : 0.45;
      ctx.fillStyle = `rgba(120, 250, 190, ${0.7 * blink})`;
      const dot = Math.max(1, dispH * 0.16);
      for (let index = 0; index < 4; index += 1) {
        ctx.beginPath();
        ctx.arc(dispX + dispW * (0.22 + index * 0.19), dispY + dispH * 0.5, dot, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Светодиод статуса: красный — заперто, зелёный — открыто.
    const ledX = rect.x + rect.w * 0.86;
    const ledY = rect.y + rect.h * 0.84;
    const ledR = Math.max(1, cell * 0.02);
    const ledColor = solved ? 'rgba(120, 250, 180, ' : 'rgba(255, 96, 96, ';
    ctx.globalCompositeOperation = 'lighter';
    const ledGlow = ctx.createRadialGradient(ledX, ledY, 0, ledX, ledY, ledR * 3.4);
    ledGlow.addColorStop(0, `${ledColor}0.9)`);
    ledGlow.addColorStop(1, `${ledColor}0)`);
    ctx.fillStyle = ledGlow;
    ctx.beginPath();
    ctx.arc(ledX, ledY, ledR * 3.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = solved ? '#b6ffd8' : '#ff9a9a';
    ctx.beginPath();
    ctx.arc(ledX, ledY, ledR, 0, Math.PI * 2);
    ctx.fill();

    // Мастеру: панель под курсором — пунктиром и подсказкой.
    if (this.isDm && this.lockPadHover) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 5]);
      ctx.strokeRect(rect.x - 5, rect.y - 5, rect.w + 10, rect.h + 10);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.35)';
      ctx.font = `500 ${Math.max(8, cell * 0.13)}px "Inter", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(solved ? 'код решён' : 'журнал ввода', rect.x + rect.w / 2, rect.y - 10);
    }

    ctx.restore();
  }

  // ---------------------------------------------------------------- сущность

  /** Центр сущности прямо сейчас: она медленно покачивается в пустоте. */
  private entityCenter(): GameTvPoint {
    const bob = Math.sin((performance.now() / GAME_ENTITY_BOB_MS) * Math.PI * 2) * GAME_ENTITY_BOB;
    return { x: GAME_ENTITY_CENTER.x, y: GAME_ENTITY_CENTER.y + bob };
  }

  /**
   * Видна ли сущность: мастеру — всегда, игроку — только из третьей комнаты
   * и с моста. Раньше хватало «она рядом или говорит», и из-за этого сгусток
   * с репликой выскакивал на секунду даже из второй комнаты, сквозь маску обзора.
   */
  private entityVisible(): boolean {
    // Наблюдатель видит сущность всегда; тот, кто смотрит из кубика (игрок или
    // мастер в перспективе), — только из третьей комнаты и с моста.
    if (this.visionCubeId() === null) return true;
    const me = this.visionView();
    if (!me) return false;
    return isRoomCCell(me.cell.x, me.cell.y) || isBridgeCell(me.cell.x, me.cell.y);
  }

  /**
   * Луч из глаза — штрихами, как всё остальное у сущности и у глаз телевизора.
   *
   * Никаких гладких градиентов и колец: красная дымка под штрихом, веер из
   * трёх-пяти дрожащих белых нитей и редкие тонкие насечки поперёк. Линии
   * пересобираются каждые `LASER_BOIL_MS`, поэтому луч «кипит» от руки, а не
   * светится неоновой трубкой.
   */
  private drawLaserBeam(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    power: number,
    cell: number,
    /** Во сколько раз гуще и толще обычного: широкая волна идёт плотнее. */
    width = 1
  ): void {
    if (power <= 0.01) return;
    const dx = toX - fromX;
    const dy = toY - fromY;
    const len = Math.hypot(dx, dy);
    if (len < 2) return;
    const ctx = this.ctx;
    const slice = Math.floor(performance.now() / LASER_BOIL_MS);
    // Нормаль к лучу: по ней дрожат нити и торчат искры.
    const nx = -dy / len;
    const ny = dx / len;
    const ux = dx / len;
    const uy = dy / len;
    const scale = Math.min(width, 2.4);
    // Нити всегда тонкие: широкая волна — это ПУЧОК штрихов, а не одна толстая
    // труба. Чем толще волна, тем больше нитей и шире красная дымка под ними.
    const core = Math.max(1.2, cell * 0.014 * Math.min(scale, 2));
    const band = cell * 0.02 * scale;
    const wobble = cell * 0.018 * Math.min(scale, 1.6);
    const threads = LASER_THREADS + (scale > 1.5 ? 2 : 0);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Подложка: та же рука, но толще и тусклее — красное свечение под штрихом.
    ctx.strokeStyle = `rgba(255, 72, 62, ${0.32 * power})`;
    ctx.lineWidth = Math.max(2, cell * 0.044 * scale);
    this.traceStroke(fromX, fromY, toX, toY, nx, ny, slice * 131 + 17, wobble * 1.2);

    // Белые нити ствола: веер дрожащих линий поперёк луча.
    ctx.strokeStyle = `rgba(255, 249, 246, ${0.8 * power})`;
    ctx.lineWidth = Math.max(1, core * power);
    for (let i = 0; i < threads; i += 1) {
      const offset = (i / (threads - 1) - 0.5) * 2 * band;
      this.traceStroke(
        fromX + nx * offset,
        fromY + ny * offset,
        toX + nx * offset,
        toY + ny * offset,
        nx,
        ny,
        slice * 977 + i * 613,
        wobble
      );
    }

    // Искры-царапины поперёк ствола: короткие тонкие насечки, как штриховка
    // карандашом. Никаких замкнутых фигур — только открытые чёрточки.
    ctx.strokeStyle = `rgba(255, 186, 172, ${0.42 * power})`;
    ctx.lineWidth = Math.max(1, core * 0.55);
    const scratches = Math.round((LASER_CRACKLES + 2) * Math.min(1.8, scale));
    for (let i = 0; i < scratches; i += 1) {
      const along = 0.06 + strokeNoise(slice * 613 + i * 97) * 0.9;
      const cx = fromX + dx * along;
      const cy = fromY + dy * along;
      const arm = cell * (0.04 + 0.07 * strokeNoise(slice * 311 + i * 53 + 7)) * scale;
      const side = strokeNoise(slice * 149 + i * 29 + 3) < 0.5 ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(
        cx + nx * arm * side + ux * arm * 0.35,
        cy + ny * arm * side + uy * arm * 0.35
      );
      ctx.stroke();
    }

    ctx.restore();
  }

  /** Дрожащая линия луча: семь точек вдоль оси, каждая сдвинута по нормали. */
  private traceStroke(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    nx: number,
    ny: number,
    seed: number,
    wobble: number
  ): void {
    const ctx = this.ctx;
    const steps = 7;
    ctx.beginPath();
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      // Концы держим на оси: луч выходит из глаза и упирается в кубик.
      const shrink = i === 0 || i === steps ? 0.2 : 1;
      const offset = (strokeNoise(seed + i * 137) - 0.5) * 2 * wobble * shrink;
      const x = fromX + (toX - fromX) * t + nx * offset;
      const y = fromY + (toY - fromY) * t + ny * offset;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  /**
   * Вспышка в точке попадания — звёздочка царапин: белые лучи поверх красной
   * подложки, каждый отдельной открытой чёрточкой.
   *
   * Раньше здесь был радиальный градиент: круглый ореол — единственное гладкое
   * пятно во всём штриховом хозяйстве, да ещё и с ободом.
   */
  private drawLaserFlare(x: number, y: number, power: number, cell: number): void {
    if (power <= 0.02) return;
    const ctx = this.ctx;
    const slice = Math.floor(performance.now() / LASER_BOIL_MS);
    const reach = cell * (0.46 * Math.min(1.2, power) + 0.07);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    // Длинные лучи звезды — тонкие, короткие — толще: как нажим пера.
    for (let i = 0; i < LASER_BURST_SCRATCHES; i += 1) {
      const angle = (i / LASER_BURST_SCRATCHES) * Math.PI * 2 + strokeNoise(slice * 47 + i * 13) * 0.7;
      const inner = reach * (0.12 + 0.2 * strokeNoise(slice * 71 + i * 19));
      const outer = reach * (0.55 + 0.45 * strokeNoise(slice * 97 + i * 23));
      const bend = (strokeNoise(slice * 131 + i * 31) - 0.5) * reach * 0.26;
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      ctx.strokeStyle = `rgba(255, 246, 242, ${(0.55 + 0.35 * strokeNoise(slice * 173 + i * 37)) * power})`;
      ctx.lineWidth = Math.max(1, cell * (0.008 + 0.006 * strokeNoise(slice * 211 + i * 43)));
      ctx.beginPath();
      ctx.moveTo(x + ca * inner, y + sa * inner);
      ctx.quadraticCurveTo(
        x + ca * (inner + outer) * 0.5 - sa * bend,
        y + sa * (inner + outer) * 0.5 + ca * bend,
        x + ca * outer,
        y + sa * outer
      );
      ctx.stroke();
    }
    // Красная подложка: те же лучи звезды, но длиннее, тусклее и толще. Каждый
    // луч — отдельная открытая чёрточка, поэтому обода и кольца не возникает.
    ctx.strokeStyle = `rgba(255, 74, 64, ${0.34 * power})`;
    ctx.lineWidth = Math.max(2, cell * 0.026);
    for (let i = 0; i < LASER_BURST_SCRATCHES; i += 1) {
      const angle = (i / LASER_BURST_SCRATCHES) * Math.PI * 2 + strokeNoise(slice * 47 + i * 13) * 0.7;
      const inner = reach * 0.1;
      const outer = reach * (0.75 + 0.35 * strokeNoise(slice * 257 + i * 19));
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      ctx.beginPath();
      ctx.moveTo(x + ca * inner, y + sa * inner);
      ctx.lineTo(x + ca * outer, y + sa * outer);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Передний край волны — пучок коротких царапин вокруг кончика, а не кольцо.
   * Свет идёт по лучу рваной вспышкой: линии торчат в стороны и кипят.
   */
  private drawLaserCrest(x: number, y: number, power: number, cell: number, spread = 1): void {
    if (power <= 0.02) return;
    const ctx = this.ctx;
    const slice = Math.floor(performance.now() / LASER_BOIL_MS);
    const reach = cell * 0.22 * spread;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.strokeStyle = `rgba(255, 246, 242, ${0.8 * power})`;
    ctx.lineWidth = Math.max(1, cell * 0.011 * Math.min(1.6, spread));
    for (let i = 0; i < LASER_CREST_SCRATCHES; i += 1) {
      const angle = (i / LASER_CREST_SCRATCHES) * Math.PI * 2 + strokeNoise(slice * 53 + i * 11) * 1.2;
      const inner = reach * (0.1 + 0.25 * strokeNoise(slice * 29 + i * 7));
      const outer = reach * (0.55 + 0.6 * strokeNoise(slice * 67 + i * 9));
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      ctx.beginPath();
      ctx.moveTo(x + ca * inner, y + sa * inner);
      ctx.lineTo(x + ca * outer - sa * reach * 0.18, y + sa * outer + ca * reach * 0.18);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Казнь лучом: кубик погибает ровно тогда, когда до него дошла широкая волна,
   * поэтому здесь уже нечего «выстреливать» — луч прошил цель и теперь просто
   * догорает, пока кубик рассыпается. Так смерть читается как «сожгло глазом».
   *
   * Гарь на полу — тоже штрих: пять-шесть угловатых насечек, разъезжающихся от
   * точки удара, а не радиальное пятно с градиентом.
   */
  private drawLaserDeath(now: number): void {
    if (this.deaths.size === 0) return;
    // Луч видно оттуда же, откуда сущность: из третьей комнаты и с моста.
    if (!this.entityVisible()) return;
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;
    const eye = this.entityCenter();
    const ex = this.screenX(eye.x);
    const ey = this.screenY(eye.y);
    const slice = Math.floor(performance.now() / LASER_BOIL_MS);
    for (const death of this.deaths.values()) {
      if (death.kind !== 'laser') continue;
      const t = now - death.startedAt;
      if (t < 0 || t > LASER_AFTERGLOW_MS) continue;
      const power = clamp01(1 - t / LASER_AFTERGLOW_MS);
      const tx = this.screenX(death.at.x);
      const ty = this.screenY(death.at.y);
      this.drawLaserBeam(ex, ey, tx, ty, power * 0.55, cell);
      this.drawLaserFlare(tx, ty, power, cell);

      // Гарь: насечки углём, расходятся по полу и гаснут вместе со светом.
      const reach = cell * (0.3 + 0.5 * (1 - power));
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = `rgba(255, 96, 74, ${0.34 * power})`;
      ctx.lineWidth = Math.max(1.2, cell * 0.016);
      for (let i = 0; i < 6; i += 1) {
        const angle = (i / 6) * Math.PI * 2 + strokeNoise(7 + i * 13) * 1.1 + strokeNoise(slice * 31 + i) * 0.3;
        const inner = reach * 0.22;
        const outer = reach * (0.55 + 0.45 * strokeNoise(31 + i * 17));
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        ctx.beginPath();
        ctx.moveTo(tx + ca * inner, ty + sa * inner * 0.62);
        ctx.lineTo(tx + ca * (inner + outer) * 0.6 - sa * reach * 0.1, ty + sa * (inner + outer) * 0.6 * 0.62 + ca * reach * 0.06);
        ctx.lineTo(tx + ca * outer, ty + sa * outer * 0.62);
        ctx.stroke();
      }
      // Перечёркивание поверх — два движения крест-накрест, как помарка.
      ctx.strokeStyle = `rgba(255, 196, 176, ${0.22 * power})`;
      ctx.lineWidth = Math.max(1, cell * 0.011);
      for (let i = 0; i < 2; i += 1) {
        const angle = 0.6 + i * 1.55 + strokeNoise(slice * 19 + i * 7) * 0.4;
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        const arm = reach * 0.62;
        ctx.beginPath();
        ctx.moveTo(tx - ca * arm, ty - sa * arm * 0.62);
        ctx.lineTo(tx + ca * arm, ty + sa * arm * 0.62);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  /**
   * Казнь в два такта. Сначала узкий луч ползёт от глаза к кубику; когда он
   * дополз, по нему бежит ШИРОКАЯ волна — свет расширяется, и его передний
   * край идёт к кубику. Кубик умирает ровно в тот кадр, когда волна до него
   * дошла (сервер ждёт те же `GAME_ENTITY_BEAM_MS + GAME_ENTITY_WAVE_MS`),
   * поэтому игрок успевает увидеть всю анимацию и только потом — спавн.
   *
   * Никаких колец: передний край волны — пучок царапин, а удар — звёздочка
   * штрихов, которая рассыпается и тает.
   */
  private drawKillBeam(ex: number, ey: number, tx: number, ty: number, since: number, cell: number): void {
    const landed = GAME_ENTITY_BEAM_MS;
    const struck = landed + GAME_ENTITY_WAVE_MS;
    // Догорание: после удара луч тает, ещё немного подсвечивая гарь.
    const power = since <= struck ? 1 : clamp01(1 - (since - struck) / LASER_AFTERGLOW_MS);
    if (power <= 0.01) return;

    if (since < landed) {
      // Такт первый: тонкий луч вытягивается из глаза к кубику.
      const grow = clamp01(since / (GAME_ENTITY_BEAM_MS * 0.55));
      const tipX = ex + (tx - ex) * grow;
      const tipY = ey + (ty - ey) * grow;
      const appear = clamp01(since / 90);
      this.drawLaserBeam(ex, ey, tipX, tipY, power * appear, cell);
      if (grow >= 1) this.drawLaserFlare(tx, ty, power * appear * 0.55, cell);
      return;
    }

    // Такт второй: волна расширяется и идёт по уже прошитому лучу.
    const k = clamp01((since - landed) / GAME_ENTITY_WAVE_MS);
    const wave = 1 + 5 * k;
    const tipX = ex + (tx - ex) * k;
    const tipY = ey + (ty - ey) * k;
    // Тонкий след — он остаётся на месте, пока волна не накрыла цель.
    this.drawLaserBeam(ex, ey, tx, ty, power * 0.45, cell);
    // Передний край: толстый луч до кончика.
    this.drawLaserBeam(ex, ey, tipX, tipY, power, cell, wave);

    if (since < struck) {
      // Пока волна летит, её кончик рвётся царапинами — ни одного кольца.
      this.drawLaserCrest(tipX, tipY, power, cell, 1 + k * 0.5);
      return;
    }

    // Волна дошла: звезда штрихов в кубике и рваный крест поверх неё. Всё это
    // за `LASER_BURST_MS` втягивается внутрь и тает — «втянуло», а не «хлопнуло».
    const t = clamp01((since - struck) / LASER_BURST_MS);
    const burst = power * (1 - t * 0.85);
    this.drawLaserFlare(tx, ty, burst, cell * (1 - t * 0.65));
    if (t < 0.6) this.drawLaserCrest(tx, ty, burst * 0.8, cell, 0.7 * (1 - t));
  }

  /**
   * Сущность над мостом: штриховой кокон из шипов и царапин, внутри которого
   * горит глаз. Рисунок печётся в офскрин-канвасы (`entitySketch.ts`), живым
   * остаётся только зрачок: он ведёт к цели выстрела и пульсирует на речи.
   *
   * Висит она в пустоте, поэтому рисуется поверх маски обзора: свет от неё
   * виден раньше, чем стены.
   */
  private drawEntity(time: number, nowMs: number): void {
    if (!this.entityVisible()) return;
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;
    const center = this.entityCenter();
    const cx = this.screenX(center.x);
    const cy = this.screenY(center.y);
    if (cx < -cell * 3 || cy < -cell * 3 || cx > this.width + cell * 3 || cy > this.height + cell * 3) {
      return;
    }

    const speaking = Boolean(this.entity?.message);
    // Тряска: сущность и сама мелко дрожит, а когда говорит — сильнее. Дрожь
    // короткая, чтобы штрихи «кипели» вокруг своей оси, а не улетали с места.
    const tremor = speaking ? 1 : 0.4;
    const jitterX = Math.sin(nowMs / 31) * cell * 0.012 * tremor + Math.sin(nowMs / 7.3) * cell * 0.004;
    const jitterY = Math.cos(nowMs / 27) * cell * 0.014 * tremor + Math.cos(nowMs / 9.1) * cell * 0.004;
    const px = cx + jitterX;
    const py = cy + jitterY;

    // Куда смотрит глаз: на цель выстрела, иначе прямо.
    const target = this.entity?.shot?.at ?? null;
    let lookX = 0;
    let lookY = 0;
    if (target) {
      const dx = this.screenX(target.x) - cx;
      const dy = this.screenY(target.y) - cy;
      const len = Math.hypot(dx, dy) || 1;
      lookX = dx / len;
      lookY = dy / len;
    }

    ctx.save();

    // Ореол: красный свет, который она разливает вокруг. Он остаётся гладким —
    // свечение не рисуют штрихами.
    ctx.globalCompositeOperation = 'lighter';
    const halo = ctx.createRadialGradient(px, py, 0, px, py, cell * 1.9);
    const beat = 0.5 + 0.5 * Math.sin(time * 2.4);
    halo.addColorStop(0, `rgba(255, 60, 60, ${0.2 + 0.09 * beat})`);
    halo.addColorStop(0.35, `rgba(190, 30, 40, ${0.09 + 0.045 * beat})`);
    halo.addColorStop(1, 'rgba(120, 10, 16, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(px - cell * 1.9, py - cell * 1.9, cell * 3.8, cell * 3.8);
    ctx.globalCompositeOperation = 'source-over';

    // Моргание: раз в две с половиной секунды веко схлопывается на ~60 мс.
    // `blinkOpen` — 1 глаз открыт, 0 закрыт; закрытие приходится на 0.97 цикла.
    const blinkCycle = (time * 0.4) % 1;
    const blinkOpen = blinkCycle > 0.94 ? Math.min(1, Math.abs(blinkCycle - 0.97) / 0.03) : 1;

    // Выстрел: глаз в это время раскрыт и горит ярче, а из него уже тянется луч.
    const shot = this.entity?.shot;
    const since = shot ? this.serverNow() - shot.shotAt : Infinity;
    const shotLive = Boolean(shot) && since >= 0 && since < GAME_ENTITY_BEAM_MS + GAME_ENTITY_WAVE_MS;

    const eye = drawEntitySketch({
      ctx,
      cx: px,
      cy: py,
      cell,
      dpr: this.dpr,
      time,
      speaking: speaking ? 1 : 0,
      charge: shotLive ? 1 : 0,
      look: target ? { x: lookX, y: lookY } : null,
      blink: shotLive ? 1 : blinkOpen,
    });

    // Накал в глазу: аддитивное свечение поверх штрихов, чтобы зрачок горел,
    // а веко оставалось рисунком.
    ctx.globalCompositeOperation = 'lighter';
    const glowR = eye.rx * 1.5;
    const glow = ctx.createRadialGradient(eye.x, eye.y, 0, eye.x, eye.y, glowR);
    const burn = 0.5 + 0.5 * Math.sin(time * (speaking ? 6.5 : 2.2));
    glow.addColorStop(0, `rgba(255, 96, 78, ${0.16 + 0.12 * burn})`);
    glow.addColorStop(0.5, `rgba(190, 24, 30, ${0.06 + 0.05 * burn})`);
    glow.addColorStop(1, 'rgba(120, 8, 16, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(eye.x - glowR, eye.y - glowR, glowR * 2, glowR * 2);
    ctx.globalCompositeOperation = 'source-over';

    // Луч: от глаза к кубику. Он не вспыхивает целиком — кончик ползёт от
    // глаза к цели, и только потом в кубике вспыхивает свет.
    if (shot && since >= 0 && since < GAME_ENTITY_BEAM_MS + GAME_ENTITY_WAVE_MS + LASER_AFTERGLOW_MS) {
      const tx = this.screenX(shot.at.x);
      const ty = this.screenY(shot.at.y);
      this.drawKillBeam(eye.x, eye.y, tx, ty, since, cell);
    }

    ctx.restore();
  }

  /**
   * Реплика сущности: красные буквы под ней, рвано дрожащие. Печать идёт по
   * букве (вдвое быстрее прежнего) и звучит грубым машинным голосом.
   *
   * Блок стоит под сгустком и прижат к его оси: сначала одна-две строки, а
   * остальные слова уходят ниже — длинная фраза больше не уезжает за край.
   */
  private drawEntityText(nowMs: number): void {
    const message = this.entity?.message;
    if (!message) return;
    // Реплику видно оттуда же, откуда сущность: из третьей комнаты и с моста.
    // Раньше текст выскакивал у всех, кто получил состояние, и на секунду
    // засвечивал карту сквозь маску обзора.
    if (!this.entityVisible()) return;

    const serverNow = this.serverNow();
    const left = message.expiresAt - serverNow;
    if (left <= 0) return;

    const cell = this.cell * this.zoom;
    const center = this.entityCenter();
    const cx = this.screenX(center.x);
    const cy = this.screenY(center.y);
    const size = clamp(Math.min(this.width, this.height) * 0.024, 13, 22);
    const lineHeight = size * 1.45;
    const fontPx = size * NPC_FONT_SCALE;

    const typed = clamp(Math.floor((serverNow - message.startedAt) / GAME_ENTITY_TYPE_MS), 0, message.text.length);
    if (typed <= 0) return;

    const ctx = this.ctx;
    const alpha = Math.min(
      clamp((serverNow - message.startedAt) / 140, 0, 1),
      clamp(left / 420, 0, 1)
    );
    if (alpha <= 0.01) return;

    const margin = clamp(this.width * 0.04, 14, 44);
    const blockWidth = Math.max(110, Math.min(cell * 3.4, this.width - margin * 2));

    ctx.save();
    // Рукописная гарнитура: сущность говорит своими штрихами, а не машинным
    // Inter. Жирность не просим — у Neucha одно начертание, и синтетический
    // жирный смазал бы тонкие линии.
    ctx.font = `400 ${fontPx}px ${NPC_FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    // Первая строка — не больше двух слов, остальное переносится ниже.
    const lines = this.entityLines(message.text, blockWidth, 2);
    const total = lines.length * lineHeight;
    let top = cy + cell * 0.92;
    // Не влезли под сгусток — поднимаем блок, но не выше самого сгустка.
    const bottomLimit = this.height - margin;
    if (top + total > bottomLimit) top = Math.max(cy + cell * 0.3, bottomLimit - total);
    // Блок стоит ровно под сгустком: он и так сдвинут в пустоту правее моста,
    // а прижимать текст вбок больше не нужно — он уезжал за край экрана.
    const blockCenter = cx;

    const shakeAmp = size * 0.1;

    lines.forEach((line, index) => {
      const take = clamp(typed - line.offset, 0, line.text.length);
      if (take <= 0) return;
      const shown = line.text.slice(0, take);

      let width = 0;
      for (const char of shown) width += ctx.measureText(char).width;
      // Строка стоит по центру блока, но не вылезает за поля экрана.
      let x = clamp(blockCenter - width / 2, margin, Math.max(margin, this.width - margin - width));
      const lineY = top + index * lineHeight;

      for (let i = 0; i < shown.length; i += 1) {
        const char = shown[i];
        const absolute = line.offset + i;
        const age = serverNow - (message.startedAt + (absolute + 1) * GAME_ENTITY_TYPE_MS);
        const pop = clamp01(age / 110);
        const wobble = Math.sin(nowMs / 43 + absolute * 1.7) * shakeAmp;
        const wobbleY = Math.cos(nowMs / 37 + absolute * 2.3) * shakeAmp * 0.8;
        const charWidth = ctx.measureText(char).width;

        ctx.globalAlpha = alpha * (0.35 + 0.65 * pop);
        ctx.fillStyle = '#ff4a4a';
        ctx.shadowColor = 'rgba(255, 40, 40, 0.75)';
        ctx.shadowBlur = size * 0.65;
        ctx.fillText(char, x + wobble, lineY + wobbleY - (1 - pop) * size * 0.4);
        x += charWidth;
      }
    });

    ctx.restore();
  }

  /**
   * Строки реплики сущности: первая — не больше `firstWords` слов, остальные
   * переносятся по ширине блока. У каждой строки помним смещение в исходном
   * тексте: по нему считается посимвольная печать, разбитая на строки.
   */
  private entityLines(
    text: string,
    maxWidth: number,
    firstWords: number
  ): Array<{ text: string; offset: number }> {
    const ctx = this.ctx;
    const words = text.split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];

    const lines: Array<{ text: string; offset: number }> = [];
    let cursor = 0;
    const push = (line: string) => {
      if (!line) return;
      const found = text.indexOf(line, cursor);
      const offset = found >= 0 ? found : cursor;
      lines.push({ text: line, offset });
      cursor = offset + line.length;
    };

    // Первая строка — одно-два слова, как просил мастер: длинная фраза иначе
    // растягивалась в одну полосу.
    push(words.slice(0, firstWords).join(' '));
    // Дальше — по три слова в строке, но не шире блока.
    let line = '';
    for (const word of words.slice(firstWords)) {
      const candidate = line ? `${line} ${word}` : word;
      const wordsInLine = candidate.split(' ').length;
      if (line && (wordsInLine > 3 || ctx.measureText(candidate).width > maxWidth)) {
        push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    push(line);
    return lines;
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

  /** Второй барьер — та же плоскость, только дальше и на кодовом замке. */
  private drawBarrier2(time: number, now: number): void {
    this.drawBarrier(time, now, GAME_LOCK_BARRIER_X, this.lockFade, true);
  }

  private drawBarrier(
    time: number,
    now: number,
    barrierX: number = GAME_BARRIER_X,
    fadeValue: number = this.gateFade,
    second = false
  ): void {
    const ctx = this.ctx;
    // Барьер существует, только пока его держат плиты (второй — пока не решён
    // код): открытый гаснет целиком.
    const fade = clamp(fadeValue, 0, 1);
    if (fade <= 0.01) return;
    const bx = this.screenX(barrierX);
    const zone = BARRIER_ZONE * this.zoom;
    if (bx + zone < 0 || bx - zone > this.width) return;

    // Полотно рисуем в отдельный слой и гасим сверху/снизу маской: так у
    // «стекла» нет резких прямоугольных краёв — оно уходит в темноту.
    const left = Math.max(0, Math.floor(bx - zone));
    const right = Math.min(this.width, Math.ceil(bx + zone));
    const bandW = Math.max(2, right - left);
    const bandH = this.height;

    const canvas = second
      ? (this.barrierCanvas2 ??= document.createElement('canvas'))
      : (this.barrierCanvas ??= document.createElement('canvas'));
    // Стекло — сплошное свечение и шум: на пониженном разрешении разницы не
    // видно, а растеризуется оно втрое дешевле (тени и разряды — на всех
    // пикселях полосы, каждый кадр).
    const barrierScale = Math.min(this.dpr, 1.25);
    const scaledW = Math.max(1, Math.round(bandW * barrierScale));
    const scaledH = Math.max(1, Math.round(bandH * barrierScale));
    if (canvas.width !== scaledW || canvas.height !== scaledH) {
      canvas.width = scaledW;
      canvas.height = scaledH;
    }
    const bctx = canvas.getContext('2d');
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
    // Каждый барьер носит только свой удар: умер у второго — краснеет второй.
    const struck = this.barrierTouchWhich === (second ? 'lock' : 'gate');
    const heat = struck ? this.barrierHeat(now) : 0;
    const shake = struck ? this.barrierShake(now) : 0;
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
    ctx.drawImage(canvas, left, 0, bandW, bandH);
    ctx.restore();
  }

  // -------------------------------------------------------------------- comet

  /** Точка на дуге полёта: квадратичная кривая от барьера к точке возрождения. */
  private cometPoint(path: CometPath, u: number): { x: number; y: number } {
    const dx = path.respawn.x - path.at.x;
    const dy = path.respawn.y - path.at.y;
    const len = Math.hypot(dx, dy) || 1;
    // Нормаль к маршруту, повёрнутая «вверх»: дуга уходит над комнатой.
    const nx = -dy / len;
    const ny = dx / len;
    const sign = ny > 0 ? -1 : 1;
    const lift = Math.min(2.6, Math.max(1.1, len * 0.34));
    const cx = (path.at.x + path.respawn.x) / 2 + nx * lift * sign;
    const cy = (path.at.y + path.respawn.y) / 2 + ny * lift * sign;
    const iu = 1 - u;
    return {
      x: iu * iu * path.at.x + 2 * iu * u * cx + u * u * path.respawn.x,
      y: iu * iu * path.at.y + 2 * iu * u * cy + u * u * path.respawn.y,
    };
  }

  /**
   * Хвост кометы. Считаем ленту по дуге полёта и заливаем её полигоном с
   * сужением — так след не распадается на сегменты и не «мылит» на изгибе.
   * Три слоя: мягкое свечение, тело цвета предмета и белая жила у головы.
   * `from` — где начинается хвост в долях пути (по умолчанию — половина пути
   * позади головы), `alpha` — общая прозрачность: по ней хвост втягивается в
   * куб и растворяется внутри него.
   */
  private drawCometTail(path: CometPath, u: number, cellPx: number, from?: number, alpha = 1): void {
    const tailStart = from === undefined ? Math.max(0, u - Math.min(u, 0.5)) : clamp(from, 0, 1);
    const span = u - tailStart;
    if (span <= 0.004 || alpha <= 0.01) return;

    const ctx = this.ctx;
    const steps = 22;
    const points: VfxPoint[] = [];
    for (let i = 0; i <= steps; i += 1) {
      const k = i / steps;
      const at = clamp(tailStart + span * k, 0, 1);
      const point = this.cometPoint(path, at);
      points.push({ x: this.screenX(point.x), y: this.screenY(point.y) });
    }

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = alpha;
    // Широкое свечение идёт первым и слегка сглаженным: на изломе дуги
    // сглаженная лента не даёт «плавников».
    ribbon(ctx, points.slice(Math.floor(points.length * 0.35)), {
      width: cellPx * 0.3,
      taper: 0.92,
      color: path.color,
      alpha: 0.16,
      smooth: true,
    });
    ribbon(ctx, points, {
      width: cellPx * 0.14,
      taper: 0.86,
      color: this.mix(path.color, '#ffffff', 0.2),
      alpha: 0.3,
    });
    ribbon(ctx, points.slice(Math.floor(points.length * 0.55)), {
      width: cellPx * 0.055,
      taper: 0.8,
      color: this.mix(path.color, '#ffffff', 0.8),
      alpha: 0.55,
    });
    ctx.restore();
  }

  /**
   * Голова кометы: маленький куб со «скоростным» растяжением вдоль траектории,
   * белым ядром и светом вокруг. Растяжение — приём из анимации: предмет,
   * летящий быстро, вытягивается по движению, и глаз читает скорость.
   */
  private drawCometHead(
    path: CometPath,
    u: number,
    cellPx: number,
    nowMs: number,
    speedRate: number,
    alpha = 1,
    shrink = 1
  ): void {
    if (alpha <= 0.01) return;
    const ctx = this.ctx;
    const head = this.cometPoint(path, u);
    const ahead = this.cometPoint(path, Math.min(1, u + 0.02));
    const hx = this.screenX(head.x);
    const hy = this.screenY(head.y);
    const angle = Math.atan2(this.screenY(ahead.y) - hy, this.screenX(ahead.x) - hx);
    const size = cellPx * 0.22 * (1 - 0.16 * clamp01(u)) * shrink;
    const stretch = 1 + 0.55 * clamp01(speedRate);

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = alpha;

    // Свет вокруг головы: два градиента вместо размытия.
    pointGlow(ctx, hx, hy, size * 3.1, this.withAlpha(path.color, 0.3), 0.85);
    pointGlow(ctx, hx, hy, size * 1.5, 'rgba(255, 255, 255, 0.5)', 0.9, 'rgba(255, 255, 255, 1)');

    // Хроматический «двойник»: горячий куб летит быстрее света — по краям
    // остаётся цветной сдвиг.
    for (const [tint, offset] of [
      ['rgba(255, 90, 90, 0.35)', -1],
      ['rgba(90, 190, 255, 0.35)', 1],
    ] as const) {
      ctx.save();
      ctx.translate(hx + offset * size * 0.09, hy - offset * size * 0.05);
      ctx.rotate(angle);
      ctx.fillStyle = tint;
      ctx.fillRect((-size * stretch) / 2, -size / 2, size * stretch, size);
      ctx.restore();
    }

    ctx.translate(hx, hy);
    ctx.rotate(angle);
    ctx.rotate(nowMs * 0.011);
    ctx.fillStyle = this.mix(path.color, '#ffffff', 0.15);
    ctx.fillRect((-size * stretch) / 2, -size / 2, size * stretch, size);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.fillRect((-size * 0.28 * stretch) / 2, -size * 0.28, size * 0.28 * stretch, size * 0.28);
    // Грань ярче — куб читается объёмным, а не плоским квадратом.
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
    ctx.lineWidth = Math.max(0.8, size * 0.09);
    ctx.beginPath();
    ctx.moveTo((-size * stretch) / 2, size / 2);
    ctx.lineTo((size * stretch) / 2, size / 2);
    ctx.stroke();

    ctx.restore();
  }

  /** Маленький вращающийся куб с кометным хвостом летит от барьера на спавн. */
  private drawComets(now: number): void {
    if (this.deaths.size === 0) return;
    const cellPx = this.cell * this.zoom;

    for (const death of this.deaths.values()) {
      const t = now - death.startedAt;
      const speed = death.speed ?? 1;
      const startAt = (DEATH_ENTER_MS + DEATH_GAP_MS) * speed;
      const cometMs = DEATH_COMET_MS * speed;
      if (t < startAt || t > deathTotal(death) + COMET_ABSORB_MS * speed) continue;

      const raw = clamp((t - startAt) / cometMs, 0, 1);
      // К финишу комета притормаживает — так прилёт читается.
      const u = 1 - Math.pow(1 - raw, 1.7);

      if (raw < 1) {
        // Скорость на выходе максимальная и падает к приземлению — отсюда
        // растяжение головы в начале полёта.
        this.drawCometTail(death, u, cellPx);
        this.drawCometHead(death, u, cellPx, now, 1 - raw);
        continue;
      }

      // Прилёт: голова уже в кубе, а хвост ещё виден. Он не обрывается, а
      // втягивается — укорачивается со стороны хвоста и тает внутри куба.
      // Саму голову после прилёта не рисуем: на её месте уже стоит куб, и
      // лишнее пятно мешает читать, как хвост уходит внутрь.
      const absorb = clamp01((t - startAt - cometMs) / (COMET_ABSORB_MS * speed));
      if (absorb >= 1) continue;
      const rest = 1 - absorb;
      this.drawCometTail(death, 1, cellPx, 1 - 0.5 * rest, rest * rest);
    }
  }

  /**
   * Молния Мастера. Настоящий разряд — это не «зигзаг»: лидер спускается
   * сверху, ствол дробится фрактально (середина отрезка уходит по нормали, от
   * излома к излому размах падает), от изломов отходят ветви, удар даёт
   * короткую вспышку кадра, искры и толчок камеры, а после — послесвечение
   * канала в воздухе. Всё по частям: цвет — цвет кубика, белая жила — центр.
   */
  private drawLightning(now: number): void {
    if (this.deaths.size === 0) return;
    const ctx = this.ctx;
    const cellPx = this.cell * this.zoom;

    for (const death of this.deaths.values()) {
      if (death.kind !== 'lightning') continue;
      const t = now - death.startedAt;
      if (t < 0 || t > LIGHTNING_MS + 260) continue;

      // `at` — центр куба (см. triggerShatter). Бьём в верхнюю грань: корпус
      // занимает 2/3 клетки, значит его верх — на 1/3 клетки выше центра.
      const hitX = this.screenX(death.at.x);
      const hitY = this.screenY(death.at.y) - cellPx * 0.3;
      const top = hitY - cellPx * 2.2;

      // Треск: форма пересобирается 30 раз в секунду, яркость дёргается.
      const slice = Math.floor(t / 30);
      const flicker = 0.68 + 0.32 * hash01(slice * 1.7 + death.at.x * 5.3 + death.at.y * 2.1);
      const power = impactEnvelope(t / 1000, 0.02, 0.34) * flicker;
      const growth = clamp01(t / 45);
      // Канал в воздухе: ионизированный след живёт дольше самого разряда.
      const afterglow = clamp01(1 - (t - 110) / 380);

      if (afterglow <= 0.01) continue;

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // 1. Канал: узкий столб света над кубом, гаснет последним.
      if (afterglow > 0.02) {
        const channel = ctx.createLinearGradient(0, top, 0, hitY);
        channel.addColorStop(0, 'rgba(150, 200, 255, 0)');
        channel.addColorStop(0.55, this.withAlpha(death.color, 0.1 * afterglow));
        channel.addColorStop(1, this.withAlpha('#ffffff', 0.26 * afterglow));
        ctx.fillStyle = channel;
        ctx.globalAlpha = 1;
        ctx.fillRect(hitX - cellPx * 0.045, top, cellPx * 0.09, hitY - top);
      }

      // 2. Ствол: фрактальная ломаная с ветвями, три слоя.
      if (power > 0.01) {
        const tree = boltTree(
          { x: hitX + (hash01(slice * 3.1) - 0.5) * cellPx * 0.12, y: top },
          { x: hitX + (hash01(slice * 5.7) - 0.5) * cellPx * 0.04, y: hitY },
          {
            depth: 5,
            jag: 0.55,
            decay: 1,
            maxDev: 0.075,
            branchChance: 0.22,
            branchLength: 0.16,
            seed: slice * 13 + death.at.x * 7 + death.at.y * 3,
          }
        );
        strokeBolt(ctx, tree, {
          width: Math.max(1.6, cellPx * 0.056),
          color: '#9ec9ff',
          core: '#ffffff',
          alpha: power,
          grow: growth,
        });

        // Вилки: отходят от самого ствола выше середины и сходятся к кубу
        // рядом с точкой удара. Так разряд ветвится, а не «висит» рядом.
        for (let side = 0; side < 2; side += 1) {
          const sign = side === 0 ? -1 : 1;
          const origin = tree.main[Math.floor(tree.main.length * (0.35 + 0.18 * side))];
          const fork = boltTree(
            { x: origin.x + sign * cellPx * 0.04, y: origin.y },
            { x: hitX + sign * cellPx * (0.16 + hash01(slice + side) * 0.12), y: hitY - cellPx * 0.04 },
            {
              depth: 4,
              jag: 0.44,
              decay: 1,
              maxDev: 0.1,
              branchChance: 0,
              seed: slice * 29 + side * 17 + death.at.y,
            }
          );
          strokeBolt(ctx, fork, {
            width: Math.max(0.7, cellPx * 0.019),
            color: death.color,
            core: '#eaf4ff',
            alpha: power * 0.4,
            grow: clamp01(growth * 1.1 - 0.05),
          });
        }
      }

      // 3. Точка удара: горячее ядро и растекающийся свет по полу.
      pointGlow(ctx, hitX, hitY, cellPx * (0.42 + 0.3 * (1 - afterglow)), this.withAlpha(death.color, 0.3), 0.42 * afterglow);
      pointGlow(ctx, hitX, hitY, cellPx * 0.18, 'rgba(220, 240, 255, 0.45)', 0.85 * afterglow, 'rgba(255, 255, 255, 1)');

      // 4. Куб под током: трещины расходятся из точки удара вниз по корпусу.
      //    Рамка по граням читалась как прямоугольник поверх кубика, поэтому
      //    никаких дуг по контуру — только короткие сколы от удара.
      if (t < deathBurstAt(death)) {
        ctx.globalAlpha = 1;
        for (let i = 0; i < 3; i += 1) {
          const seed = slice * 31 + i * 13 + death.at.x;
          const angle = Math.PI * (0.22 + 0.56 * ((i + hash01(seed)) / 3));
          const len = cellPx * (0.2 + 0.16 * hash01(seed + 2.3));
          const crack = boltTree(
            { x: hitX, y: hitY },
            { x: hitX + Math.cos(angle) * len * 0.55, y: hitY + Math.sin(angle) * len },
            { depth: 3, jag: 0.28, decay: 1, maxDev: 0.12, branchChance: 0, seed }
          );
          strokeBolt(ctx, crack, {
            width: Math.max(0.6, cellPx * 0.012),
            color: death.color,
            core: '#ffffff',
            alpha: 0.4 * power + 0.14,
          });
        }
      }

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
      // Надпись «Доступ заблокирован» — только про барьер: мастер убивает
      // разрядом, и текст про стекло тут был бы враньём.
      if (death.kind !== 'barrier') continue;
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

      // Ручная гарнитура мельче типографской, поэтому стартовый кегль чуть
      // больше: дальше его всё равно подожмёт под ширину столбца пустоты.
      let size = Math.max(8, cellPx * 0.115);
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
      // Надпись на стекле — та же рука, что у сущности и телевизора.
      ctx.font = `400 ${size * NPC_FONT_SCALE}px ${NPC_FONT}`;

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
    // Мерим тем же шрифтом, которым потом рисуем, — иначе кегль подбирается
    // под Inter и надпись вылезает из столбца пустоты.
    ctx.font = `400 ${size * NPC_FONT_SCALE}px ${NPC_FONT}`;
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

  /**
   * Осколки стекла. Каждая пластина — четырёхугольник со сколотой формой,
   * белой кромкой (свет преломляется) и горячим ядром в первые кадры. Быстрые
   * осколки тянутся штрихом по движению — так у разлёта есть скорость.
   */
  private drawShards(): void {
    if (this.shards.length === 0) return;
    const ctx = this.ctx;
    const cell = this.cell * this.zoom;

    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const shard of this.shards) {
      const alpha = clamp01(shard.life / shard.max);
      const w = Math.max(1, shard.size * cell);
      const h = Math.max(1, w * shard.aspect);
      const sx = this.screenX(shard.x);
      const sy = this.screenY(shard.y);
      const speed = Math.hypot(shard.vx, shard.vy);
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(shard.rot);

      // След движения: та же пластина, растянутая назад по вектору скорости.
      if (speed > 1.6) {
        const angle = Math.atan2(shard.vy, shard.vx) - shard.rot;
        const tail = Math.min(cell * 0.5, speed * cell * 0.035);
        ctx.globalAlpha = alpha * 0.22;
        ctx.fillStyle = shard.color;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(angle) * tail, Math.sin(angle) * tail);
        ctx.lineTo(-w * 0.3, h * 0.3);
        ctx.closePath();
        ctx.fill();
      }

      // Осколок — клин: остриё по ходу движения, широкое основание сзади.
      // Клин не читается прямоугольником ни на одном кадре.
      ctx.globalAlpha = alpha * (shard.hot ? 0.85 : 0.6);
      ctx.fillStyle = shard.hot ? this.mix(shard.color, '#ffffff', 0.55) : shard.color;
      ctx.beginPath();
      ctx.moveTo(w * 0.55, 0);
      ctx.lineTo(-w * 0.5, -h * 0.52);
      ctx.lineTo(-w * 0.34, h * 0.16);
      ctx.lineTo(-w * 0.16, h * 0.55);
      ctx.closePath();
      ctx.fill();

      // Одна горячая кромка: у стекла блестит только один скол.
      ctx.globalAlpha = alpha * (shard.hot ? 0.9 : 0.4);
      ctx.strokeStyle = shard.hot ? '#ffffff' : this.mix(shard.color, '#ffffff', 0.6);
      ctx.lineWidth = Math.max(0.5, cell * 0.005);
      ctx.beginPath();
      ctx.moveTo(w * 0.55, 0);
      ctx.lineTo(-w * 0.5, -h * 0.52);
      ctx.stroke();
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
      if (
        death &&
        nowMs - death.startedAt < deathTotal(death) &&
        nowMs - death.startedAt >= deathBurstAt(death)
      ) {
        continue;
      }
      // Пока кубик летит кометой после переноса, обычный куб не рисуем.
      const flight = this.flightFor(view.key);
      if (flight && !flight.landed) continue;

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
      const color = this.mix(view.color, '#08090d', dim * 0.82);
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

      // Мастер выбрал этот куб: одна волосяная окружность по корпусу, почти
      // без пульсации. Выбор читается, но не спорит с самим кубом.
      if (this.isDm && this.selectedCube === view.playerId) {
        const pulse = 0.26 + 0.06 * Math.sin(time * 2.6);
        ctx.strokeStyle = this.withAlpha('#ffffff', pulse);
        ctx.lineWidth = 1;
        ctx.beginPath();
        // Радиус чуть больше полудиагонали куба: кольцо обводит его снаружи,
        // а не режет корпус по граням.
        ctx.arc(0, 0, size * 0.78, 0, Math.PI * 2);
        ctx.stroke();
        // Четыре коротких засечки по диагоналям — кольцо держится на кубе.
        ctx.strokeStyle = this.withAlpha('#ffffff', pulse * 0.8);
        for (let i = 0; i < 4; i += 1) {
          const a = (Math.PI / 2) * i + Math.PI / 4;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * size * 0.78, Math.sin(a) * size * 0.78);
          ctx.lineTo(Math.cos(a) * size * 0.86, Math.sin(a) * size * 0.86);
          ctx.stroke();
        }
      }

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
   * Захват объекта мастером. Это не «взрыв электричества», а кинематографичный
   * прилёт тока: жилы снаружи втягиваются в объект, разряды ползут по его грани
   * и в конце защёлкиваются контуром.
   *
   * Круглых волн и симметричных колец здесь нет намеренно: вся сцена привязана
   * к рёбрам предмета. Размер берётся у самого предмета (`size` в клетках), а не
   * из «универсального радиуса»: кубик — 0.666×0.666, телевизор — свой
   * прямоугольник. Поэтому эффект всегда обтекает то, во что вселились.
   */
  spawnPossession(x: number, y: number, color: string, size: { w: number; h: number } = POSSESSION_CUBE_SIZE): void {
    const now = performance.now();
    const owner = this.possessionOwner;
    // Переключение без отпускания: мастер держал один предмет и взял другой —
    // от старого к новому проскакивает быстрый разряд (см. drawPossessionLinks).
    if (owner && (owner.active || now - owner.changedAt < POSSESSION_LINK_GRACE_MS)) {
      const gap = Math.hypot(x - owner.x, y - owner.y);
      if (gap > 0.6) {
        this.possessionLinks.push({
          x1: owner.x,
          y1: owner.y,
          x2: x,
          y2: y,
          color: owner.color,
          startedAt: now,
          seed: Math.random() * 100,
        });
        if (this.possessionLinks.length > 4) this.possessionLinks.shift();
      }
    }
    this.possessionOwner = { x, y, color, active: true, changedAt: now };

    this.possessions.push({
      x,
      y,
      color,
      size: { w: size.w, h: size.h },
      startedAt: now,
      seed: Math.random() * 100,
    });
    if (this.possessions.length > 6) this.possessions.shift();
    // Кадр не вспыхивает на весь экран: берут под контроль маленький предмет.
    this.flash = Math.max(this.flash, 0.08);
  }

  /** Контроль отпущен: эффекта нет, но помним, что предмет больше не под током. */
  private releasePossessionOwner(x: number, y: number): void {
    const owner = this.possessionOwner;
    if (!owner) return;
    if (Math.hypot(x - owner.x, y - owner.y) > 0.6) return;
    this.possessionOwner = { ...owner, active: false, changedAt: performance.now() };
  }

  private drawPossessions(now: number): void {
    this.drawPossessionLinks(now);
    if (this.possessions.length === 0) return;
    const ctx = this.ctx;
    const cellPx = this.cell * this.zoom;

    for (const burst of this.possessions) {
      const elapsed = now - burst.startedAt;
      const t = clamp(elapsed / POSSESSION_MS, 0, 1);
      if (t >= 1) continue;

      const sx = this.screenX(burst.x);
      const sy = this.screenY(burst.y);
      // Полотно заметно больше предмета: жилы приходят снаружи. Запас
      // фиксированный, поэтому широкий телевизор получает широкое полотно,
      // а кубик — маленькое.
      const halfW = (cellPx * burst.size.w) / 2;
      const halfH = (cellPx * burst.size.h) / 2;
      const reach = Math.max(halfW, halfH) + cellPx * 0.8;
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
      // Всё светящееся складывается: разряды не «съедают» друг друга.
      pctx.globalCompositeOperation = 'lighter';
      this.paintPossession(pctx, burst, t, elapsed, cellPx, reach);

      // Искры вылетают из кромок предмета: ток не только светит, он сыпет.
      const sparkSlice = Math.floor(elapsed / 70);
      if (sparkSlice > (burst.sparkSlice ?? -1)) {
        burst.sparkSlice = sparkSlice;
        const angle = hash01(burst.seed + sparkSlice * 2.7) * Math.PI * 2;
        const edge = 0.5 * Math.max(burst.size.w, burst.size.h);
        spawnSparks(this.sparks, {
          x: burst.x + Math.cos(angle) * edge,
          y: burst.y + Math.sin(angle) * edge,
          color: burst.color,
          count: 3,
          speed: 1.9,
          life: 0.35,
          size: 0.03,
          seed: burst.seed + sparkSlice,
          gravity: 1.1,
        });
      }

      // Компоновка: два масштаба одной картинки вместо размытия. Ореол стоит
      // один drawImage, а не полноэкранный фильтр.
      // Дрожь: картинка дёргается на доли пикселя — разряд «живой».
      const shiver = Math.floor(elapsed / 40);
      const jx = (hash01(burst.seed + shiver * 1.7) - 0.5) * cellPx * 0.018;
      const jy = (hash01(burst.seed + shiver * 2.3 + 5.1) - 0.5) * cellPx * 0.018;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.translate(sx + jx, sy + jy);
      const blit = (scale: number, alpha: number) => {
        ctx.globalAlpha = clamp(alpha, 0, 1);
        const side = reach * 2 * scale;
        ctx.drawImage(this.possessionCanvas as HTMLCanvasElement, -side / 2, -side / 2, side, side);
      };
      blit(1, 1);
      blit(1.24, 0.26);
      ctx.restore();
    }

    this.possessions = this.possessions.filter((burst) => now - burst.startedAt < POSSESSION_MS);
  }

  /**
   * Прыжок тока между предметами. Мастер может, не отпуская контроль, взять
   * другой предмет — тогда от старого к новому проскакивает быстрый разряд:
   * не сплошная линия, а ломаная с тающим хвостом, которая за доли секунды
   * добегает до цели и вспыхивает на ней.
   *
   * Рисуется сразу в экранных координатах (а не на маленьком полотне): прыжок
   * идёт через полкомнаты, и ореол ему не нужен.
   */
  private drawPossessionLinks(now: number): void {
    if (this.possessionLinks.length === 0) return;
    const ctx = this.ctx;
    const cellPx = this.cell * this.zoom;

    for (const link of this.possessionLinks) {
      const elapsed = now - link.startedAt;
      const t = clamp01(elapsed / POSSESSION_LINK_MS);
      if (t >= 1) continue;

      const x1 = this.screenX(link.x1);
      const y1 = this.screenY(link.y1);
      const x2 = this.screenX(link.x2);
      const y2 = this.screenY(link.y2);

      // Голова разряда бежит к цели с ускорением: ток «тянется», а потом
      // щёлкает — поэтому в конце едет быстро, а не ползёт ровно.
      const headK = 1 - Math.pow(1 - t, 2.2);
      const fade = clamp01(1 - Math.pow(t, 3));
      const headX = x1 + (x2 - x1) * headK;
      const headY = y1 + (y2 - y1) * headK;
      const slice = Math.floor(elapsed / 40);

      // Основной разряд — та же фрактальная ломаная, что у молнии Мастера:
      // один язык электричества на всю комнату.
      const tree = boltTree(
        { x: x1, y: y1 },
        { x: headX, y: headY },
        { depth: 4, jag: 0.24, branchChance: 0.26, branchLength: 0.2, seed: link.seed + slice * 3.1 }
      );
      strokeBolt(ctx, tree, {
        width: Math.max(1, cellPx * 0.019),
        color: link.color,
        core: '#ffffff',
        alpha: 0.8 * fade,
      });

      // Догоняющая нить: тоньше и рванее — ток не идёт одной жилой.
      if (headK > 0.12) {
        const second = boltTree(
          { x: x1, y: y1 },
          { x: headX, y: headY },
          { depth: 4, jag: 0.42, branchChance: 0, seed: link.seed + slice * 7.7 + 13 }
        );
        strokeBolt(ctx, second, {
          width: Math.max(0.55, cellPx * 0.008),
          color: '#dff0ff',
          core: '#f4fbff',
          alpha: 0.34 * fade,
        });
      }

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // Отрыв: короткая вспышка там, где ток покинул первый предмет.
      const departure = clamp01(1 - elapsed / 170);
      if (departure > 0.01) {
        pointGlow(ctx, x1, y1, cellPx * 0.42, this.withAlpha(link.color, 0.4), 0.55 * departure);
      }

      // Голова: горячая точка с крестом — по ней видно, куда ток добежал.
      pointGlow(
        ctx,
        headX,
        headY,
        cellPx * 0.3,
        this.withAlpha(link.color, 0.5),
        0.85 * fade,
        'rgba(255, 255, 255, 1)'
      );
      const dot = Math.max(1.2, cellPx * 0.026);
      ctx.globalAlpha = clamp01(0.95 * fade);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(headX - dot / 2, headY - dot / 2, dot, dot);
      const arm = cellPx * 0.05;
      ctx.strokeStyle = `rgba(240, 251, 255, ${0.45 * fade})`;
      ctx.lineWidth = Math.max(0.5, cellPx * 0.007);
      ctx.beginPath();
      ctx.moveTo(headX - arm, headY);
      ctx.lineTo(headX + arm, headY);
      ctx.moveTo(headX, headY - arm);
      ctx.lineTo(headX, headY + arm);
      ctx.stroke();

      // Искры на голове: разряд сыпет в воздухе, а не светит ровной линией.
      if (headK < 0.99) {
        spawnSparks(this.sparks, {
          x: link.x1 + (link.x2 - link.x1) * headK,
          y: link.y1 + (link.y2 - link.y1) * headK,
          color: link.color,
          count: 1,
          speed: 1.1,
          life: 0.22,
          size: 0.022,
          seed: elapsed * 0.37 + link.seed,
          gravity: 0.4,
        });
      }

      // Прибытие: короткий свет на цели — дальше его подхватывает само вселение.
      if (headK >= 0.999 && fade > 0.02) {
        pointGlow(ctx, x2, y2, cellPx * 0.55, this.withAlpha(link.color, 0.5), 0.7 * fade);
        this.exposure = Math.max(this.exposure, 0.1 * fade);
      }

      ctx.restore();
    }

    this.possessionLinks = this.possessionLinks.filter((link) => now - link.startedAt < POSSESSION_LINK_MS);
  }

  /**
   * Сама сцена захвата. `t` — прогресс 0…1, `elapsed` — миллисекунды: по нему
   * разряды пересобираются каждые 40 мс, поэтому картинка «трещит».
   *
   * Геометрия — прямоугольник предмета: `hw`/`hh` это его полусторона и
   * полувысота в пикселях. Ничего не привязано к квадрату, поэтому телевизор
   * получает широкую сцену, а кубик — квадратную.
   */
  private paintPossession(
    pctx: CanvasRenderingContext2D,
    burst: { color: string; seed: number; size: { w: number; h: number } },
    t: number,
    elapsed: number,
    cellPx: number,
    reach: number
  ): void {
    const TAU = Math.PI * 2;
    const seed = burst.seed;
    const color = burst.color;
    const crackle = Math.floor(elapsed / 40);
    const hw = Math.max(4, (cellPx * burst.size.w) / 2);
    const hh = Math.max(4, (cellPx * burst.size.h) / 2);
    // «Радиус» предмета — по большей стороне: на нём живут круглые мелочи
    // (сердцевина, пыль, волны искр).
    const half = Math.max(hw, hh);
    const pad = Math.max(1.2, cellPx * 0.022);
    const smooth = (x: number) => {
      const k = clamp(x, 0, 1);
      return k * k * (3 - 2 * k);
    };
    // Расстояние от центра до ребра прямоугольника под углом.
    const rectEdge = (angle: number) => {
      const c = Math.abs(Math.cos(angle));
      const s = Math.abs(Math.sin(angle));
      return 1 / Math.max(c / hw, s / hh, 1e-6);
    };

    // Огибающие: прилёт, удержание, затухание. «Защёлка» — короткий момент,
    // когда контроль уже взят, но ток ещё не погас.
    const arrive = smooth(t / 0.28);
    const hold = t < 0.55 ? 1 : clamp(1 - (t - 0.55) / 0.4, 0, 1);
    const lock = clamp((t - 0.3) / 0.12, 0, 1) * clamp(1 - (t - 0.6) / 0.24, 0, 1);

    // 1. Свет самого объекта: три расширяющихся прямоугольника, а не круглый
    //    ореол. Свечение повторяет форму предмета и не выглядит «фонарём».
    const halo: Array<[number, number]> = [
      [0.5, 0.032],
      [0.26, 0.043],
      [0.1, 0.05],
    ];
    for (const [expand, alpha] of halo) {
      const w = (hw + pad) * (1 + expand) * 2;
      const h = (hh + pad) * (1 + expand) * 2;
      pctx.fillStyle = this.withAlpha(color, alpha * arrive * hold);
      pctx.fillRect(-w / 2, -h / 2, w, h);
    }

    // 1.5. Отблеск на полу: три полосы под предметом гаснут книзу. Без них свет
    //      висит в воздухе и читается как наклейка поверх картинки.
    const spill: Array<[number, number, number]> = [
      [0.1, 1.4, 0.05],
      [0.3, 1.2, 0.028],
      [0.6, 0.9, 0.014],
    ];
    for (const [from, scale, alpha] of spill) {
      pctx.fillStyle = this.withAlpha(color, alpha * arrive * hold);
      const w = (hw + pad) * 2 * scale;
      pctx.fillRect(-w / 2, hh + pad + (from - 0.1) * hh, w, hh * 0.5 * (1 - from));
    }

    // Мягкая сердцевина: короткая вспышка внутри предмета, сразу остывает,
    // предмет виден сквозь неё.
    const coreR = half * 1.35;
    const core = pctx.createRadialGradient(0, 0, 0, 0, 0, coreR);
    core.addColorStop(0, `rgba(255, 255, 255, ${0.07 * arrive * (0.5 + 0.5 * lock)})`);
    core.addColorStop(0.55, this.withAlpha(color, 0.05 * arrive * hold));
    core.addColorStop(1, this.withAlpha(color, 0));
    pctx.fillStyle = core;
    pctx.beginPath();
    pctx.arc(0, 0, coreR, 0, TAU);
    pctx.fill();

    // 2. Сканирующая полоса проходит по грани сверху вниз — приём из барьера:
    //    предмет как будто «считывают» перед захватом.
    const bandK = clamp((t - 0.1) / 0.36, 0, 1);
    if (bandK > 0 && bandK < 1) {
      const by = -hh + 2 * hh * bandK;
      const bandH = hh * 0.9;
      const band = pctx.createLinearGradient(0, by - bandH / 2, 0, by + bandH / 2);
      band.addColorStop(0, this.withAlpha(color, 0));
      band.addColorStop(0.5, `rgba(238, 248, 255, ${0.11 * hold})`);
      band.addColorStop(1, this.withAlpha(color, 0));
      pctx.fillStyle = band;
      pctx.fillRect(-hw, by - bandH / 2, hw * 2, bandH);
      // Кромка полосы с аберрацией: красная строка выше, голубая ниже.
      const line = Math.max(0.6, cellPx * 0.011);
      pctx.fillStyle = `rgba(255, 96, 112, ${0.22 * hold})`;
      pctx.fillRect(-hw, by - line * 1.8, hw * 2, line);
      pctx.fillStyle = `rgba(250, 252, 255, ${0.34 * hold})`;
      pctx.fillRect(-hw, by - line * 0.5, hw * 2, line * 0.85);
      pctx.fillStyle = `rgba(104, 214, 255, ${0.22 * hold})`;
      pctx.fillRect(-hw, by + line * 0.9, hw * 2, line);
    }

    // 3. Ток ползёт по самой грани: ломаные идут от края внутрь, с ветвями.
    //    Именно этот слой читается как «электричество внутри предмета».
    const crawlSpan = half * 0.95;
    const crawlers = 7;
    for (let c = 0; c < crawlers; c += 1) {
      const cs = seed + c * 5.37;
      const side = Math.floor(hash01(cs) * 4) % 4;
      const along = hash01(cs + 1.1) * 2 - 1;
      let startX = 0;
      let startY = 0;
      let dirX = 0;
      let dirY = 0;
      const skew = (hash01(cs + 2.2) - 0.5) * 0.9;
      if (side === 0) {
        startX = along * hw * 0.86;
        startY = -hh + pad;
        dirX = skew;
        dirY = 1;
      } else if (side === 1) {
        startX = along * hw * 0.86;
        startY = hh - pad;
        dirX = skew;
        dirY = -1;
      } else if (side === 2) {
        startX = -hw + pad;
        startY = along * hh * 0.86;
        dirX = 1;
        dirY = skew;
      } else {
        startX = hw - pad;
        startY = along * hh * 0.86;
        dirX = -1;
        dirY = skew;
      }
      const norm = Math.hypot(dirX, dirY) || 1;
      dirX /= norm;
      dirY /= norm;

      const length = crawlSpan * (0.8 + 0.9 * hash01(cs + 3.3));
      const grow = clamp((t - (0.1 + 0.3 * hash01(cs + 4.4))) / 0.26, 0, 1);
      if (grow <= 0) continue;
      // К концу захвата часть жил гаснет совсем — картинка успокаивается,
      // а не обрывается на полной яркости.
      if (t > 0.66 && hash01(cs + 13.1) > 0.25 + (1 - t) * 2) continue;
      const steps = 10;
      const jitter = crawlSpan * 0.24;
      pctx.beginPath();
      pctx.moveTo(startX, startY);
      let headX = startX;
      let headY = startY;
      const curl = (hash01(cs + 12.7) - 0.5) * 0.5;
      for (let step = 1; step <= steps; step += 1) {
        const k = (step / steps) * grow;
        const wobble = (hash01(cs + step * 2.71 + crackle * 0.43) - 0.5) * jitter;
        // Немного закрутки: жила уходит в сторону, а не идёт по линейке.
        const bend = curl * k * k;
        const bx = dirX * Math.cos(bend) - dirY * Math.sin(bend);
        const by = dirX * Math.sin(bend) + dirY * Math.cos(bend);
        headX = startX + bx * length * k - by * wobble;
        headY = startY + by * length * k + bx * wobble;
        pctx.lineTo(headX, headY);
      }
      const flicker = 0.45 + 0.55 * Math.sin(elapsed * 0.05 + cs);
      pctx.lineJoin = 'round';
      const die = t < 0.6 ? 1 : clamp(1 - (t - 0.6) / 0.32, 0, 1);
      pctx.lineWidth = Math.max(1.8, cellPx * 0.05);
      pctx.strokeStyle = this.withAlpha(color, 0.24 * hold * die * flicker);
      pctx.stroke();
      pctx.lineWidth = Math.max(0.8, cellPx * 0.018);
      pctx.strokeStyle = `rgba(214, 238, 255, ${(0.34 + 0.36 * flicker) * hold * die})`;
      pctx.stroke();
      pctx.lineWidth = Math.max(0.7, cellPx * 0.0095);
      pctx.strokeStyle = `rgba(253, 255, 255, ${(0.7 + 0.3 * flicker) * hold * die})`;
      pctx.stroke();

      // Ветвь — короткий отросток в сторону: без ветвей разряд «нарисованный».
      if (hash01(cs + 9.7) > 0.4 && grow > 0.45) {
        const angle = Math.atan2(dirY, dirX) + (hash01(cs + 6.1) - 0.5) * 1.9;
        const arm = crawlSpan * 0.3 * (0.5 + hash01(cs + 11.1));
        pctx.beginPath();
        pctx.moveTo(headX, headY);
        pctx.lineTo(headX + Math.cos(angle) * arm, headY + Math.sin(angle) * arm);
        pctx.lineWidth = Math.max(0.5, cellPx * 0.009);
        pctx.strokeStyle = `rgba(230, 245, 255, ${0.3 * hold * flicker})`;
        pctx.stroke();
      }

      // Голова разряда: яркая точка, из которой ток «растёт».
      const tip = Math.max(0.8, cellPx * 0.015);
      pctx.fillStyle = `rgba(255, 255, 255, ${0.55 * hold * flicker})`;
      pctx.fillRect(headX - tip / 2, headY - tip / 2, tip, tip);
    }

    // 4. Прилёт снаружи: жилы тянутся к предмету и входят в его ребро. Голова
    //    жилы бежит внутрь, хвост тает — это и есть «втягивание» тока.
    const strands = 11;
    for (let s = 0; s < strands; s += 1) {
      const ss = seed + 11.7 + s * 3.91;
      const angle = hash01(ss) * TAU;
      const edge = rectEdge(angle);
      const far = Math.max(edge * 1.3, reach * (0.45 + 0.45 * hash01(ss + 2.3)));
      const p = smooth((t - (0.06 + 0.2 * hash01(ss + 3.3))) / 0.36);
      if (p <= 0 || p >= 1) continue;
      const headDist = far + (edge * 0.98 - far) * p;
      const tailLen = far * 0.34 * (1 - 0.45 * p);
      const lift = Math.sin(Math.PI * Math.min(1, p * 1.05));
      const segs = 8;
      pctx.beginPath();
      let headX = 0;
      let headY = 0;
      for (let k = 0; k <= segs; k += 1) {
        const dist = headDist + (tailLen * k) / segs;
        const wobble = (hash01(ss + k * 4.13 + crackle * 0.57) - 0.5) * cellPx * 0.07;
        const x = Math.cos(angle) * dist - Math.sin(angle) * wobble;
        const y = Math.sin(angle) * dist + Math.cos(angle) * wobble;
        if (k === 0) {
          headX = x;
          headY = y;
          pctx.moveTo(x, y);
        } else {
          pctx.lineTo(x, y);
        }
      }
      pctx.lineCap = 'round';
      pctx.lineWidth = Math.max(1.2, cellPx * 0.032);
      pctx.strokeStyle = this.withAlpha(color, 0.18 * lift);
      pctx.stroke();
      pctx.lineWidth = Math.max(0.6, cellPx * 0.011);
      pctx.strokeStyle = `rgba(248, 253, 255, ${0.85 * lift})`;
      pctx.stroke();
      pctx.lineCap = 'butt';
      // Искра на голове жилы — она и въезжает в ребро.
      const spark = Math.max(0.9, cellPx * 0.017);
      pctx.fillStyle = `rgba(255, 255, 255, ${0.85 * lift})`;
      pctx.fillRect(headX - spark / 2, headY - spark / 2, spark, spark);
      // В момент входа — короткий крест: контакт с поверхностью предмета.
      if (p > 0.72) {
        const flare = (p - 0.72) / 0.28;
        const arm2 = cellPx * 0.05 * flare;
        pctx.beginPath();
        pctx.moveTo(headX - arm2, headY);
        pctx.lineTo(headX + arm2, headY);
        pctx.moveTo(headX, headY - arm2);
        pctx.lineTo(headX, headY + arm2);
        pctx.strokeStyle = `rgba(226, 244, 255, ${0.5 * (1 - flare) + 0.2})`;
        pctx.lineWidth = Math.max(0.5, cellPx * 0.008);
        pctx.stroke();
      }
    }

    // 4.5. Первый удар: одна яркая жила входит в предмет раньше остальных и
    //      оставляет тлеющую точку контакта. Без него захват начинается
    //      «из тумана» — непонятно, с чего всё пошло.
    {
      const fs = seed + 77.7;
      const angle = -Math.PI / 2 + (hash01(fs) - 0.5) * 0.9;
      const edge = rectEdge(angle);
      const contactX = Math.cos(angle) * edge;
      const contactY = Math.sin(angle) * edge;
      const p = smooth(t / 0.17);
      if (p > 0 && p < 1) {
        const far = Math.max(reach * 0.95, edge * 1.4);
        const headDist = far + (edge * 0.98 - far) * p;
        const tailLen = far * 0.45 * (1 - 0.4 * p);
        const lift = Math.sin(Math.PI * 0.5 * Math.min(1, p * 1.2));
        pctx.beginPath();
        for (let k = 0; k <= 6; k += 1) {
          const dist = headDist + (tailLen * k) / 6;
          const wobble = (hash01(fs + k * 3.3 + crackle * 0.77) - 0.5) * cellPx * 0.05 * (0.4 + k / 6);
          const x = Math.cos(angle) * dist - Math.sin(angle) * wobble;
          const y = Math.sin(angle) * dist + Math.cos(angle) * wobble;
          if (k === 0) pctx.moveTo(x, y);
          else pctx.lineTo(x, y);
        }
        pctx.lineCap = 'round';
        pctx.lineWidth = Math.max(2, cellPx * 0.055);
        pctx.strokeStyle = this.withAlpha(color, 0.34 * lift);
        pctx.stroke();
        pctx.lineWidth = Math.max(0.8, cellPx * 0.017);
        pctx.strokeStyle = `rgba(255, 255, 255, ${0.95 * lift})`;
        pctx.stroke();
        pctx.lineCap = 'butt';
      }
      // Тлеющая точка контакта: три квадрата, гаснут к середине эффекта.
      const ember = clamp(1 - (t - 0.12) / 0.45, 0, 1);
      if (ember > 0.01) {
        const sizes: Array<[number, number]> = [
          [0.05, 0.34],
          [0.1, 0.14],
          [0.18, 0.05],
        ];
        for (const [ratio, alpha] of sizes) {
          const side = cellPx * ratio;
          pctx.fillStyle = `rgba(255, 246, 230, ${alpha * ember})`;
          pctx.fillRect(contactX - side / 2, contactY - side / 2, side, side);
        }
      }
    }

    // 5. Ток по рёбрам: не ровный пунктир, а рваные куски в случайных местах,
    //    которые каждый кадр разряда прыгают. Так ребро «под током», а не
    //    выделено рамочкой. Плюс слабый ровный контур, чтобы силуэт не терялся.
    const chroma = Math.max(0.8, cellPx * 0.014);
    const fragments: Array<{ x1: number; y1: number; x2: number; y2: number; a: number }> = [];
    for (let g = 0; g < 16; g += 1) {
      const gs = seed + 21.3 + g * 1.77 + crackle * 2.91;
      const side = Math.floor(hash01(gs) * 4) % 4;
      const horizontal = side === 0 || side === 1;
      const span = horizontal ? hw : hh;
      const a0 = (hash01(gs + 1.1) * 2 - 1) * span;
      const len = (0.1 + 0.5 * hash01(gs + 2.2)) * span * (hash01(gs + 3.3) > 0.5 ? 1 : -1);
      const a1 = clamp(a0 + len, -span, span);
      const wobble = (hash01(gs + 4.4) - 0.5) * Math.max(0.6, cellPx * 0.022);
      let x1: number;
      let y1: number;
      let x2: number;
      let y2: number;
      if (side === 0) {
        x1 = a0;
        y1 = -hh;
        x2 = a1;
        y2 = -hh + wobble;
      } else if (side === 1) {
        x1 = a0;
        y1 = hh;
        x2 = a1;
        y2 = hh + wobble;
      } else if (side === 2) {
        x1 = -hw;
        y1 = a0;
        x2 = -hw + wobble;
        y2 = a1;
      } else {
        x1 = hw;
        y1 = a0;
        x2 = hw + wobble;
        y2 = a1;
      }
      fragments.push({ x1, y1, x2, y2, a: 0.3 + 0.7 * hash01(gs + 5.5) });
    }
    // Ровный контур: держит силуэт предмета между вспышками фрагментов.
    pctx.lineWidth = Math.max(0.8, cellPx * 0.014);
    pctx.strokeStyle = `rgba(236, 246, 255, ${0.16 * hold})`;
    pctx.strokeRect(-hw, -hh, hw * 2, hh * 2);

    // Фрагменты рисуются пачками: два «жарких» набора вместо 16 отдельных
    // обводок — так слой стоит 8 вызовов, а не 64.
    for (const hot of [true, false]) {
      const list = fragments.filter((f) => (hot ? f.a >= 0.6 : f.a < 0.6));
      if (list.length === 0) continue;
      const scale = hot ? 1 : 0.45;
      const trace = () => {
        pctx.beginPath();
        for (const f of list) {
          pctx.moveTo(f.x1, f.y1);
          pctx.lineTo(f.x2, f.y2);
        }
      };
      // Красный и голубой сдвиги — аберрация, как у стекла барьера.
      pctx.lineWidth = Math.max(0.8, cellPx * 0.014);
      pctx.strokeStyle = `rgba(255, 92, 108, ${0.26 * hold * scale})`;
      pctx.save();
      pctx.translate(-chroma, chroma * 0.4);
      trace();
      pctx.stroke();
      pctx.restore();
      pctx.strokeStyle = `rgba(96, 210, 255, ${0.26 * hold * scale})`;
      pctx.save();
      pctx.translate(chroma, -chroma * 0.4);
      trace();
      pctx.stroke();
      pctx.restore();
      // Свечение и белая жила.
      pctx.lineWidth = Math.max(1.6, cellPx * 0.045);
      pctx.strokeStyle = this.withAlpha(color, 0.2 * hold * scale);
      trace();
      pctx.stroke();
      pctx.lineWidth = Math.max(0.7, cellPx * 0.012);
      pctx.strokeStyle = `rgba(246, 252, 255, ${0.6 * hold * scale})`;
      trace();
      pctx.stroke();
    }

    // 6. Защёлкивание: углы вспыхивают короткими уголками — момент, когда
    //    контроль взят. Это единственный «щелчок» в эффекте.
    if (lock > 0.01) {
      const arm = Math.min(hw, hh) * (0.4 + 0.9 * lock);
      pctx.lineWidth = Math.max(1, cellPx * 0.022);
      pctx.strokeStyle = `rgba(255, 255, 255, ${0.7 * lock})`;
      const corners: Array<[number, number, number, number]> = [
        [-1, -1, 1, 1],
        [1, -1, -1, 1],
        [-1, 1, 1, -1],
        [1, 1, -1, -1],
      ];
      for (const [cx, cy, dx, dy] of corners) {
        const x = cx * (hw + pad);
        const y = cy * (hh + pad);
        pctx.beginPath();
        pctx.moveTo(x + dx * arm, y);
        pctx.lineTo(x, y);
        pctx.lineTo(x, y + dy * arm);
        pctx.stroke();
      }
    }

    // 7. Пыль и стружка, которую ток втягивает в предмет: летит внутрь и
    //    гаснет на грани. Без этого «прилёт» кажется наклейкой. Эллипс, чтобы
    //    поток соответствовал форме предмета.
    const dustRx = hw + cellPx * 0.55;
    const dustRy = hh + cellPx * 0.55;
    for (let d = 0; d < 26; d += 1) {
      const ds = seed + d * 0.79;
      const angle = hash01(ds) * TAU;
      const k = clamp((t - 0.12 * hash01(ds + 2.9)) / 0.5, 0, 1);
      if (k <= 0 || k >= 1) continue;
      const shrink = 1 - k;
      const twinkle = hash01(ds + crackle * 0.53);
      const size = Math.max(0.6, cellPx * 0.011 * (0.5 + twinkle));
      const px = Math.cos(angle) * dustRx * shrink;
      const py = Math.sin(angle) * dustRy * shrink;
      pctx.beginPath();
      pctx.moveTo(px + Math.cos(angle) * size * 4, py + Math.sin(angle) * size * 4);
      pctx.lineTo(px, py);
      pctx.strokeStyle = `rgba(228, 244, 255, ${0.34 * (1 - k) * (0.35 + 0.65 * twinkle)})`;
      pctx.lineWidth = Math.max(0.5, cellPx * 0.008);
      pctx.stroke();
    }

    // 8. Остаток: редкие искры уходят вверх и гаснут уже после захвата.
    for (let e = 0; e < 6; e += 1) {
      const es = seed + e * 2.13;
      const k = clamp((t - 0.55) / 0.45, 0, 1);
      if (k <= 0) continue;
      const x = (hash01(es + 1.7) * 2 - 1) * hw * 0.9;
      const y = -hh - k * hh * 1.1 * (0.4 + 0.8 * hash01(es + 2.1));
      pctx.beginPath();
      pctx.moveTo(x + (hash01(es + 3.3) - 0.5) * cellPx * 0.03, y + hh * 0.1);
      pctx.lineTo(x, y);
      pctx.strokeStyle = `rgba(240, 250, 255, ${0.32 * (1 - k)})`;
      pctx.lineWidth = Math.max(0.5, cellPx * 0.007);
      pctx.stroke();
    }

    // 9. Ударный кадр: в первые ~60 мс предмет вспыхивает целиком. Один кадр
    //    «пересвета» — самый дешёвый способ сделать захват ощутимым.
    const impact = clamp01(1 - t / 0.07);
    if (impact > 0) {
      pctx.fillStyle = `rgba(255, 255, 255, ${0.5 * impact})`;
      pctx.fillRect(-hw, -hh, hw * 2, hh * 2);
      pctx.fillStyle = this.withAlpha(color, 0.3 * impact);
      pctx.fillRect(-hw * 1.08, -hh * 1.08, hw * 2.16, hh * 2.16);
    }

    // 10. Остывание: после захвата кромки ещё горячие — белый переходит в цвет
    //     предмета, по рёбрам пробегают последние короткие разряды.
    const cooling = clamp((t - 0.42) / 0.58, 0, 1);
    if (cooling > 0 && cooling < 1) {
      const hot = 1 - cooling;
      const edges: Array<[number, number, number, number]> = [
        [-hw, -hh, hw, -hh],
        [hw, -hh, hw, hh],
        [hw, hh, -hw, hh],
        [-hw, hh, -hw, -hh],
      ];
      pctx.lineWidth = Math.max(0.8, cellPx * 0.014);
      for (let e = 0; e < edges.length; e += 1) {
        const [ax, ay, bx, by] = edges[e];
        // Кромка гаснет не вся сразу: у каждого ребра своя фаза.
        const local = clamp01(hot * 1.6 - hash01(seed + e * 3.3) * 0.6);
        if (local <= 0.01) continue;
        pctx.strokeStyle = `rgba(255, 255, 255, ${0.55 * local})`;
        pctx.beginPath();
        pctx.moveTo(ax, ay);
        pctx.lineTo(bx, by);
        pctx.stroke();
        // Тлеющий след под белой кромкой — цвет предмета ещё «держит» тепло.
        pctx.strokeStyle = this.withAlpha(color, 0.32 * local);
        pctx.lineWidth = Math.max(1.4, cellPx * 0.03);
        pctx.beginPath();
        pctx.moveTo(ax, ay);
        pctx.lineTo(bx, by);
        pctx.stroke();
        pctx.lineWidth = Math.max(0.8, cellPx * 0.014);
      }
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
      if (death && performance.now() - death.startedAt < deathTotal(death)) continue;
      // Личный таймер: пока не истёк — стрелок нет.
      if (!this.isDm && view.readyAt > now) continue;
      // Вне обзора чужие стрелки не рисуем: их куба всё равно не видно.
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
        // Стрелка — только настоящий шаг. Мебель «стрелкой» больше не
        // помечается: её знак «?» живёт на самом корпусе (drawFurnitureMarks).
        const outcome = evaluateStep(
          view.cell,
          dir,
          view.playerId,
          selfOccupied,
          this.gateOpen,
          Boolean(this.lock?.solved)
        );
        if (outcome.kind === 'blocked') continue;

        // Точка ровно на границе клеток: половина клетки от центра куба.
        const ax = cx + dx * cellPx * 0.5;
        const ay = cy + dy * cellPx * 0.5;
        const size = Math.max(6, cellPx * 0.105);
        // Шаг в барьер — не движение, а взаимодействие со стеклом; шаг к
        // мебели — взаимодействие с мебелью.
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
          // Взаимодействие с барьером: тот же залитый стиль и то же место на
          // линии, но вместо стрелки — «?». Такой же знак висит и на мебели.
          this.paintQuestionMark(Math.max(13, cellPx * 0.23), view.color, arrowDim, breathe);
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

  /**
   * «?» у мебели — на месте стрелки шага и едет вместе с кубом.
   *
   * У барьера знак не «висит на стекле»: он стоит там, где была бы стрелка, и
   * потому сдвигается вместе с кубом, пока тот доезжает до клетки. У мебели
   * теперь ровно так же: точка берётся от **живой** позиции куба (`view.x`,
   * `view.y`, а не от номера клетки), поэтому знак подъезжает вместе с ним, а
   * не прыгает на границу клеток в конце хода.
   *
   * Место — половина клетки от центра куба в сторону мебели, по оси: **сбоку**
   * (кубик в той же строке, что и радио) или **сверху** (кубик под радио; у
   * панели замка — всегда сверху, она висит над туннелем). Наискосок знака нет
   * вовсе: там это место занимает стрелка шага, и знак воровал бы у неё клик.
   *
   * Это не шаг: клик по знаку открывает интерфейс, а кубик остаётся на месте.
   * Рисуется знак последним слоем кадра — поверх корпуса, обзора и барьера.
   */
  private drawFurnitureMarks(time: number): void {
    this.furnitureMarks = [];
    const targets: PlayerView[] = [];
    if (this.isDm) {
      for (const view of this.views.values()) targets.push(view);
    } else {
      const me = this.selfView();
      if (me) targets.push(me);
    }
    if (targets.length === 0) return;

    const cellPx = this.cell * this.zoom;
    const breathe = 0.82 + 0.18 * Math.sin(time * 3.4);
    // Поле клика — как у барьерного «?»: палец должен попадать без прицела.
    const radius = Math.max(24, cellPx * 0.22);
    // И кегль тот же, что у барьера: один знак на всю карту.
    const fontPx = Math.max(13, cellPx * 0.23);

    const now = this.serverNow();
    for (const view of targets) {
      // Пока куб рассыпается или летит на возрождение, знаков у него нет.
      const death = this.deaths.get(view.key);
      if (death && performance.now() - death.startedAt < deathTotal(death)) continue;
      // Кнопка взаимодействия живёт по тому же личному кд, что и шаг: пока
      // кубик не готов, знака нет вовсе — совсем как «?» у барьера, который
      // появляется вместе со стрелками и вместе с ними и гаснет.
      if (!this.isDm && view.readyAt > now) continue;

      // Свет: своя клетка освещена всегда, иначе знака не видно вовсе.
      const lit = this.cellAlpha(view.cell.x, view.cell.y) > 0.05;
      const marks: Array<{
        what: 'radio' | 'lock';
        dir: GameDir;
        x: number;
        y: number;
        lit: boolean;
      }> = [];

      // Живой центр куба: знак стоит на полклетки от него, как стрелка шага.
      const cx = this.screenX(view.x);
      const cy = this.screenY(view.y);

      if (isNearRadio(view.cell)) {
        const dx = GAME_RADIO_CELL.x - view.cell.x;
        const dy = GAME_RADIO_CELL.y - view.cell.y;
        if (dy === 0 && dx !== 0) {
          const dir: GameDir = dx > 0 ? 'e' : 'w';
          marks.push({ what: 'radio', dir, x: cx + Math.sign(dx) * cellPx * 0.5, y: cy, lit });
        } else if (dx === 0 && dy !== 0) {
          const dir: GameDir = dy > 0 ? 's' : 'n';
          marks.push({ what: 'radio', dir, x: cx, y: cy + Math.sign(dy) * cellPx * 0.5, lit });
        }
        // Наискосок — знака нет: там стоит стрелка шага.
      }

      if (isNearLockPad(view.cell)) {
        // Панель висит над туннелем: знак только сверху, над кубиком.
        marks.push({ what: 'lock', dir: 'n', x: cx, y: cy - cellPx * 0.5, lit });
      }

      for (const mark of marks) {
        if (!mark.lit) continue;
        if (mark.x + radius < 0 || mark.y + radius < 0) continue;
        if (mark.x - radius > this.width || mark.y - radius > this.height) continue;
        // Знак рисуем тем же методом, что и у барьера: один стиль на всю карту.
        this.ctx.save();
        this.ctx.translate(mark.x, mark.y);
        this.paintQuestionMark(fontPx, view.color, clamp(view.dim, 0, 1), breathe);
        this.ctx.restore();
        this.furnitureMarks.push({
          what: mark.what,
          playerId: view.playerId,
          dir: mark.dir,
          x: mark.x,
          y: mark.y,
          radius,
        });
      }
    }
  }

  /**
   * Тьма обзора обратно на мебель.
   *
   * Радио и панель замка рисуются **после** маски обзора — иначе их клетки,
   * куда нельзя ступить, полигон зрения не накрывает и корпус пропадал бы
   * совсем. Из-за этого мебель вылезала целиком на чёрном поле: комната
   * тёмная, а ящик радио стоит целый. Здесь по их прямоугольникам ещё раз
   * кладётся тот же готовый слой тьмы (он уже посчитан для кадра), поэтому
   * виден ровно тот кусок мебели, который попал в обзор — срез по стене,
   * тени и краю радиуса, а не целый корпус в темноте.
   */
  private shadeFurniture(): void {
    if (this.isDm || this.selfPlayerId === null) return;
    const layer = this.fogLayerCanvas;
    if (!layer || layer.width === 0) return;

    const cellPx = this.cell * this.zoom;
    const rects = [
      {
        x: this.screenX(GAME_RADIO_CELL.x),
        y: this.screenY(GAME_RADIO_CELL.y),
        w: cellPx,
        h: cellPx,
      },
      this.lockPadRect(),
    ];

    const kx = layer.width / this.width;
    const ky = layer.height / this.height;
    const ctx = this.ctx;
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'medium';
    for (const rect of rects) {
      const x0 = Math.max(0, Math.floor(rect.x));
      const y0 = Math.max(0, Math.floor(rect.y));
      const x1 = Math.min(this.width, Math.ceil(rect.x + rect.w));
      const y1 = Math.min(this.height, Math.ceil(rect.y + rect.h));
      if (x1 <= x0 || y1 <= y0) continue;
      ctx.drawImage(layer, x0 * kx, y0 * ky, (x1 - x0) * kx, (y1 - y0) * ky, x0, y0, x1 - x0, y1 - y0);
    }
    ctx.restore();
  }

  /**
   * Знак «?» — ровно тот же, что перед барьером: залитый глиф в цвете куба,
   * тёмная кромка и свечение. Никакого отдельного фона: знак лежит прямо на
   * мебели, лицом к игроку, поэтому его видно и на дереве радио, и на металле
   * панели замка. Координаты берёт из текущего трансформа контекста.
   */
  private paintQuestionMark(fontPx: number, color: string, dim: number, breathe: number): void {
    const ctx = this.ctx;
    const arrowColor = this.mix(color, '#08090d', clamp(dim, 0, 1) * 0.7);
    const glow = 0.9 * (1 - 0.7 * dim);
    const blur = 12 * (1 - 0.6 * dim);
    ctx.globalAlpha = breathe;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${fontPx}px "Inter", system-ui, -apple-system, "Segoe UI", sans-serif`;
    const mark = ctx.createLinearGradient(0, -fontPx * 0.5, 0, fontPx * 0.5);
    mark.addColorStop(0, this.mix(arrowColor, '#ffffff', 0.3 * (1 - 0.7 * dim)));
    mark.addColorStop(1, this.mix(arrowColor, '#000000', 0.18));
    ctx.fillStyle = mark;
    ctx.shadowColor = this.withAlpha(arrowColor, glow);
    ctx.shadowBlur = blur;
    ctx.fillText('?', 0, fontPx * 0.06);
    // Тонкий глиф сам по себе легче треугольника — подталкиваем контуром.
    ctx.lineWidth = Math.max(1, fontPx * 0.055);
    ctx.strokeStyle = mark;
    ctx.strokeText('?', 0, fontPx * 0.06);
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
