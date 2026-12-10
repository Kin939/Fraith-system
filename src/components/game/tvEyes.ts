import type { GameTvEmotion } from '../../lib/gameProtocol';

/**
 * Глаза телевизора: рисованные от руки ромбы, линзы, кольца с шипами и зрачки.
 *
 * Морды из спрайтов заменены на живые штрихи. Линии «кипят»: у каждого глаза
 * заготовлено несколько кадров с разной дрожью, и они сменяют друг друга
 * девять раз в секунду — так рисунок не выглядит статичной картинкой. Кадры
 * пекутся один раз в офскрин-канвас (это сотня штрихов) и дальше просто
 * подставляются, поэтому кадр игры не дорожает.
 *
 * Зрачки рисуются здесь же, но каждый кадр: они ведут к ближайшему игроку и
 * чуть пульсируют, пока телевизор говорит.
 */

export interface TvEyesScreen {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TvEyesFrame {
  ctx: CanvasRenderingContext2D;
  /** Стекло экрана: всё рисование клипится по нему. */
  screen: TvEyesScreen;
  emotion: GameTvEmotion;
  /** 0…1 — насколько экран проснулся (глаза проявляются из помех). */
  alpha: number;
  /** Секунды с начала: от них идёт «кипение» штрихов. */
  time: number;
  /** Экранная точка ближайшего игрока — к ней ведут зрачки; `null` — прямо. */
  target: { x: number; y: number } | null;
  /** 0…1 — телевизор говорит: зрачок заметно пульсирует. */
  speaking: number;
}

const WHITE = '238, 245, 255';
const RED = '255, 74, 70';

/** Сколько раз в секунду меняется кадр штрихов: «кипящая линия». */
const BOIL_HZ = 9;
/** Число заготовленных кадров дрожи у каждого глаза. */
const BOIL_FRAMES = 3;
/** Выше этого кэш сцен не растёт: размер меняется только при зуме. */
const SCENE_CACHE_LIMIT = 10;

type Pupil = 'slit' | 'cross' | 'ragged' | 'diamond';

/** Четыре взгляда, которые знает слой глаз. */
const TV_LOOKS = new Set<string>(['neutral', 'angry', 'mysterious', 'staring']);

interface EyeSpec {
  /** Центр в координатах экрана. */
  cx: number;
  cy: number;
  /** Половина ширины и высоты глаза. */
  rx: number;
  ry: number;
  /** Наклон: у каждого глаза свой, чтобы стая не выглядела строем. */
  rot: number;
  pupil: Pupil;
  color: string;
  /** Главный глаз: он один и меняет форму вместе с эмоцией. */
  central: boolean;
}

interface TvScene {
  key: string;
  frames: HTMLCanvasElement[];
  eyes: EyeSpec[];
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
  const width = Math.max(2, Math.round(w));
  const height = Math.max(2, Math.round(h));
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * Штрих «от руки»: квадратичная кривая, которая каждый проход дрожит целиком —
 * чуть другой наклон, чуть другой изгиб, концы выходят за угол.
 */
function sketchQuad(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  from: [number, number],
  control: [number, number],
  to: [number, number],
  color: string,
  width: number,
  passes: number,
  alpha = 0.95
): void {
  for (let pass = 0; pass < passes; pass += 1) {
    const jx = (rng() - 0.5) * width * 2.4;
    const jy = (rng() - 0.5) * width * 2.4;
    const over = 0.02 + rng() * 0.05;
    const ax = from[0] + jx + (from[0] - to[0]) * over;
    const ay = from[1] + jy + (from[1] - to[1]) * over;
    const bx = to[0] + jx + (to[0] - from[0]) * over * 0.6;
    const by = to[1] + jy + (to[1] - from[1]) * over * 0.6;
    const mx = control[0] + (rng() - 0.5) * width * 3;
    const my = control[1] + (rng() - 0.5) * width * 3;
    ctx.strokeStyle = `rgba(${color}, ${alpha})`;
    ctx.globalAlpha = 0.45 + rng() * 0.55;
    ctx.lineWidth = width * (0.65 + rng() * 0.75);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.quadraticCurveTo(mx, my, bx, by);
    ctx.stroke();
  }
}

/** Ромб из четырёх штрихов — так нарисованы острые глаза. */
function sketchDiamond(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot: number,
  color: string,
  width: number,
  passes: number
): void {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const point = (x: number, y: number): [number, number] => [cx + x * cos - y * sin, cy + x * sin + y * cos];
  const top = point(0, -ry);
  const right = point(rx, 0);
  const bottom = point(0, ry);
  const left = point(-rx, 0);
  const mid = (a: [number, number], b: [number, number], bulge: number, sign: number): [number, number] => [
    (a[0] + b[0]) / 2 + sign * bulge * sin,
    (a[1] + b[1]) / 2 - sign * bulge * cos,
  ];
  sketchQuad(ctx, rng, left, mid(left, top, ry * 0.12, 1), top, color, width, passes);
  sketchQuad(ctx, rng, top, mid(top, right, ry * 0.12, 1), right, color, width, passes);
  sketchQuad(ctx, rng, right, mid(right, bottom, ry * 0.12, 1), bottom, color, width, passes);
  sketchQuad(ctx, rng, bottom, mid(bottom, left, ry * 0.12, 1), left, color, width, passes);
}

/** Линза-миндалина: два века, сходящиеся в острых углах. Так смотрит нейтраль. */
function sketchAlmond(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot: number,
  color: string,
  width: number,
  passes: number
): void {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const point = (x: number, y: number): [number, number] => [cx + x * cos - y * sin, cy + x * sin + y * cos];
  const left = point(-rx, ry * 0.1);
  const right = point(rx, -ry * 0.04);
  // Верхнее веко выше нижнего: глаз смотрит и не выглядит симметричным кругом.
  sketchQuad(ctx, rng, left, point(0, -ry * 2.15), right, color, width, passes);
  sketchQuad(ctx, rng, right, point(0, ry * 1.85), left, color, width, passes * 0.8);
}

/** Кольцо с шипами: так нарисован «таинственный» глаз. */
function sketchRing(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  cx: number,
  cy: number,
  r: number,
  color: string,
  width: number,
  barbs: number
): void {
  // Два-три оборота кольца: линия не замыкается идеально, как от руки.
  for (let pass = 0; pass < 3; pass += 1) {
    const start = rng() * Math.PI * 2;
    const sweep = Math.PI * (1.75 + rng() * 0.4);
    ctx.strokeStyle = `rgba(${color}, 0.92)`;
    ctx.globalAlpha = 0.4 + rng() * 0.5;
    ctx.lineWidth = width * (0.6 + rng() * 0.6);
    ctx.beginPath();
    ctx.arc(cx, cy, r * (0.97 + rng() * 0.05), start, start + sweep);
    ctx.stroke();
  }
  // Шипы: острые клинья наружу — терновый венец. Каждый чуть наклонён в
  // сторону, поэтому кольцо колется, а не светится ровными зубцами.
  const thorn = (angle: number, length: number, lean: number, alpha: number): void => {
    // Шип — узкий треугольник от кольца наружу: у основания толще, к острию
    // сходит на нет. Внутрь он заходит только на пару пикселей.
    const base = r * 0.9;
    const tip = r * length;
    const half = r * (0.012 + rng() * 0.014);
    const root: [number, number] = [cx + Math.cos(angle) * base, cy + Math.sin(angle) * base];
    const left: [number, number] = [
      cx + Math.cos(angle + 0.5) * (base - half),
      cy + Math.sin(angle + 0.5) * (base - half),
    ];
    const right: [number, number] = [
      cx + Math.cos(angle - 0.5) * (base - half),
      cy + Math.sin(angle - 0.5) * (base - half),
    ];
    const to: [number, number] = [cx + Math.cos(angle + lean) * tip, cy + Math.sin(angle + lean) * tip];
    ctx.fillStyle = `rgba(${color}, ${alpha * 0.85})`;
    ctx.beginPath();
    ctx.moveTo(left[0], left[1]);
    ctx.quadraticCurveTo(root[0], root[1], to[0], to[1]);
    ctx.quadraticCurveTo(root[0], root[1], right[0], right[1]);
    ctx.closePath();
    ctx.fill();
    // Осевая линия поверх заливки: шип остаётся штриховым, а не силуэтом.
    ctx.strokeStyle = `rgba(${color}, ${alpha})`;
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = width * 0.6;
    ctx.beginPath();
    ctx.moveTo(root[0], root[1]);
    ctx.lineTo(to[0], to[1]);
    ctx.stroke();
  };
  for (let i = 0; i < barbs; i += 1) {
    const angle = (i / barbs) * Math.PI * 2 + rng() * 0.14;
    const length = 1.16 + rng() * 0.26;
    const lean = (rng() - 0.5) * 0.22;
    thorn(angle, length, lean, 0.55 + rng() * 0.4);
    // У части шипов есть второй, короткий отросток — как на картинке.
    if (rng() < 0.4) thorn(angle + 0.22, 0.98 + rng() * 0.1, lean + 0.2, 0.4 + rng() * 0.3);
  }
}

/**
 * Крест внутри глаза — «пронзённый» взгляд эмоции Staring. Длинная вертикаль,
 * горизонталь и короткие косые насечки у её концов: глаз как будто прибили
 * гвоздями, но всё это остаётся внутри века.
 */
function sketchBars(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  color: string,
  width: number
): void {
  const strokes: Array<[number, number, number, number]> = [
    [0.02, -0.96, -0.01, 0.96],
    [-0.86, 0.04, 0.86, -0.03],
    [-0.72, 0.16, -0.44, 0.1],
    [-0.72, -0.14, -0.46, -0.06],
    [0.5, 0.14, 0.76, 0.2],
    [0.48, -0.12, 0.74, -0.18],
  ];
  for (const [x0, y0, x1, y1] of strokes) {
    for (let pass = 0; pass < 2; pass += 1) {
      ctx.strokeStyle = `rgba(${color}, 0.88)`;
      ctx.globalAlpha = 0.45 + rng() * 0.5;
      ctx.lineWidth = width * (0.5 + rng() * 0.45);
      ctx.beginPath();
      ctx.moveTo(cx + x0 * rx + (rng() - 0.5) * width, cy + y0 * ry + (rng() - 0.5) * width);
      ctx.quadraticCurveTo(
        cx + ((x0 + x1) / 2) * rx + (rng() - 0.5) * width * 3,
        cy + ((y0 + y1) / 2) * ry + (rng() - 0.5) * width * 3,
        cx + x1 * rx + (rng() - 0.5) * width,
        cy + y1 * ry + (rng() - 0.5) * width
      );
      ctx.stroke();
    }
  }
}

/**
 * Раскладка маленьких глаз вокруг центрального. Два кольца: ближнее жмётся к
 * большому глазу, дальнее уходит за край стекла и обрезается рамкой — так стая
 * выглядит гуще, чем есть. Углы сдвинуты, размеры разные, поэтому строя нет.
 */
function ringEyes(w: number, h: number, seed: number): EyeSpec[] {
  const rng = rngFor(seed);
  const cx = w / 2;
  const cy = h / 2;
  const eyes: EyeSpec[] = [];
  const layers: Array<{ radius: number; count: number; min: number; max: number; wobble: number }> = [
    { radius: 0.8, count: 9, min: 0.06, max: 0.105, wobble: 0.07 },
    { radius: 1.08, count: 14, min: 0.045, max: 0.09, wobble: 0.12 },
  ];
  for (const layer of layers) {
    for (let i = 0; i < layer.count; i += 1) {
      const angle = (i / layer.count) * Math.PI * 2 + (rng() - 0.5) * 0.32;
      const spread = layer.radius * (1 - layer.wobble / 2 + rng() * layer.wobble);
      const size = layer.min + rng() * (layer.max - layer.min);
      eyes.push({
        cx: cx + Math.cos(angle) * w * 0.52 * spread,
        cy: cy + Math.sin(angle) * h * 0.62 * spread,
        rx: h * size * 1.45,
        ry: h * size * 0.78,
        rot: (rng() - 0.5) * 0.55,
        // В стае в основном щели, но встречаются и кресты — как на картинке.
        pupil: rng() < 0.28 ? 'cross' : 'slit',
        color: WHITE,
        central: false,
      });
    }
  }
  return eyes;
}

/** Центральный глаз эмоции: форма, цвет и зрачок. */
function centralEye(emotion: GameTvEmotion, w: number, h: number): EyeSpec {
  const cx = w / 2;
  const cy = h * 0.52;
  switch (emotion) {
    case 'angry':
      // Красный ромб-глаз: он шире белых век и торчит углами наружу, как на
      // референсе — злоба буквально режет глаз.
      return { cx, cy, rx: w * 0.26, ry: h * 0.31, rot: 0.02, pupil: 'diamond', color: RED, central: true };
    case 'mysterious':
      // Кольцо-терновый венец: почти во всю высоту стекла, шипы торчат наружу.
      return { cx, cy, rx: h * 0.46, ry: h * 0.46, rot: 0, pupil: 'cross', color: WHITE, central: true };
    case 'staring':
      return { cx, cy, rx: w * 0.32, ry: h * 0.34, rot: -0.03, pupil: 'ragged', color: WHITE, central: true };
    case 'neutral':
    default:
      return { cx, cy, rx: w * 0.3, ry: h * 0.38, rot: -0.02, pupil: 'slit', color: WHITE, central: true };
  }
}

/** Штрихи одного кадра: всё, кроме зрачков. */
function paintFrame(
  ctx: CanvasRenderingContext2D,
  emotion: GameTvEmotion,
  w: number,
  h: number,
  eyes: EyeSpec[],
  seed: number
): void {
  const rng = rngFor(seed);
  const line = Math.max(1, h * 0.006);
  ctx.clearRect(0, 0, w, h);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Сначала стая: она фон, центральный глаз рисуется поверх.
  for (const eye of eyes) {
    if (eye.central) continue;
    sketchAlmond(ctx, rng, eye.cx, eye.cy, eye.rx, eye.ry, eye.rot, eye.color, line * 0.8, 2);
  }

  const central = eyes.find((eye) => eye.central);
  if (!central) return;
  if (emotion === 'angry') {
    // Белые веки держат красный ромб, а внутри ромба — вторая, меньшая грань:
    // от неё глаз и кажется горящим изнутри.
    sketchAlmond(ctx, rng, central.cx, central.cy, w * 0.33, h * 0.34, 0, WHITE, line * 1.1, 3);
    sketchDiamond(ctx, rng, central.cx, central.cy, central.rx, central.ry, central.rot, RED, line * 1.3, 3);
    sketchDiamond(
      ctx,
      rng,
      central.cx,
      central.cy,
      central.rx * 0.62,
      central.ry * 0.62,
      central.rot,
      RED,
      line * 0.9,
      2
    );
  } else if (emotion === 'mysterious') {
    sketchRing(ctx, rng, central.cx, central.cy, central.rx, WHITE, line * 1.5, 13);
  } else if (emotion === 'staring') {
    sketchAlmond(ctx, rng, central.cx, central.cy, central.rx, central.ry, central.rot, WHITE, line * 1.3, 3);
    sketchBars(ctx, rng, central.cx, central.cy, central.rx, central.ry, WHITE, line * 1.2);
  } else {
    sketchAlmond(ctx, rng, central.cx, central.cy, central.rx, central.ry, central.rot, WHITE, line * 1.4, 4);
  }
}

const sceneCache = new Map<string, TvScene>();

/**
 * Сцена глаз для эмоции и размера стекла. Кадры дрожи пекутся один раз: это
 * сотня штрихов, и делать их в каждом кадре игры незачем.
 */
function sceneFor(emotion: GameTvEmotion, w: number, h: number): TvScene | null {
  // Незнакомый взгляд (старое имя из прошлой сборки, опечатка в состоянии)
  // рисуется нейтральным, а не отдельной сценой-двойником в кэше.
  const look: GameTvEmotion = TV_LOOKS.has(emotion) ? emotion : 'neutral';
  // Размер округляем: при зуме стекло меняется на пиксели, а сцена — нет.
  const rw = Math.max(24, Math.round(w / 8) * 8);
  const rh = Math.max(16, Math.round(h / 8) * 8);
  const key = `${look}|${rw}x${rh}`;
  const cached = sceneCache.get(key);
  if (cached) return cached;

  const central = centralEye(look, rw, rh);
  const eyes = [central, ...ringEyes(rw, rh, 0x51ed + rw * 31 + rh)];
  const frames: HTMLCanvasElement[] = [];
  for (let frame = 0; frame < BOIL_FRAMES; frame += 1) {
    const canvas = makeCanvas(rw, rh);
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return null;
    paintFrame(ctx, look, rw, rh, eyes, 977 + frame * 7919 + rw * 13 + rh * 3);
    frames.push(canvas);
  }

  const scene: TvScene = { key, frames, eyes };
  sceneCache.set(key, scene);
  if (sceneCache.size > SCENE_CACHE_LIMIT) {
    const oldest = sceneCache.keys().next().value;
    if (oldest !== undefined) sceneCache.delete(oldest);
  }
  return scene;
}

/** Зрачок: щель, крест, рваная насечка или красный ромб. */
function drawPupil(
  ctx: CanvasRenderingContext2D,
  eye: EyeSpec,
  offsetX: number,
  offsetY: number,
  pulse: number,
  time: number
): void {
  // Зрачок ходит не до самого века: у края он вылезает на обводку глаза.
  const reachX = eye.central ? 0.3 : 0.34;
  const reachY = eye.central ? 0.26 : 0.3;
  const px = eye.cx + offsetX * eye.rx * reachX;
  const py = eye.cy + offsetY * eye.ry * reachY;
  const scale = eye.central ? pulse : 1;
  const color = eye.pupil === 'diamond' ? RED : WHITE;
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(eye.rot * 0.6);

  if (eye.pupil === 'slit') {
    const halfH = eye.ry * 0.62 * scale;
    const halfW = Math.max(0.8, eye.rx * 0.075 * scale);
    ctx.fillStyle = `rgba(${color}, 0.96)`;
    ctx.beginPath();
    ctx.moveTo(0, -halfH);
    ctx.quadraticCurveTo(halfW * 1.9, -halfH * 0.1, 0, halfH);
    ctx.quadraticCurveTo(-halfW * 1.9, halfH * 0.1, 0, -halfH);
    ctx.fill();
    // Второй, чуть смещённый мазок: щель выглядит нарисованной, а не векторной.
    // Множитель, а не присваивание: глаз проявляется из шума общим alpha, и
    // этот мазок не должен гореть ярче остальных.
    ctx.globalAlpha *= 0.55;
    ctx.beginPath();
    ctx.moveTo(halfW * 0.5, -halfH * 0.92);
    ctx.quadraticCurveTo(halfW * 1.5, 0, halfW * 0.2, halfH * 0.9);
    ctx.quadraticCurveTo(halfW * 0.1, 0, halfW * 0.5, -halfH * 0.92);
    ctx.fill();
  } else if (eye.pupil === 'cross') {
    // Четырёхлучевая звезда: длинный вертикальный луч и короткая перекладина.
    const long = eye.ry * 0.85 * scale;
    const short = eye.rx * 0.34 * scale;
    const thin = Math.max(1, eye.rx * 0.05);
    ctx.fillStyle = `rgba(${color}, 0.95)`;
    ctx.beginPath();
    ctx.moveTo(0, -long);
    ctx.lineTo(thin, -thin);
    ctx.lineTo(short, 0);
    ctx.lineTo(thin, thin);
    ctx.lineTo(0, long);
    ctx.lineTo(-thin, thin);
    ctx.lineTo(-short, 0);
    ctx.lineTo(-thin, -thin);
    ctx.closePath();
    ctx.fill();
  } else if (eye.pupil === 'ragged') {
    // Рваная насечка: несколько неровных вертикальных мазков, как на картинке.
    const rng = rngFor(Math.floor(time * BOIL_HZ) * 733 + 17);
    const half = eye.ry * 0.8 * scale;
    // Рваная игла: узкая вертикаль, разорванная на куски, — так зрачок выглядит
    // выцарапанным. Куски чуть смещены, поэтому край не ровный.
    const bar = Math.max(1, eye.rx * 0.014 * scale);
    const segments: Array<[number, number]> = [
      [-0.92, -0.34],
      [-0.26, 0.18],
      [0.26, 0.94],
    ];
    ctx.strokeStyle = `rgba(${color}, 0.95)`;
    ctx.lineWidth = bar;
    ctx.lineCap = 'butt';
    for (const [top, bottom] of segments) {
      const shift = (rng() - 0.5) * bar * 1.4;
      ctx.beginPath();
      ctx.moveTo(shift, top * half);
      ctx.quadraticCurveTo(shift + (rng() - 0.5) * bar * 2, ((top + bottom) / 2) * half, shift * 0.6, bottom * half);
      ctx.stroke();
    }
    // Перекладина: две насечки в стороны — глаз «прошит» крестом.
    ctx.lineWidth = Math.max(0.9, bar * 0.8);
    for (const dir of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(dir * eye.rx * 0.04, (rng() - 0.5) * eye.ry * 0.06);
      ctx.quadraticCurveTo(dir * eye.rx * 0.3, (rng() - 0.5) * eye.ry * 0.1, dir * eye.rx * 0.58, (rng() - 0.5) * eye.ry * 0.14);
      ctx.stroke();
    }
  } else {
    // Красный ромб-зрачок злого глаза: белая сердцевина в красной оправе.
    const halfH = eye.ry * 0.34 * scale;
    const halfW = eye.rx * 0.42 * scale;
    ctx.strokeStyle = `rgba(${RED}, 0.95)`;
    ctx.lineWidth = Math.max(1, eye.rx * 0.07);
    ctx.beginPath();
    ctx.moveTo(0, -halfH);
    ctx.lineTo(halfW, 0);
    ctx.lineTo(0, halfH);
    ctx.lineTo(-halfW, 0);
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = `rgba(${WHITE}, 0.92)`;
    ctx.beginPath();
    ctx.moveTo(0, -halfH * 0.45);
    ctx.lineTo(halfW * 0.4, 0);
    ctx.lineTo(0, halfH * 0.45);
    ctx.lineTo(-halfW * 0.4, 0);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Один кадр глаз телевизора: подставляем запечённый кадр дрожи и поверх него
 * ведём зрачки к ближайшему игроку.
 */
export function drawTvEyes(frame: TvEyesFrame): void {
  const { ctx, screen, emotion, alpha, time, target, speaking } = frame;
  if (alpha <= 0.02 || screen.w < 8 || screen.h < 8) return;
  const scene = sceneFor(emotion, screen.w, screen.h);
  if (!scene) return;

  const boil = Math.floor(time * BOIL_HZ) % scene.frames.length;
  const image = scene.frames[boil];

  ctx.save();
  ctx.beginPath();
  ctx.rect(screen.x, screen.y, screen.w, screen.h);
  ctx.clip();
  ctx.globalAlpha *= Math.min(1, alpha);

  // Кадр дрожи растягиваем на текущий размер стекла.
  ctx.drawImage(image, screen.x, screen.y, screen.w, screen.h);

  // Масштаб сцены к текущему стеклу: сцена пеклась на округлённом размере.
  const sx = screen.w / image.width;
  const sy = screen.h / image.height;
  const pulse = 1 + 0.16 * speaking * Math.sin(time * 11) + 0.04 * speaking;
  for (const eye of scene.eyes) {
    const cx = screen.x + eye.cx * sx;
    const cy = screen.y + eye.cy * sy;
    let offsetX = 0;
    let offsetY = 0;
    if (target) {
      const dx = target.x - cx;
      const dy = target.y - cy;
      const distance = Math.hypot(dx, dy) || 1;
      offsetX = dx / distance;
      offsetY = dy / distance;
    }
    drawPupil(
      ctx,
      { ...eye, cx, cy, rx: eye.rx * sx, ry: eye.ry * sy },
      offsetX,
      offsetY,
      pulse,
      time
    );
  }
  ctx.restore();
}
