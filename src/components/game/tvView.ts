import type { GameTvEmotion, GameTvPhase } from '../../lib/gameProtocol';
import { resolvePublicAssetUrl } from '../../lib/cdnAssets';
import { TV_FACE_GEOMETRY, TV_FACE_METRICS, type TvFacePart } from './tvFaceArt';

/**
 * Отрисовка телевизора — первого существа под контролем мастера.
 *
 * Морды — сами присланные спрайты: глаза и рот вырезаны из картинок один к
 * одному (public/tv/*.png, белое на прозрачном) и собраны обратно по геометрии
 * из `tvFaceArt.ts`. Глаза и рот — отдельные слои, поэтому глаза едут за
 * курсором мастера и моргают, а рот переключается на «говорящий» кадр.
 *
 * Модуль не знает ни про карту, ни про камеру: ему отдают готовую экранную
 * рамку, фазу и «степень пробуждения».
 */

export interface TvFrame {
  ctx: CanvasRenderingContext2D;
  /** Экранная рамка корпуса. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 0 — выключен (белый шум), 1 — проснулся полностью. */
  awake: number;
  phase: GameTvPhase;
  /** 0…1 внутри перехода `waking`/`sleeping`. */
  progress: number;
  emotion: GameTvEmotion;
  /** Кадр рта: true — открыт (спрайт `*speak`), false — закрыт. */
  mouthOpen: boolean;
  /** 0…1 прикрытые глаза. */
  blink: number;
  /** Куда смотрит мастер: −1…1. Глаза смещаются чуть-чуть, без зрачков. */
  look: { x: number; y: number };
  /**
   * Помехи после смены лица: 1 сразу после переключения и гаснет за полсекунды.
   * Пока рябь идёт, смена морды (и подгрузка картинки) не видна.
   */
  glitch: number;
  /** Секунды с начала — для шума, мерцания и вращения глифа. */
  time: number;
}

type Screen = { x: number; y: number; w: number; h: number };

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const WHITE = '246, 250, 255';

/** Псевдошум без скачков: одинаковый кадр — одинаковое зерно. */
function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Плавная ступенька — для проявления морды. */
function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

// ------------------------------------------------------------------ морда

/**
 * Готовые картинки морды. По умолчанию — обычный `Image`, который браузер
 * подтягивает из `public/tv`; тесты и офскрин-рендеры могут подменить фабрику
 * своей (см. `setTvImageFactory`), чтобы картинки были уже декодированы.
 */
type TvImage = CanvasImageSource & {
  width: number;
  height?: number;
  naturalWidth?: number;
  complete?: boolean;
  decode?: () => Promise<void>;
};

interface FaceSlot {
  image: TvImage;
  /** Картинка декодирована и её можно рисовать — до этого морду не показываем. */
  ready: boolean;
}

let createImage: ((src: string) => TvImage) | null = null;
const imageCache = new Map<string, FaceSlot>();

/** Префикс путей к спрайтам морды: `tv/natural-eyes.png` и т.д. */
let artBase = 'tv/';

/** Подмена фабрики картинок (null — вернуть браузерную). */
export function setTvImageFactory(
  factory: ((src: string) => TvImage) | null,
  base = 'tv/'
): void {
  createImage = factory;
  artBase = base;
  imageCache.clear();
  staticTiles = undefined;
}

/**
 * Откуда брать картинку морды: сначала CDN-зеркало (в РФ Cloudflare режут на
 * 16 КБ, а спрайты как раз мелкие), при ошибке — свой origin.
 */
function faceSources(src: string): string[] {
  const originPath = `/${src}`;
  const cdn = resolvePublicAssetUrl(src);
  return cdn === originPath ? [originPath] : [cdn, originPath];
}

/**
 * Одна деталь морды. Картинка грузится один раз и попадает в кэш; пока она не
 * декодирована, `facePart` возвращает null — и морда не рисуется вообще,
 * поэтому «сначала глаза, потом рот» больше не бывает.
 */
