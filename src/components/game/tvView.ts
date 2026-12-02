import type { GameTvEmotion, GameTvPhase } from '../../lib/gameProtocol';

/**
 * Отрисовка телевизора — первого существа под контролем мастера.
 *
 * Морды сделаны по паку спрайтов: овальные глаза без зрачков, простые рты,
 * семь настроений и «говорящий» вариант рта у каждого. Пиксельную основу
 * спрайтов перевели в гладкие пути — те же пропорции, но без ступенек:
 * чёрный корпус, белая гамма, ничего лишнего.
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

// ------------------------------------------------------------------ пути формы

function pathRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Радость: круглый верх, почти плоский низ — «купол». */
function pathArch(ctx: CanvasRenderingContext2D, cx: number, cy: number, w: number, h: number): void {
  const rx = w / 2;
  const ry = h / 2;
  ctx.beginPath();
  ctx.moveTo(cx - rx, cy + ry * 0.82);
  ctx.lineTo(cx - rx, cy - ry * 0.06);
  ctx.bezierCurveTo(cx - rx, cy - ry * 1.08, cx + rx, cy - ry * 1.08, cx + rx, cy - ry * 0.06);
  ctx.lineTo(cx + rx, cy + ry * 0.82);
  ctx.quadraticCurveTo(cx, cy + ry * 1.04, cx - rx, cy + ry * 0.82);
  ctx.closePath();
}

/** Скепсис: плоский верх, круглый низ — прикрытое веко. */
function pathLid(ctx: CanvasRenderingContext2D, cx: number, cy: number, w: number, h: number): void {
  const rx = w / 2;
  const ry = h / 2;
  ctx.beginPath();
  ctx.moveTo(cx - rx, cy - ry * 0.5);
  ctx.lineTo(cx + rx, cy - ry * 0.5);
  ctx.quadraticCurveTo(cx + rx * 0.92, cy + ry, cx, cy + ry);
  ctx.quadraticCurveTo(cx - rx * 0.92, cy + ry, cx - rx, cy - ry * 0.5);
  ctx.closePath();
}

/** Грусть и злость: капля, вытянутая вверх, с наклоном. */
function pathTeardrop(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  tilt: number
): void {
  const rx = w / 2;
  const ry = h / 2;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(tilt);
  ctx.beginPath();
  ctx.moveTo(0, -ry);
  ctx.bezierCurveTo(rx * 1.02, -ry * 0.42, rx * 0.98, ry * 0.58, 0, ry);
  ctx.bezierCurveTo(-rx * 0.98, ry * 0.58, -rx * 1.02, -ry * 0.42, 0, -ry);
  ctx.closePath();
  ctx.restore();
}

/**
 * Дуга-полумесяц между двумя квадратичными кривыми: улыбка (dir = 1) или
 * грусть (dir = −1). Толщина максимальна в середине и сходит на нет к концам.
 */
function pathArcBand(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  sag: number,
  thickness: number,
  dir: 1 | -1
): void {
  const half = w / 2;
  ctx.beginPath();
  ctx.moveTo(cx - half, cy);
  ctx.quadraticCurveTo(cx, cy + sag * dir, cx + half, cy);
  ctx.quadraticCurveTo(cx, cy + (sag - thickness) * dir, cx - half, cy);
  ctx.closePath();
}

// ------------------------------------------------------------------ морда

