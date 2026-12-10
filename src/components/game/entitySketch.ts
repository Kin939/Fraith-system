/**
 * Сущность над мостом: штриховой рисунок, как у глаз телевизора.
 *
 * Раньше это был «красный сгусток»: круг с градиентом и пятнадцать ровных
 * треугольников. Теперь тело — нарисованный от руки кокон из шипов и царапин,
 * а внутри горит глаз, нарисованный теми же штрихами, что и глаза на стекле
 * телевизора: миндалина века, тёмная радужка и яркая щель зрачка.
 *
 * Почему рисунок пекётся: штрихов здесь около двухсот, и делать их в каждом
 * кадре игры незачем. Контур тела вместе с веком печётся в офскрин-канвасы
 * (три кадра дрожи, как у телевизора), а живым остаётся только то, что должно
 * двигаться: зрачок ведут к цели, он пульсирует на речи и гаснет на моргании.
 * Размер рисунка зависит от зума, поэтому сцены кэшируются по нему.
 */

export interface EntitySketchFrame {
  ctx: CanvasRenderingContext2D;
  /** Центр сущности в экранных пикселях (CSS, без DPR). */
  cx: number;
  cy: number;
  /** Пикселей в клетке мира: от этого зависит весь рисунок. */
  cell: number;
  /** Плотность пикселей полотна: печём сразу под неё, иначе штрихи мылятся. */
  dpr: number;
  /** Секунды: от них идёт «кипение» штрихов и пульс. */
  time: number;
  /** 0…1 — сущность говорит: зрачок пульсирует заметнее. */
  speaking: number;
  /** 1 — глаз в этот момент стреляет: зрачок раскрывается, радужка горит. */
  charge?: number;
  /** Нормированное направление на цель (`null` — смотрит прямо). */
  look: { x: number; y: number } | null;
  /** 1 — глаз открыт, 0 — закрыт: моргание. */
  blink: number;
}

/** Куда пришёлся глаз: из него уходит луч. */
export interface EntitySketchEye {
  x: number;
  y: number;
  rx: number;
  ry: number;
}

/** Сколько раз в секунду меняется кадр дрожи: «кипящая линия». */
const BOIL_HZ = 8;
/** Кадров дрожи у рисунка. */
const BOIL_FRAMES = 3;
/**
 * Больше сцен не держим: размер меняется только при зуме. Три сцены — это
 * около двадцати мегабайт видеопамяти на телефоне, а не сотни.
 */
const CACHE_LIMIT = 3;

const CRIMSON = '255, 72, 66';
const EMBER = '255, 152, 112';
const BONE = '255, 226, 214';
const SHADOW = '10, 0, 3';

/** Половина ширины рисунка в долях клетки: шипы выходят за тело. */
const BOX_HALF = 1.7;
/**
 * Потолок разрешения запечённой сцены (пикселей на клетку). Дальше рисунок
 * растягивается: штриховая графика это терпит, а видеопамять — нет.
 */
const MAX_BAKE_SCALE = 288;

/** Глаз: половина ширины и высоты века в долях клетки. */
const EYE_RX = 0.56;
const EYE_RY = 0.36;
const EYE_TILT = -0.1;

interface EntityScene {
  frames: HTMLCanvasElement[];
  /** Пикселей в клетке внутри сцены. */
  scale: number;
  /** Сторона запечённого полотна в пикселях. */
  box: number;
}