function facePart(name: string): TvImage | null {
  const src = `${artBase}${name}.png`;
  const cached = imageCache.get(src);
  if (cached) return cached.ready ? cached.image : null;
  if (!createImage && typeof Image === 'undefined') return null;

  if (createImage) {
    const injected = createImage(src);
    const slot: FaceSlot = { image: injected, ready: (injected.naturalWidth ?? injected.width) > 0 };
    imageCache.set(src, slot);
    return slot.ready ? injected : null;
  }

  const el = new Image();
  const image = el as unknown as TvImage;
  const slot: FaceSlot = { image, ready: false };
  imageCache.set(src, slot);

  const markReady = () => {
    if (el.naturalWidth <= 0) return;
    slot.ready = true;
  };

  const sources = faceSources(src);
  let index = 0;
  // Быстрый переход на свой origin: если зеркало молчит, ждать его секундами
  // нельзя — морда нужна сразу.
  let rescue: ReturnType<typeof setTimeout> | null = null;
  const scheduleRescue = () => {
    if (typeof setTimeout !== 'function' || index + 1 >= sources.length) return;
    rescue = setTimeout(() => {
      if (slot.ready) return;
      index += 1;
      el.src = sources[index];
    }, 1200);
  };

  el.addEventListener('load', () => {
    if (rescue) clearTimeout(rescue);
    markReady();
  });
  el.addEventListener('error', () => {
    if (index + 1 >= sources.length) return;
    index += 1;
    el.src = sources[index];
    scheduleRescue();
  });

  el.src = sources[0];
  scheduleRescue();

  // `decode()` — самый честный признак готовности: после него drawImage
  // гарантированно не ждёт сеть и не мигает пустотой.
  if (typeof el.decode === 'function') {
    el.decode().then(markReady).catch(markReady);
  }

  return null;
}

/**
 * Прогреть всю морду заранее: двадцать один маленький спрайт, но если тянуть
 * их в момент пробуждения, лицо «собирается» на глазах. Вызывается один раз
 * при старте сцены; глаза и рты закрытых эмоций — сразу, «говорящие» кадры —
 * в простое.
 */