function drawEyes(frame: TvFrame, screen: Screen, alpha: number): void {
  const { ctx, emotion, blink, look } = frame;
  const eyeY = screen.y + screen.h * 0.4;
  const gap = screen.w * 0.175;
  // Никаких зрачков: смотрит сам глаз, и совсем немного — иначе взгляд дёргается.
  const dx = look.x * screen.w * 0.022;
  const dy = look.y * screen.h * 0.024;
  const cx = screen.x + screen.w / 2 + dx;
  const cy = eyeY + dy;

  const w = screen.w * 0.22;
  const h = screen.h * 0.46;
  const rx = w / 2;
  const ry = h / 2;

  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = `rgba(${WHITE}, 0.97)`;
  // Свечение минимальное: спрайты — это белые формы на чёрном, а не туман.
  ctx.shadowColor = `rgba(226, 240, 255, 0.3)`;
  ctx.shadowBlur = Math.max(2, screen.h * 0.05);

  const draw = (side: -1 | 1) => {
    ctx.save();
    ctx.translate(cx + side * gap, cy);
    // Моргание: глаз сплющивается в линию, а не исчезает.
    ctx.scale(1, 1 - clamp01(blink) * 0.92);

    switch (emotion) {
      case 'happy':
        pathArch(ctx, 0, 0, w, h);
        ctx.fill();
        break;
      case 'sad':
        pathTeardrop(ctx, 0, 0, w, h * 0.94, side * 0.1);
        ctx.fill();
        break;
      case 'angry':
        // Злые глаза скошены внутрь и вниз — так читается прищур.
        pathTeardrop(ctx, 0, 0, w * 0.84, h * 0.88, side * -0.7);
        ctx.fill();
        break;
      case 'sceptic':
        pathLid(ctx, 0, 0, w, h * 0.78);
        ctx.fill();
        break;
      case 'sus':
        // Подозрение смотрит одним глазом: второй прикрыт веком.
        if (side === 1) {
          pathLid(ctx, 0, 0, w, h * 0.74);
        } else {
          ctx.beginPath();
          ctx.ellipse(0, 0, rx * 0.9, ry * 0.92, 0, 0, Math.PI * 2);
        }
        ctx.fill();
        break;
      case 'maniac': {
        // Безумие: овал в кольце — двойной контур, как в спрайте.
        ctx.beginPath();
        ctx.ellipse(0, 0, rx * 0.58, ry * 0.72, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx * 0.95, ry * 0.98, 0, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${WHITE}, 0.94)`;
        ctx.lineWidth = Math.max(1, screen.h * 0.022);
        ctx.stroke();
        break;
      }
      default:
        ctx.beginPath();
        ctx.ellipse(0, 0, rx * 0.9, ry, 0, 0, Math.PI * 2);
        ctx.fill();
    }

    ctx.restore();
  };

  draw(-1);
  draw(1);
  ctx.restore();
}

function drawMouth(frame: TvFrame, screen: Screen, alpha: number): void {
  const { ctx, emotion, mouthOpen } = frame;
  const cx = screen.x + screen.w / 2;
  const cy = screen.y + screen.h * 0.76;
  const w = screen.w * 0.44;

  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.fillStyle = `rgba(${WHITE}, 0.95)`;
  ctx.strokeStyle = `rgba(${WHITE}, 0.95)`;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.shadowColor = `rgba(226, 240, 255, 0.28)`;
  ctx.shadowBlur = Math.max(2, screen.h * 0.045);

  /**
   * Дуга-полумесяц: закрытый рот — залитая, открытый — её же контур (так
   * «говорящие» спрайты отличаются от обычных).
   */
  const band = (width: number, sag: number, thickness: number, dir: 1 | -1) => {
    pathArcBand(ctx, cx, cy, width, sag, thickness, dir);
    if (mouthOpen) {
      ctx.lineWidth = Math.max(1.2, thickness * 0.34);
      ctx.stroke();
    } else {
      ctx.fill();
    }
  };

  const line = (width: number) => {
    if (mouthOpen) {
      ctx.lineWidth = Math.max(1, screen.h * 0.028);
      ctx.beginPath();
      ctx.ellipse(cx, cy, width / 2, screen.h * 0.05, 0, 0, Math.PI * 2);
      ctx.stroke();
      return;
    }
    ctx.lineWidth = Math.max(1.5, screen.h * 0.036);
    ctx.beginPath();
    ctx.moveTo(cx - width / 2, cy);
    ctx.lineTo(cx + width / 2, cy);
    ctx.stroke();
  };

  switch (emotion) {
    case 'happy':
      band(w * 0.9, screen.h * 0.28, screen.h * 0.3, 1);
      break;
    case 'sad':
      band(w * 0.66, screen.h * 0.24, screen.h * 0.26, -1);
      break;
    case 'angry':
      band(w * 0.8, screen.h * 0.18, screen.h * 0.22, -1);
      break;
    case 'sceptic':
      line(w * 0.62);
      break;
    case 'sus':
      line(w * 0.5);
      break;
    case 'maniac':
      band(w * 1.5, screen.h * 0.3, screen.h * 0.26, 1);
      break;
    default: {
      // Спокойный: ровная плашка, когда молчит, и кольцо, когда говорит.
      if (mouthOpen) {
        ctx.lineWidth = Math.max(1.5, screen.h * 0.06);
        ctx.beginPath();
        ctx.ellipse(cx, cy, w * 0.24, screen.h * 0.1, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        const barH = screen.h * 0.075;
        pathRoundRect(ctx, cx - w * 0.42, cy - barH / 2, w * 0.84, barH, barH / 2);
        ctx.fill();
      }
    }
  }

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

/** Белый шум на экране: зерно, строки развёртки и срыв канала. */
function drawStatic(frame: TvFrame, screen: Screen, amount: number): void {
  const { ctx } = frame;
  const strength = clamp01(amount);
  if (strength <= 0.01) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(screen.x, screen.y, screen.w, screen.h);
  ctx.clip();

  ctx.fillStyle = `rgba(26, 30, 38, ${0.55 * strength})`;
  ctx.fillRect(screen.x, screen.y, screen.w, screen.h);

  const tick = Math.floor(frame.time * 40);
  const grains = Math.max(140, Math.round((screen.w * screen.h) / 70));
  for (let i = 0; i < grains; i += 1) {
    const seed = i * 1.37 + tick * 0.719;
    const gx = screen.x + hash01(seed) * screen.w;
    const gy = screen.y + hash01(seed + 3.3) * screen.h;
    const size = 1 + hash01(seed + 7.1) * 2.4;
    const alpha = (0.06 + hash01(seed + 11.7) * 0.46) * strength;
    ctx.fillStyle = `rgba(255, 255, 255, ${alpha})`;
    ctx.fillRect(gx, gy, size, size);
  }

  const bandY = screen.y + ((frame.time * 0.36) % 1) * screen.h;
  const band = ctx.createLinearGradient(0, bandY - screen.h * 0.16, 0, bandY + screen.h * 0.16);
  band.addColorStop(0, 'rgba(255, 255, 255, 0)');
  band.addColorStop(0.5, `rgba(255, 255, 255, ${0.09 * strength})`);
  band.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = band;
  ctx.fillRect(screen.x, bandY - screen.h * 0.16, screen.w, screen.h * 0.32);

  for (let i = 0; i < 4; i += 1) {
    const seed = i + tick * 0.213;
    if (hash01(seed + 4.4) < 0.55) continue;
    const y = screen.y + hash01(seed + 1.9) * screen.h;
    const h = 1 + hash01(seed + 8.2) * 2;
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.05 + hash01(seed + 5.5) * 0.12) * strength})`;
    ctx.fillRect(screen.x, y, screen.w, h);
  }

  ctx.fillStyle = `rgba(0, 0, 0, ${0.2 * strength})`;
  for (let y = screen.y; y < screen.y + screen.h; y += 3) {
    ctx.fillRect(screen.x, y, screen.w, 1);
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

  drawStatic(frame, screen, 1 - awake);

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
    drawEyes(frame, screen, faceAlpha);
    drawMouth(frame, screen, faceAlpha);
    ctx.restore();
  }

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