/** Псевдослучайные числа без Math.random: кадр дрожи должен быть повторяемым. */
function rngFor(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

function makeCanvas(w: number, h: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(2, Math.round(w));
  canvas.height = Math.max(2, Math.round(h));
  return canvas;
}

/**
 * Штрих «от руки»: квадратичная кривая, которая каждый проход дрожит целиком —
 * чуть другая, чем соседняя, с перехлёстом за концы.
 */
function sketchCurve(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  from: [number, number],
  control: [number, number],
  to: [number, number],
  color: string,
  width: number,
  passes: number,
  alpha = 0.9
): void {
  for (let pass = 0; pass < passes; pass += 1) {
    const jx = (rng() - 0.5) * width * 2.6;
    const jy = (rng() - 0.5) * width * 2.6;
    const over = 0.02 + rng() * 0.05;
    ctx.strokeStyle = `rgba(${color}, ${alpha})`;
    ctx.globalAlpha = 0.4 + rng() * 0.55;
    ctx.lineWidth = width * (0.7 + rng() * 0.7);
    ctx.beginPath();
    ctx.moveTo(from[0] + jx + (from[0] - to[0]) * over, from[1] + jy + (from[1] - to[1]) * over);
    ctx.quadraticCurveTo(
      control[0] + (rng() - 0.5) * width * 3.4,
      control[1] + (rng() - 0.5) * width * 3.4,
      to[0] + jx + (to[0] - from[0]) * over * 0.6,
      to[1] + jy + (to[1] - from[1]) * over * 0.6
    );
    ctx.stroke();
  }
}

/** Ломаная линия с дрожью — для царапин внутри кокона. */
function scratch(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  points: Array<[number, number]>,
  color: string,
  width: number,
  alpha: number
): void {
  ctx.strokeStyle = `rgba(${color}, ${alpha})`;
  ctx.globalAlpha = 0.4 + rng() * 0.5;
  ctx.lineWidth = width * (0.7 + rng() * 0.6);
  ctx.beginPath();
  points.forEach(([x, y], index) => {
    const jx = (rng() - 0.5) * width * 2;
    const jy = (rng() - 0.5) * width * 2;
    if (index === 0) ctx.moveTo(x + jx, y + jy);
    else ctx.lineTo(x + jx, y + jy);
  });
  ctx.stroke();
}

/** Кусок кольца с разрывом и дрожью: тело собрано из таких обрывков. */
function arcShard(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  cx: number,
  cy: number,
  radius: number,
  color: string,
  width: number,
  passes: number,
  alpha = 0.85
): void {
  for (let pass = 0; pass < passes; pass += 1) {
    const start = rng() * Math.PI * 2;
    const sweep = Math.PI * (0.5 + rng() * 1.1);
    ctx.strokeStyle = `rgba(${color}, ${alpha})`;
    ctx.globalAlpha = 0.35 + rng() * 0.5;
    ctx.lineWidth = width * (0.65 + rng() * 0.7);
    ctx.beginPath();
    ctx.arc(cx, cy, radius * (0.94 + rng() * 0.12), start, start + sweep);
    ctx.stroke();
  }
}

/**
 * Шип: клин от тела наружу. У основания толще, к острию сходит на нет, а
 * ось гнётся — длинный шип загибается крючком, как коготь, а не торчит
 * прямой иглой.
 */
function thorn(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  cx: number,
  cy: number,
  angle: number,
  from: number,
  length: number,
  width: number,
  color: string,
  curve = 0.5
): void {
  const lean = (rng() - 0.5) * curve;
  const polar = (a: number, r: number): [number, number] => [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  const root = polar(angle, from);
  const tip = polar(angle + lean, length);
  // Основание шипа — не точка: два «плеча» по обе стороны от оси.
  const half = width * (1.5 + rng() * 1.1);
  const shoulderA = polar(angle + 0.5, from - half);
  const shoulderB = polar(angle - 0.5, from - half);
  const control = polar(angle + lean * 0.4, from + (length - from) * 0.45);

  ctx.fillStyle = `rgba(${color}, ${0.24 + rng() * 0.22})`;
  ctx.beginPath();
  ctx.moveTo(shoulderA[0], shoulderA[1]);
  ctx.quadraticCurveTo(control[0], control[1], tip[0], tip[1]);
  ctx.quadraticCurveTo(control[0], control[1], shoulderB[0], shoulderB[1]);
  ctx.closePath();
  ctx.fill();

  // Осевая жила: шип остаётся штриховым, а не силуэтом.
  ctx.strokeStyle = `rgba(${color}, 0.95)`;
  ctx.globalAlpha = 0.6 + rng() * 0.35;
  ctx.lineWidth = width * (0.4 + rng() * 0.3);
  ctx.beginPath();
  ctx.moveTo(root[0], root[1]);
  ctx.quadraticCurveTo(control[0], control[1], tip[0], tip[1]);
  ctx.stroke();

  // Второй, короткий проход по основанию: линия у тела не бывает одиночной.
  ctx.globalAlpha = 0.35 + rng() * 0.3;
  ctx.lineWidth = width * 0.4;
  ctx.beginPath();
  ctx.moveTo(shoulderA[0], shoulderA[1]);
  ctx.quadraticCurveTo((shoulderA[0] + root[0]) / 2, (shoulderA[1] + root[1]) / 2, root[0], root[1]);
  ctx.stroke();
}

/**
 * Тело сущности в одном кадре дрожи: тёмное пятно, шипы, обрывки колец,
 * царапины и веко глаза. Координаты — от центра полотна.
 */
function paintBody(ctx: CanvasRenderingContext2D, S: number, seed: number): void {
  const rng = rngFor(seed);
  const line = Math.max(1, S * 0.016);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // 1. Тёмное пятно тела: неровный многоугольник, чтобы внутри было что
  //    закрасить, а не пустота.
  ctx.fillStyle = `rgba(${SHADOW}, 0.72)`;
  ctx.beginPath();
  const blobPoints = 26;
  for (let index = 0; index < blobPoints; index += 1) {
    const angle = (index / blobPoints) * Math.PI * 2;
    const radius = S * (0.72 + rng() * 0.3);
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();

  // 2. Царапины внутри: короткие и рваные, будто кокон выскоблен изнутри.
  //    Глаз они не перечёркивают — веку нужна чистая бумага.
  for (let index = 0; index < 16; index += 1) {
    const angle = rng() * Math.PI * 2;
    const radius = S * (0.2 + rng() * 0.4);
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (Math.abs(x) < S * EYE_RX * 1.1 && Math.abs(y) < S * EYE_RY * 1.5) continue;
    const length = S * (0.16 + rng() * 0.24);
    const tilt = angle + 1.2 + (rng() - 0.5) * 1.5;
    scratch(
      ctx,
      rng,
      [
        [x, y],
        [x + Math.cos(tilt) * length * 0.6 + (rng() - 0.5) * S * 0.08, y + Math.sin(tilt) * length * 0.6],
        [x + Math.cos(tilt) * length, y + Math.sin(tilt) * length],
      ],
      index % 3 === 0 ? EMBER : CRIMSON,
      line * 0.8,
      0.45 + rng() * 0.35
    );
  }

  // 3. Рваные кольца: тело свито из обрывков, а не из одного контура.
  arcShard(ctx, rng, 0, 0, S * 0.52, CRIMSON, line, 3, 0.7);
  arcShard(ctx, rng, 0, 0, S * 0.66, CRIMSON, line * 0.9, 3, 0.6);
  arcShard(ctx, rng, 0, 0, S * 0.82, EMBER, line * 0.8, 2, 0.45);

  // 4. Шипы: венец вокруг тела. Длина гуляет сильно — короткие зубцы вперемешку
  //    с тремя длинными клыками, поэтому кокон не читается ровным солнцем.
  const thorns = 18;
  for (let index = 0; index < thorns; index += 1) {
    const angle = (index / thorns) * Math.PI * 2 + (rng() - 0.5) * 0.34;
    const length = S * (0.92 + rng() * 0.4);
    const width = line * (0.9 + rng() * 0.8);
    thorn(ctx, rng, 0, 0, angle, S * (0.64 + rng() * 0.16), length, width, index % 4 === 0 ? EMBER : CRIMSON, 0.55);
  }
  // Три клыка уходят дальше прочих и загибаются крючком. Начинаются они за
  // веком и почти не виляют: длинный шип с сильным изгибом читается волосом.
  for (let index = 0; index < 3; index += 1) {
    const angle = (index / 3) * Math.PI * 2 + 0.9 + (rng() - 0.5) * 0.8;
    thorn(ctx, rng, 0, 0, angle, S * 0.86, S * (1.3 + rng() * 0.3), line * 1.9, CRIMSON, 0.3);
  }

  // 4b. Рваные лоскуты по краю тела: короткие крючки, будто кокон прорван.
  for (let index = 0; index < 7; index += 1) {
    const angle = rng() * Math.PI * 2;
    const radius = S * (0.72 + rng() * 0.3);
    const from: [number, number] = [Math.cos(angle) * radius, Math.sin(angle) * radius];
    // Над веком и под ним лоскуты не нужны: они превращают глаз в кашу.
    if (Math.abs(from[0]) < S * EYE_RX * 0.9 && Math.abs(from[1]) < S * EYE_RY * 1.3) continue;
    const to: [number, number] = [
      Math.cos(angle + 0.5 + rng() * 0.5) * radius * (1.1 + rng() * 0.25),
      Math.sin(angle + 0.5 + rng() * 0.5) * radius * (1.1 + rng() * 0.25),
    ];
    sketchCurve(
      ctx,
      rng,
      from,
      [(from[0] + to[0]) / 2 + Math.cos(angle + 1.4) * S * 0.1, (from[1] + to[1]) / 2 + Math.sin(angle + 1.4) * S * 0.1],
      to,
      index % 2 === 0 ? EMBER : CRIMSON,
      line * 0.8,
      2,
      0.55
    );
  }

  // 5. Длинные усики: два-три шипа уходят далеко и загибаются крючком.
  for (let index = 0; index < 3; index += 1) {
    const angle = (index / 3) * Math.PI * 2 + 0.7 + (rng() - 0.5) * 0.5;
    const start: [number, number] = [Math.cos(angle) * S * 0.7, Math.sin(angle) * S * 0.7];
    const end: [number, number] = [
      Math.cos(angle + 0.3) * S * (1.25 + rng() * 0.25),
      Math.sin(angle + 0.3) * S * (1.25 + rng() * 0.25),
    ];
    sketchCurve(
      ctx,
      rng,
      start,
      [Math.cos(angle - 0.3) * S * 1.1, Math.sin(angle - 0.3) * S * 1.1],
      end,
      CRIMSON,
      line * 0.85,
      2,
      0.6
    );
  }

  // 6. Глаз: тёмная глазница, веко и насечки над ним.
  const eyeRx = S * EYE_RX;
  const eyeRy = S * EYE_RY;
  const cos = Math.cos(EYE_TILT);
  const sin = Math.sin(EYE_TILT);
  const point = (x: number, y: number): [number, number] => [x * cos - y * sin, x * sin + y * cos];

  // Глазница: залитая темнота, чтобы веко читалось на теле.
  ctx.fillStyle = `rgba(${SHADOW}, 0.92)`;
  ctx.beginPath();
  ctx.ellipse(0, 0, eyeRx * 0.96, eyeRy * 1.02, EYE_TILT, 0, Math.PI * 2);
  ctx.fill();

  const left = point(-eyeRx, eyeRy * 0.08);
  const right = point(eyeRx, -eyeRy * 0.05);
  // Верхнее веко тяжелее нижнего: у существа взгляд исподлобья.
  sketchCurve(ctx, rng, left, point(0, -eyeRy * 2.05), right, BONE, line * 1.25, 4, 0.95);
  sketchCurve(ctx, rng, right, point(0, eyeRy * 1.7), left, BONE, line * 1.05, 3, 0.9);
  // Вторая, чуть смещённая линия века — двойной штрих, как у рисунка тушью.
  sketchCurve(
    ctx,
    rng,
    point(-eyeRx * 0.86, eyeRy * 0.24),
    point(0, -eyeRy * 1.6),
    point(eyeRx * 0.84, eyeRy * 0.12),
    BONE,
    line * 0.7,
    2,
    0.55
  );

  // Насечки над глазом: короткие косые штрихи, будто брови.
  for (let index = 0; index < 4; index += 1) {
    const t = -0.6 + index * 0.4;
    const base = point(eyeRx * t, -eyeRy * 1.12);
    const tip = point(eyeRx * (t + 0.1), -eyeRy * (1.55 + rng() * 0.2));
    scratch(ctx, rng, [base, tip], BONE, line * 0.7, 0.4 + rng() * 0.25);
  }

  // Злоба: две косые штриховки в уголках века, красным.
  for (const dir of [-1, 1]) {
    const from = point(dir * eyeRx * 0.9, eyeRy * 0.9);
    const to = point(dir * eyeRx * 1.34, eyeRy * 0.28);
    scratch(ctx, rng, [from, to], CRIMSON, line * 0.8, 0.55);
  }
}

const sceneCache = new Map<number, EntityScene>();

/** Сцена рисунка под текущий размер: печётся один раз на зум. */
function sceneFor(cell: number, dpr: number): EntityScene | null {
  // Размер округляем до шестнадцати пикселей: при зуме он ползёт мелкими
  // шагами, и без округления каждая ступень колеса пекла бы новую сцену.
  const raw = Math.min(MAX_BAKE_SCALE, Math.max(12, cell * dpr));
  const scale = Math.max(16, Math.round(raw / 16) * 16);
  const cached = sceneCache.get(scale);
  if (cached) return cached;

  const box = Math.ceil((scale * BOX_HALF * 2) / 8) * 8;
  const frames: HTMLCanvasElement[] = [];
  for (let frame = 0; frame < BOIL_FRAMES; frame += 1) {
    const canvas = makeCanvas(box, box);
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return null;
    ctx.clearRect(0, 0, box, box);
    ctx.save();
    ctx.translate(box / 2, box / 2);
    paintBody(ctx, scale, 4099 + frame * 7919 + scale * 7);
    ctx.restore();
    frames.push(canvas);
  }

  const scene: EntityScene = { frames, scale, box };
  sceneCache.set(scale, scene);
  if (sceneCache.size > CACHE_LIMIT) {
    const oldest = sceneCache.keys().next().value;
    if (oldest !== undefined) sceneCache.delete(oldest);
  }
  return scene;
}

/**
 * Один кадр сущности. Возвращает точку глаза в экранных координатах: из неё
 * бьёт луч, и по ней же ведётся зрачок.
 */
export function drawEntitySketch(frame: EntitySketchFrame): EntitySketchEye {
  const { ctx, cx, cy, cell, dpr, time, speaking, look, blink } = frame;
  const charge = Math.max(0, Math.min(1, frame.charge ?? 0));
  const scene = sceneFor(Math.max(8, cell), Math.max(1, dpr));
  const eyeRx = cell * EYE_RX;
  const eyeRy = cell * EYE_RY;
  const cosTilt = Math.cos(EYE_TILT);
  const sinTilt = Math.sin(EYE_TILT);

  // Направление взгляда в координатах глаза (веко повёрнуто на EYE_TILT).
  const lookX = look?.x ?? 0;
  const lookY = look?.y ?? 0;
  const gazeX = lookX * cosTilt + lookY * sinTilt;
  const gazeY = -lookX * sinTilt + lookY * cosTilt;
  // Пульс: на речи зрачок дышит, в покое чуть теплится.
  const pulse = 1 + 0.22 * speaking * Math.sin(time * 9) + 0.1 * Math.sin(time * 1.7) + 0.18 * charge;
  const open = Math.max(0, Math.min(1, blink));

  // Глаз смещён внутри века к цели: он смотрит туда, куда бьёт.
  const eyeLocalX = gazeX * eyeRx * 0.3;
  const eyeLocalY = gazeY * eyeRy * 0.26;
  const eyeX = cx + eyeLocalX * cosTilt - eyeLocalY * sinTilt;
  const eyeY = cy + eyeLocalX * sinTilt + eyeLocalY * cosTilt;

  if (scene) {
    // Размер на экране считается от клетки, а не от полотна: сцена могла быть
    // запечена под округлённый (или упёршийся в потолок) размер.
    const size = (scene.box * cell) / scene.scale;
    ctx.drawImage(scene.frames[Math.floor(time * BOIL_HZ) % scene.frames.length], cx - size / 2, cy - size / 2, size, size);
  }

  // Радужка и щель: живые, поэтому рисуются каждый кадр. На моргании радужка
  // не сжимается в красную полоску, а гаснет вместе с глазом.
  if (open > 0.12) {
    const irisR = Math.min(eyeRx, eyeRy) * 0.92;
    const iris = ctx.createRadialGradient(eyeX, eyeY, irisR * 0.2, eyeX, eyeY, irisR);
    iris.addColorStop(0, `rgba(255, ${96 + Math.round(90 * charge)}, ${84 + Math.round(70 * charge)}, ${0.55 + 0.3 * charge})`);
    iris.addColorStop(0.6, 'rgba(150, 12, 20, 0.5)');
    iris.addColorStop(1, 'rgba(28, 0, 4, 0.5)');
    ctx.fillStyle = iris;
    ctx.beginPath();
    ctx.ellipse(eyeX, eyeY, eyeRx * 0.72, eyeRy * 0.78 * (0.2 + 0.8 * open), EYE_TILT, 0, Math.PI * 2);
    ctx.fill();
  }

  if (open > 0.12) {
    const halfH = eyeRy * 0.66 * open * pulse;
    const halfW = Math.max(1, eyeRx * (0.1 + 0.05 * charge) * pulse);
    ctx.save();
    ctx.translate(eyeX, eyeY);
    ctx.rotate(EYE_TILT);
    // Щель: два штриха навстречу друг другу — зрачок выглядит нарисованным.
    ctx.fillStyle = 'rgba(255, 128, 108, 0.95)';
    ctx.beginPath();
    ctx.moveTo(0, -halfH);
    ctx.quadraticCurveTo(halfW * 1.9, -halfH * 0.1, 0, halfH);
    ctx.quadraticCurveTo(-halfW * 1.9, halfH * 0.1, 0, -halfH);
    ctx.fill();
    // Раскалённая жила внутри щели.
    ctx.fillStyle = 'rgba(255, 240, 232, 0.92)';
    ctx.beginPath();
    ctx.moveTo(0, -halfH * 0.82);
    ctx.quadraticCurveTo(halfW * 0.8, 0, 0, halfH * 0.82);
    ctx.quadraticCurveTo(-halfW * 0.8, 0, 0, -halfH * 0.82);
    ctx.fill();
    // Пара заусенцев по краю щели: линия не должна быть гладкой.
    ctx.strokeStyle = `rgba(${EMBER}, 0.7)`;
    ctx.lineWidth = Math.max(0.8, eyeRx * 0.03);
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(dir * halfW * 1.5, -halfH * 0.4);
      ctx.quadraticCurveTo(dir * halfW * 2.6, 0, dir * halfW * 1.6, halfH * 0.42);
      ctx.stroke();
    }
    ctx.restore();
  } else {
    // Моргание: веко схлопывается в штрих — тёмная линия поперёк глаза.
    ctx.strokeStyle = `rgba(${BONE}, 0.8)`;
    ctx.lineWidth = Math.max(1, eyeRy * 0.16);
    ctx.beginPath();
    ctx.moveTo(eyeX - eyeRx * 0.86 * cosTilt, eyeY - eyeRx * 0.86 * sinTilt);
    ctx.lineTo(eyeX + eyeRx * 0.86 * cosTilt, eyeY + eyeRx * 0.86 * sinTilt);
    ctx.stroke();
  }

  return { x: eyeX, y: eyeY, rx: eyeRx, ry: eyeRy };
}

/** Сбрасывает запечённые сцены: нужно тестам, чтобы замер был с чистого листа. */
export function resetEntitySketchCache(): void {
  sceneCache.clear();
}