export function preloadTvFaces(): void {
  const emotions = Object.keys(TV_FACE_GEOMETRY);
  for (const emotion of emotions) {
    facePart(`${emotion}-eyes`);
    facePart(`${emotion}-mouth`);
  }
  const later = () => {
    for (const emotion of emotions) facePart(`${emotion}-mouth-open`);
  };
  const idle = (globalThis as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback;
  if (typeof idle === 'function') idle(later);
  else if (typeof setTimeout === 'function') setTimeout(later, 120);
}

/**
 * Готова ли морда эмоции целиком. Пока нет — экран держит «снег»: лучше
 * слабый сигнал, чем пустое стекло на полсекунды.
 */
export function isFaceReady(emotion: GameTvEmotion): boolean {
  return Boolean(facePart(`${emotion}-eyes`) && facePart(`${emotion}-mouth`));
}

/** Насколько сильно глаза тянутся за курсором: чуть-чуть, но заметно. */
const LOOK_X = 0.085;
const LOOK_Y = 0.05;

/**
 * Морда собирается из двух картинок — глаза и рот — по геометрии исходников.
 * Масштаб один на все эмоции (рамка `TV_FACE_METRICS`), поэтому глаза и рот у
 * каждой морды ровно того же размера, что и у остальных: меняется форма, а не
 * размер. Глаза центрируются по экрану и едут за курсором, рот стоит на своём
 * месте относительно глаз.
 */
function drawFace(frame: TvFrame, screen: Screen, alpha: number): void {
  const { ctx, emotion, blink, look, mouthOpen } = frame;
  const geo = TV_FACE_GEOMETRY[emotion] ?? TV_FACE_GEOMETRY.natural;
  const eyes = facePart(`${emotion}-eyes`);
  const mouthClosed = facePart(`${emotion}-mouth`);
  // Морда появляется целиком: без рта глаза не показываем, иначе лицо
  // «догружается» на глазах.
  if (!eyes || !mouthClosed) return;
  const mouthOpenImage = mouthOpen ? facePart(`${emotion}-mouth-open`) : null;
  const mouth = mouthOpenImage ?? mouthClosed;

  const { width: frameW, above, below } = TV_FACE_METRICS;
  const scale = Math.min((screen.w * 0.84) / frameW, (screen.h * 0.88) / (above + below));

  const dx = look.x * screen.w * LOOK_X;
  const dy = look.y * screen.h * LOOK_Y;
  const eyeW = geo.eyes.w * scale;
  const eyeH = geo.eyes.h * scale;
  const centerX = screen.x + screen.w / 2 + dx;
  const centerY = screen.y + screen.h / 2 + ((above - below) / 2) * scale + dy;
  const left = centerX - eyeW / 2;
  const top = centerY - eyeH / 2;

  ctx.save();
  ctx.beginPath();
  ctx.rect(screen.x, screen.y, screen.w, screen.h);
  ctx.clip();
  ctx.globalAlpha *= alpha;
  ctx.shadowColor = 'rgba(214, 232, 255, 0.28)';
  ctx.shadowBlur = Math.max(2, screen.h * 0.04);

  // Моргание: глаза сплющиваются к своей середине, как кадр спрайта.
  ctx.save();
  ctx.translate(left + eyeW / 2, top + eyeH / 2);
  ctx.scale(1, 1 - clamp01(blink) * 0.86);
  ctx.drawImage(eyes, -eyeW / 2, -eyeH / 2, eyeW, eyeH);
  ctx.restore();

  // «Говорящий» кадр мог не догрузиться — тогда держим закрытый рот, а не
  // исчезающий: лицо не должно мигать.
  const part: TvFacePart = mouthOpenImage ? geo.open : geo.mouth;
  ctx.drawImage(mouth, left + part.x * scale, top + part.y * scale, part.w * scale, part.h * scale);

  ctx.restore();
}

// ------------------------------------------------------------------ глифы

/** «Включение»: круговая стрелка, как на спрайте `on`. */
function drawBootGlyph(ctx: CanvasRenderingContext2D, screen: Screen, alpha: number, angle: number): void {
  const r = screen.h * 0.17;
  const cx = screen.x + screen.w / 2;
  const cy = screen.y + screen.h / 2;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = `rgba(${WHITE}, 0.9)`;
  ctx.fillStyle = `rgba(${WHITE}, 0.9)`;
  ctx.lineWidth = Math.max(1.5, screen.h * 0.035);
  ctx.lineCap = 'round';
  ctx.shadowColor = `rgba(214, 236, 255, 0.6)`;
  ctx.shadowBlur = Math.max(4, screen.h * 0.16);

  ctx.beginPath();
  ctx.arc(cx, cy, r, angle, angle + Math.PI * 1.55);
  ctx.stroke();

  // Наконечник стрелки на конце дуги.
  const tip = angle + Math.PI * 1.55;
  const tx = cx + Math.cos(tip) * r;
  const ty = cy + Math.sin(tip) * r;
  const size = r * 0.42;
  const tangent = tip + Math.PI / 2;
  ctx.beginPath();
  ctx.moveTo(tx + Math.cos(tangent) * size, ty + Math.sin(tangent) * size);
  ctx.lineTo(tx + Math.cos(tangent + 2.4) * size, ty + Math.sin(tangent + 2.4) * size);
  ctx.lineTo(tx + Math.cos(tangent - 2.4) * size, ty + Math.sin(tangent - 2.4) * size);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** «Выключение»: значок питания, как на спрайте `off`. */
function drawOffGlyph(ctx: CanvasRenderingContext2D, screen: Screen, alpha: number): void {
  const r = screen.h * 0.17;
  const cx = screen.x + screen.w / 2;
  const cy = screen.y + screen.h / 2;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = `rgba(${WHITE}, 0.88)`;
  ctx.lineWidth = Math.max(1.5, screen.h * 0.035);
  ctx.lineCap = 'round';
  ctx.shadowColor = `rgba(214, 236, 255, 0.5)`;
  ctx.shadowBlur = Math.max(4, screen.h * 0.14);
  ctx.beginPath();
  ctx.arc(cx, cy, r, -Math.PI * 0.34, Math.PI * 1.34);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx, cy - r * 1.15);
  ctx.lineTo(cx, cy - r * 0.05);
  ctx.stroke();
  ctx.restore();
}

// ------------------------------------------------------------------ шум

/**
 * Плитки «снега». Настоящий кинескоп сыпет зерном в пиксель — рисовать тысячи
 * прямоугольников на кадр бессмысленно, поэтому шум готовится один раз: три
 * плитки плотного зерна, мягкие пятна и структура строк развёртки. Дальше это
 * просто сдвигаемые узоры — дёшево и по-настоящему плотно.
 */
interface StaticTiles {
  grain: HTMLCanvasElement[];
  soft: HTMLCanvasElement;
  scan: HTMLCanvasElement;
  size: number;
}

const STATIC_SIZE = 96;
let staticTiles: StaticTiles | null | undefined;

function makeStaticCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function fillGrain(canvas: HTMLCanvasElement, seed: number): boolean {
  const ctx = canvas.getContext('2d');
  if (!ctx || typeof ctx.createImageData !== 'function') return false;
  const image = ctx.createImageData(STATIC_SIZE, STATIC_SIZE);
  if (!image || !image.data) return false;
  const data = image.data;
  let state = seed * 2654435761;
  const rand = () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
  for (let i = 0; i < data.length; i += 4) {
    // Плотное зерно: много тёмных провалов, но и много ярких точек — так шум
    // читается «снегом», а не ровной серой пеленой.
    const r = rand();
    // Больше половины зерна — тёмное: настоящий «снег» сверкает точками на
    // почти чёрном поле, а не заливает экран белым.
    const level = r < 0.58 ? r * 34 : 8 + Math.pow(r, 1.6) * 247;
    const l = level | 0;
    data[i] = l;
    data[i + 1] = l;
    data[i + 2] = Math.min(255, l + (rand() * 10) | 0);
    data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  return true;
}

function buildStaticTiles(): StaticTiles | null {
  const grain: HTMLCanvasElement[] = [];
  for (let i = 0; i < 3; i += 1) {
    const canvas = makeStaticCanvas(STATIC_SIZE, STATIC_SIZE);
    if (!canvas || !fillGrain(canvas, i + 1)) return null;
    grain.push(canvas);
  }

  // Мягкие пятна: редкая плитка, растянутая на экран — зерно не бывает
  // равномерным, у него есть крупные сгустки и провалы.
  const soft = makeStaticCanvas(12, 12);
  const softCtx = soft?.getContext('2d');
  if (!soft || !softCtx || typeof softCtx.createImageData !== 'function') return null;
  const softImage = softCtx.createImageData(12, 12);
  for (let i = 0; i < softImage.data.length; i += 4) {
    const l = 20 + Math.random() * 150;
    softImage.data[i] = l;
    softImage.data[i + 1] = l;
    softImage.data[i + 2] = l;
    softImage.data[i + 3] = 255;
  }
  softCtx.putImageData(softImage, 0, 0);

  // Строки развёртки: тёмная линия каждые три пикселя.
  const scan = makeStaticCanvas(1, 3);
  const scanCtx = scan?.getContext('2d');
  if (!scan || !scanCtx) return null;
  scanCtx.fillStyle = 'rgba(0, 0, 0, 0.42)';
  scanCtx.fillRect(0, 2, 1, 1);

  return { grain, soft, scan, size: STATIC_SIZE };
}

function getStaticTiles(): StaticTiles | null {
  if (staticTiles === undefined) staticTiles = buildStaticTiles();
  return staticTiles;
}

/** Белый шум на экране: плотное зерно, строки развёртки, полоса и срыв канала. */
function drawStatic(frame: TvFrame, screen: Screen, amount: number): void {
  const { ctx } = frame;
  const strength = clamp01(amount);
  if (strength <= 0.01) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(screen.x, screen.y, screen.w, screen.h);
  ctx.clip();

  // Стекло под зерном: чуть светлее чистого чёрного, иначе снег «висит» в пустоте.
  ctx.fillStyle = `rgba(16, 19, 25, ${0.7 * strength})`;
  ctx.fillRect(screen.x, screen.y, screen.w, screen.h);

  const tiles = getStaticTiles();
  const tick = Math.floor(frame.time * 60);

  if (tiles) {
    const size = tiles.size;
    const ox = (tick * 37) % size;
    const oy = (tick * 53) % size;

    ctx.globalCompositeOperation = 'lighter';

    // 1. Плотное зерно в пиксель, два слоя со сдвигом: кадр не читается как
    //    один повторяющийся узор, и снег «шевелится» каждый кадр.
    const grainA = ctx.createPattern(tiles.grain[tick % tiles.grain.length], 'repeat');
    const grainB = ctx.createPattern(tiles.grain[(tick + 2) % tiles.grain.length], 'repeat');
    if (grainA) {
      ctx.save();
      ctx.translate(-ox, -oy);
      ctx.globalAlpha = Math.min(1, 0.82 * strength);
      ctx.fillStyle = grainA;
      ctx.fillRect(screen.x + ox, screen.y + oy, screen.w, screen.h);
      ctx.restore();
    }
    if (grainB) {
      ctx.save();
      ctx.translate(-ox * 0.4 - 13, -oy * 0.7 - 7);
      ctx.globalAlpha = Math.min(1, 0.34 * strength);
      ctx.fillStyle = grainB;
      ctx.fillRect(screen.x + ox * 0.4 + 13, screen.y + oy * 0.7 + 7, screen.w, screen.h);
      ctx.restore();
    }

    // 2. Крупные сгустки: медленно ползут вниз — картинка «дышит».
    const softPattern = ctx.createPattern(tiles.soft, 'repeat');
    if (softPattern) {
      const scale = 7;
      const driftY = ((tick * 2) % 64) / 64;
      ctx.save();
      ctx.globalAlpha = Math.min(1, 0.22 * strength);
      ctx.translate(screen.x, screen.y + driftY * scale * 12 - scale * 12);
      ctx.scale(scale, scale);
      ctx.fillStyle = softPattern;
      ctx.fillRect(0, 0, screen.w / scale, screen.h / scale + 24);
      ctx.restore();
    }

    ctx.globalCompositeOperation = 'source-over';

    // 3. Строки развёртки — постоянная структура кинескопа, поверх зерна.
    const scanPattern = ctx.createPattern(tiles.scan, 'repeat');
    if (scanPattern) {
      ctx.globalAlpha = Math.min(1, 0.9 * strength);
      ctx.fillStyle = scanPattern;
      ctx.fillRect(screen.x, screen.y, screen.w, screen.h);
    }
    ctx.globalAlpha = 1;
  } else {
    // Запасной путь (тесты и офскрин без ImageData): то же зерно вручную.
    const grains = Math.max(240, Math.round((screen.w * screen.h) / 26));
    for (let i = 0; i < grains; i += 1) {
      const seed = i * 1.37 + tick * 0.719;
      const gx = screen.x + hash01(seed) * screen.w;
      const gy = screen.y + hash01(seed + 3.3) * screen.h;
      const size = 1 + hash01(seed + 7.1) * 1.6;
      const alpha = (0.06 + hash01(seed + 11.7) * 0.5) * strength;
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
      ctx.fillRect(gx, gy, size, size);
    }
    ctx.fillStyle = `rgba(0, 0, 0, ${0.28 * strength})`;
    for (let y = screen.y; y < screen.y + screen.h; y += 3) {
      ctx.fillRect(screen.x, y, screen.w, 1);
    }
  }

  // 4. Бегущая полоса кадровой синхронизации.
  const bandY = screen.y + ((frame.time * 0.36) % 1) * screen.h;
  const band = ctx.createLinearGradient(0, bandY - screen.h * 0.14, 0, bandY + screen.h * 0.14);
  band.addColorStop(0, 'rgba(255, 255, 255, 0)');
  band.addColorStop(0.5, `rgba(255, 255, 255, ${0.07 * strength})`);
  band.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = band;
  ctx.fillRect(screen.x, bandY - screen.h * 0.14, screen.w, screen.h * 0.28);

  // 5. Срыв строк: редкие светлые полосы через весь экран.
  for (let i = 0; i < 4; i += 1) {
    const seed = i + tick * 0.213;
    if (hash01(seed + 4.4) < 0.55) continue;
    const y = screen.y + hash01(seed + 1.9) * screen.h;
    const h = 1 + hash01(seed + 8.2) * 2;
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.05 + hash01(seed + 5.5) * 0.12) * strength})`;
    ctx.fillRect(screen.x, y, screen.w, h);
  }

  ctx.restore();
}

// ------------------------------------------------------------------ корпус

/** Корпус и экран целиком. */
export function drawTelevision(frame: TvFrame): void {
  const { ctx, x, y, w, h, awake, time, phase, progress } = frame;

  ctx.save();

  // Ореол: выключенный телевизор почти не светит, живой — дышит.
  const breathe = 0.5 + 0.5 * Math.sin(time * 1.15);
  const halo = ctx.createRadialGradient(x + w / 2, y + h / 2, w * 0.15, x + w / 2, y + h / 2, w * 0.78);
  halo.addColorStop(0, `rgba(214, 236, 255, ${0.05 + 0.1 * awake * (0.6 + 0.4 * breathe)})`);
  halo.addColorStop(1, 'rgba(180, 205, 255, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(x - w * 0.5, y - h * 0.7, w * 2, h * 2.4);

  // Корпус: строгий прямоугольник, без скруглений.
  ctx.fillStyle = '#05060a';
  ctx.fillRect(x, y, w, h);

  const bezel = Math.max(2, h * 0.07);
  const screen: Screen = { x: x + bezel, y: y + bezel, w: w - bezel * 2, h: h - bezel * 2 };

  const glass = ctx.createLinearGradient(screen.x, screen.y, screen.x, screen.y + screen.h);
  glass.addColorStop(0, `rgba(18, 22, 30, ${0.85 + 0.1 * awake})`);
  glass.addColorStop(1, 'rgba(6, 8, 12, 0.95)');
  ctx.fillStyle = glass;
  ctx.fillRect(screen.x, screen.y, screen.w, screen.h);

  // Пока морда не готова, экран «не поймал сигнал»: снег не даёт ему быть
  // пустым, а лицо потом проявляется из помех.
  const weakSignal = awake > 0.3 && !isFaceReady(frame.emotion) ? 0.5 : 0;
  drawStatic(frame, screen, Math.max(1 - awake, weakSignal));

  // Глифы перехода: круговая стрелка при пробуждении, значок питания при засыпании.
  const glyphAlpha = Math.sin(clamp01(progress) * Math.PI) * 0.95;
  if (glyphAlpha > 0.02) {
    if (phase === 'waking') drawBootGlyph(ctx, screen, glyphAlpha, time * 5.5);
    if (phase === 'sleeping') drawOffGlyph(ctx, screen, glyphAlpha);
  }

  // Морда проявляется на второй половине пробуждения и тает в начале засыпания.
  const faceAlpha = smoothstep(0.42, 0.92, awake);
  if (faceAlpha > 0.02) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(screen.x, screen.y, screen.w, screen.h);
    ctx.clip();
    drawFace(frame, screen, faceAlpha);
    ctx.restore();
  }

  // Смена морды: полсекунды помех поверх экрана. Рябь прячет и подгрузку
  // картинки, и сам скачок — как переключение канала.
  if (frame.glitch > 0.02) drawStatic(frame, screen, Math.min(1, frame.glitch * 1.15));

  // Внутренняя рамка экрана и корпус — две линии, как у настоящего кинескопа.
  ctx.strokeStyle = 'rgba(240, 246, 255, 0.2)';
  ctx.lineWidth = 1;
  ctx.strokeRect(screen.x + 0.5, screen.y + 0.5, screen.w - 1, screen.h - 1);

  ctx.strokeStyle = `rgba(245, 248, 255, ${0.5 + 0.2 * awake})`;
  ctx.lineWidth = Math.max(1, h * 0.018);
  ctx.shadowColor = 'rgba(190, 215, 255, 0.35)';
  ctx.shadowBlur = 8 + 10 * awake;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.shadowBlur = 0;

  // Мерцание развёртки поверх всего — экран «работает».
  if (awake > 0.3) {
    ctx.fillStyle = `rgba(0, 0, 0, ${0.05 + 0.03 * Math.sin(time * 7.3)})`;
    for (let ly = screen.y; ly < screen.y + screen.h; ly += 3) {
      ctx.fillRect(screen.x, ly, screen.w, 1);
    }
  }

  ctx.restore();
}
