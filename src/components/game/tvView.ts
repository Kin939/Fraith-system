import type { GameTvEmotion, GameTvPhase } from '../../lib/gameProtocol';
import { drawTvEyes } from './tvEyes';

/**
 * Отрисовка телевизора — первого существа под контролем мастера.
 *
 * Телевизор больше не носит «морду» из спрайтов: на стекле живут глаза,
 * нарисованные штрихами (`tvEyes.ts`). В центре — большой глаз, который меняет
 * форму вместе с эмоцией, вокруг него стая маленьких. Рта нет: телевизор не
 * говорит губами, он смотрит.
 *
 * Модуль не знает ни про карту, ни про камеру: ему отдают готовую экранную
 * рамку, фазу, «степень пробуждения» и точку ближайшего игрока.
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
  /** 0…1 — телевизор говорит: зрачок пульсирует. */
  speaking: number;
  /** Экранная точка ближайшего игрока: к ней ведут зрачки. */
  target: { x: number; y: number } | null;
  /**
   * Помехи после смены эмоции: 1 сразу после переключения и гаснет за полсекунды.
   * Пока рябь идёт, смена формы глаза не видна.
   */
  glitch: number;
  /** Секунды с начала — для шума, мерцания и «кипения» штрихов. */
  time: number;
}

type Screen = { x: number; y: number; w: number; h: number };

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Псевдошум без скачков: одинаковый кадр — одинаковое зерно. */
function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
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
    data[i + 2] = Math.min(255, l + ((rand() * 10) | 0));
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
  const { ctx, x, y, w, h, awake, time } = frame;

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

  // Пока телевизор спит — только помехи: никаких значков включения, никаких
  // глаз. Экран «не поймал сигнал», и это всё, что на нём видно.
  drawStatic(frame, screen, 1 - awake);

  // Глаза проявляются на второй половине пробуждения и тают в начале засыпания.
  const eyesAlpha = clamp01((awake - 0.35) / 0.65);
  if (eyesAlpha > 0.02) {
    drawTvEyes({
      ctx,
      screen,
      emotion: frame.emotion,
      alpha: eyesAlpha,
      time,
      target: frame.target,
      speaking: frame.speaking,
    });
  }

  // Смена эмоции: полсекунды помех поверх экрана — как переключение канала.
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
