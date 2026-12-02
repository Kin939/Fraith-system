import type { GameTvEmotion } from '../../lib/gameProtocol';

/**
 * Отрисовка телевизора — первого существа под контролем мастера.
 *
 * Стиль намеренно тот же, что у всей комнаты: чёрный корпус, тонкая белая
 * рамка, никаких скруглений. Всё «живое» живёт на экране: овальные вертикальные
 * глаза, следящие за курсором мастера, простой рот и белый шум, пока телевизор
 * выключен.
 *
 * Модуль ничего не знает про карту и камеру: ему отдают уже посчитанную
 * экранную рамку корпуса и «степень пробуждения».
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
  /** 0..1 открытость рта: ведётся печатью сообщения. */
  mouth: number;
  /** 0..1 прикрытые глаза (моргание). */
  blink: number;
  emotion: GameTvEmotion;
  /** Куда смотрят зрачки: −1…1. */
  look: { x: number; y: number };
  /** Секунды с начала — для шума, мерцания и дыхания. */
  time: number;
  /** 0..1 «злость»: мелкая дрожь корпуса и красноватый ободок. */
  fury: number;
}

const EMOTION_TILT: Record<GameTvEmotion, number> = {
  neutral: 0,
  // Печаль — внешние уголки вниз, глаза чуть врозь.
  sad: -0.16,
  // Радость — наоборот, взгляд вверх и чуть внутрь.
  happy: 0.2,
  // Злость — внутренние уголки вниз, глаза «сходятся».
  angry: -0.34,
};

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Псевдошум без скачков: одинаковый кадр — одинаковое зерно. */
function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Белый шум на экране: зерно, строки развёртки и срыв канала. */
function drawStatic(frame: TvFrame, screen: { x: number; y: number; w: number; h: number }, amount: number) {
  const { ctx } = frame;
  const strength = clamp01(amount);
  if (strength <= 0.01) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(screen.x, screen.y, screen.w, screen.h);
  ctx.clip();

  // Тёмная подложка: выключенный экран не чёрный, а мутно-серый.
  ctx.fillStyle = `rgba(26, 30, 38, ${0.55 * strength})`;
  ctx.fillRect(screen.x, screen.y, screen.w, screen.h);

  // Зерно: мелкие точки, которые каждый кадр стоят на новых местах.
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

  // Медленно ползущая яркая полоса — «настройка канала».
  const bandY = screen.y + ((frame.time * 0.36) % 1) * screen.h;
  const band = ctx.createLinearGradient(0, bandY - screen.h * 0.16, 0, bandY + screen.h * 0.16);
  band.addColorStop(0, 'rgba(255, 255, 255, 0)');
  band.addColorStop(0.5, `rgba(255, 255, 255, ${0.09 * strength})`);
  band.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = band;
  ctx.fillRect(screen.x, bandY - screen.h * 0.16, screen.w, screen.h * 0.32);

  // Срывы строки: редкие горизонтальные «полосы помех».
  for (let i = 0; i < 4; i += 1) {
    const seed = i + tick * 0.213;
    if (hash01(seed + 4.4) < 0.55) continue;
    const y = screen.y + hash01(seed + 1.9) * screen.h;
    const h = 1 + hash01(seed + 8.2) * 2;
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.05 + hash01(seed + 5.5) * 0.12) * strength})`;
    ctx.fillRect(screen.x, y, screen.w, h);
  }

  // Телевизионные линии развёртки.
  ctx.fillStyle = `rgba(0, 0, 0, ${0.2 * strength})`;
  for (let y = screen.y; y < screen.y + screen.h; y += 3) {
    ctx.fillRect(screen.x, y, screen.w, 1);
  }

  ctx.restore();
}

/** Один глаз: вертикальный овал с зрачком. */
function drawEye(
  frame: TvFrame,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  tilt: number,
  lookX: number,
  lookY: number
) {
  const { ctx, blink } = frame;
  const open = 1 - clamp01(blink);
  if (open <= 0.02) {
    // Глаз закрыт — тонкая линия века.
    ctx.beginPath();
    ctx.moveTo(cx - rx, cy);
    ctx.lineTo(cx + rx, cy);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
    ctx.lineWidth = Math.max(1, rx * 0.14);
    ctx.stroke();
    return;
  }

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(tilt);
  ctx.scale(1, open);

  // Белок: светящийся овал, почти белый.
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(246, 250, 255, 0.94)';
  ctx.shadowColor = 'rgba(214, 236, 255, 0.75)';
  ctx.shadowBlur = rx * 1.6;
  ctx.fill();
  ctx.shadowBlur = 0;

  // Зрачок: тёмный, ездит за курсором мастера.
  const px = lookX * rx * 0.42;
  const py = lookY * ry * 0.38;
  ctx.beginPath();
  ctx.ellipse(px, py, rx * 0.46, ry * 0.42, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#05070c';
  ctx.fill();

  // Блик — глаз становится стеклянным, а не плоским пятном.
  ctx.beginPath();
  ctx.ellipse(px - rx * 0.16, py - ry * 0.2, rx * 0.14, ry * 0.13, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.7)';
  ctx.fill();

  ctx.restore();
}

/** Рот: одна и та же анимация для всех эмоций, разная только базовая форма. */
function drawMouth(frame: TvFrame, cx: number, cy: number, w: number, h: number) {
  const { ctx, emotion, mouth, time } = frame;
  // Пока телевизор молчит — рот «дышит» еле заметно, чтобы морда была живой.
  const idle = 0.12 + 0.06 * Math.sin(time * 1.6);
  const open = clamp01(mouth <= 0.001 ? idle : Math.max(mouth, idle));
  const mouthW = w * (0.34 + 0.1 * open);
  const mouthH = h * (0.045 + 0.5 * open);

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  if (emotion === 'sad' || emotion === 'happy') {
    // Дуга рта: у печали уголки вниз (∩), у радости вверх (∪). Ось Y на
    // канвасе смотрит вниз, поэтому контроль выше — это отрицательное значение.
    const curve = (emotion === 'sad' ? -1 : 1) * mouthH * 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - mouthW / 2, cy);
    ctx.quadraticCurveTo(cx, cy + curve, cx + mouthW / 2, cy);
    ctx.strokeStyle = 'rgba(240, 246, 255, 0.9)';
    ctx.lineWidth = Math.max(1.2, h * 0.022);
    ctx.stroke();

    if (open > 0.2) {
      ctx.beginPath();
      ctx.moveTo(cx - mouthW / 2, cy);
      ctx.quadraticCurveTo(cx, cy + curve, cx + mouthW / 2, cy);
      ctx.quadraticCurveTo(cx, cy + curve * 0.35, cx - mouthW / 2, cy);
      ctx.fillStyle = 'rgba(6, 8, 12, 0.9)';
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  if (emotion === 'angry') {
    // Стиснутые зубы: зигзаг, который разжимается, когда телевизор говорит.
    ctx.beginPath();
    const teeth = 7;
    for (let i = 0; i <= teeth; i += 1) {
      const t = i / teeth;
      const x = cx - mouthW / 2 + mouthW * t;
      const y = cy + (i % 2 === 0 ? -1 : 1) * mouthH * 0.32;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = 'rgba(255, 232, 232, 0.92)';
    ctx.lineWidth = Math.max(1.2, h * 0.024);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Нейтральный: короткая линия, которая открывается в овал на слогах.
  if (open <= 0.16) {
    ctx.beginPath();
    ctx.moveTo(cx - mouthW / 2, cy);
    ctx.lineTo(cx + mouthW / 2, cy);
    ctx.strokeStyle = 'rgba(240, 246, 255, 0.9)';
    ctx.lineWidth = Math.max(1.2, h * 0.022);
    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.beginPath();
  ctx.ellipse(cx, cy, mouthW / 2, mouthH * 0.5, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(8, 10, 14, 0.92)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(240, 246, 255, 0.9)';
  ctx.lineWidth = Math.max(1.2, h * 0.02);
  ctx.stroke();
  ctx.restore();
}

/** Корпус и экран целиком. */
export function drawTelevision(frame: TvFrame): void {
  const { ctx, x, y, w, h, awake, fury, time } = frame;

  ctx.save();

  // Дрожь злости: корпус мелко трясётся, как от сдерживаемой ярости.
  const shake = fury * (h * 0.012);
  const shakeX = Math.sin(time * 41) * shake;
  const shakeY = Math.cos(time * 37) * shake * 0.6;
  ctx.translate(shakeX, shakeY);

  // Ореол: выключенный телевизор почти не светит, живой — дышит.
  const breathe = 0.5 + 0.5 * Math.sin(time * 1.15);
  const halo = ctx.createRadialGradient(
    x + w / 2,
    y + h / 2,
    w * 0.15,
    x + w / 2,
    y + h / 2,
    w * 0.78
  );
  halo.addColorStop(0, `rgba(214, 236, 255, ${0.05 + 0.1 * awake * (0.6 + 0.4 * breathe) + 0.05 * fury})`);
  halo.addColorStop(1, 'rgba(180, 205, 255, 0)');
  ctx.fillStyle = halo;
  ctx.fillRect(x - w * 0.5, y - h * 0.7, w * 2, h * 2.4);

  // Корпус: строгий прямоугольник, без скруглений.
  ctx.fillStyle = '#05060a';
  ctx.fillRect(x, y, w, h);

  const bezel = Math.max(2, h * 0.07);
  const screen = { x: x + bezel, y: y + bezel, w: w - bezel * 2, h: h - bezel * 2 };

  // Тёмное стекло экрана с еле заметной глубиной.
  const glass = ctx.createLinearGradient(screen.x, screen.y, screen.x, screen.y + screen.h);
  glass.addColorStop(0, `rgba(18, 22, 30, ${0.85 + 0.1 * awake})`);
  glass.addColorStop(1, `rgba(6, 8, 12, 0.95)`);
  ctx.fillStyle = glass;
  ctx.fillRect(screen.x, screen.y, screen.w, screen.h);

  // Белый шум — пока телевизор не проснулся окончательно.
  drawStatic(frame, screen, 1 - awake);

  // Содержимое живого экрана: глаза и рот проявляются вместе с пробуждением.
  const alive = clamp01(awake);
  if (alive > 0.02) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(screen.x, screen.y, screen.w, screen.h);
    ctx.clip();
    ctx.globalAlpha = alive;

    const eyeRx = screen.w * 0.085;
    const eyeRy = screen.h * 0.26;
    const eyeY = screen.y + screen.h * 0.44;
    const gap = screen.w * 0.2;
    const tilt = EMOTION_TILT[frame.emotion] + 0.02 * Math.sin(time * 0.9);
    const lookX = frame.look.x;
    const lookY = frame.look.y;

    drawEye(frame, screen.x + screen.w / 2 - gap, eyeY, eyeRx, eyeRy, -tilt, lookX, lookY);
    drawEye(frame, screen.x + screen.w / 2 + gap, eyeY, eyeRx, eyeRy, tilt, lookX, lookY);

    drawMouth(frame, screen.x + screen.w / 2, screen.y + screen.h * 0.79, screen.w, screen.h);

    ctx.restore();
    ctx.globalAlpha = 1;
  }

  // Внутренняя рамка экрана и корпус: две линии, как у настоящего кинескопа.
  ctx.strokeStyle = 'rgba(240, 246, 255, 0.22)';
  ctx.lineWidth = 1;
  ctx.strokeRect(screen.x + 0.5, screen.y + 0.5, screen.w - 1, screen.h - 1);

  ctx.strokeStyle = fury > 0.05 ? `rgba(255, ${Math.round(120 - 60 * fury)}, ${Math.round(120 - 60 * fury)}, ${0.55 + 0.3 * fury})` : 'rgba(245, 248, 255, 0.62)';
  ctx.lineWidth = Math.max(1, h * 0.018);
  ctx.shadowColor = fury > 0.05 ? 'rgba(255, 90, 90, 0.5)' : 'rgba(190, 215, 255, 0.35)';
  ctx.shadowBlur = 8 + 10 * awake;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.shadowBlur = 0;

  // Мерцание развёртки поверх всего — экран «работает».
  if (alive > 0.3) {
    ctx.fillStyle = `rgba(0, 0, 0, ${0.05 + 0.03 * Math.sin(time * 7.3)})`;
    for (let ly = screen.y; ly < screen.y + screen.h; ly += 3) {
      ctx.fillRect(screen.x, ly, screen.w, 1);
    }
  }

  ctx.restore();
}
