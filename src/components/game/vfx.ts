/**
 * Мелкие строительные блоки для эффектов комнаты.
 *
 * Здесь только «кирпичи», без знания о карте и правилах: фрактальная молния,
 * сужающиеся ленты, искры с инерцией и вспышки. Так один и тот же язык
 * электричества работает и у разряда Мастера, и у вселения в телевизор, и у
 * прыжка тока между предметами — эффекты не выглядят собранными из разных игр.
 *
 * Всё рисуется аддитивно (`lighter`) и без `filter: blur`: качество берётся из
 * формы ломаной и количества слоёв, а не из полноэкранного размытия.
 */

export interface VfxPoint {
  x: number;
  y: number;
}

/** Детерминированный «случайный» 0…1 по числу — форма кадра не «плывёт». */
export function hash01(n: number): number {
  const v = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return v - Math.floor(v);
}

/** Быстрый seeded-PRNG: одинаковый вход — одинаковая молния. */
export function mulberry32(seed: number): () => number {
  let a = Math.floor(seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smoothstep = (x: number): number => {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
};

/**
 * Одна жила молнии: середина отрезка смещается строго по нормали, глубина
 * уменьшает размах. Боковые «зигзаги» в обе стороны превратили бы молнию в
 * каракули, поэтому смещение только перпендикулярное — она всегда идёт от
 * источника к цели.
 */
function displace(
  a: VfxPoint,
  b: VfxPoint,
  depth: number,
  jag: number,
  rng: () => number,
  out: VfxPoint[],
  decay = 0.62
): void {
  if (depth <= 0) {
    out.push(b);
    return;
  }
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  // Нормаль к отрезку.
  const nx = -dy / len;
  const ny = dx / len;
  const offset = (rng() * 2 - 1) * jag * len * 0.32;
  const mid = { x: (a.x + b.x) / 2 + nx * offset, y: (a.y + b.y) / 2 + ny * offset };
  displace(a, mid, depth - 1, jag * decay, rng, out, decay);
  displace(mid, b, depth - 1, jag * decay, rng, out, decay);
}

export interface BoltBranch {
  points: VfxPoint[];
  /** Индекс узла ствола, из которого растёт ветка, — по нему считается,
   *  успела ли ветка «прорасти», пока лидер идёт к цели. */
  at: number;
}

export interface BoltTree {
  /** Основной ствол от источника к цели. */
  main: VfxPoint[];
  /** Ответвления: короткие жилы, уходящие в сторону от ствола. */
  branches: BoltBranch[];
}

export interface BoltOptions {
  /** Глубина дробления: 4 — крупные изломы, 6 — мелкая «трескотня». */
  depth?: number;
  /** Размах смещения относительно длины сегмента. */
  jag?: number;
  /** Вероятность ответвления на внутреннем изломе. */
  branchChance?: number;
  /** Длина ответвления относительно ствола. */
  branchLength?: number;
  /**
   * Во сколько раз глушится размах на каждом уровне. 0.6 — «гладкая» жила,
   * 1 — самоподобная ломаная: длинные прямые пролёты и резкие изломы, как у
   * настоящего разряда.
   */
  decay?: number;
  /** Предел бокового ухода относительно длины ствола (0…1). */
  maxDev?: number;
  seed?: number;
}

/**
 * Фрактальная молния с ответвлениями — то, что читается как настоящий разряд,
 * а не как зигзаг из учебника.
 */
export function boltTree(from: VfxPoint, to: VfxPoint, options: BoltOptions = {}): BoltTree {
  const depth = options.depth ?? 5;
  const jag = options.jag ?? 0.34;
  const branchChance = options.branchChance ?? 0.3;
  const branchLength = options.branchLength ?? 0.32;
  const decay = options.decay ?? 0.62;
  const rng = mulberry32(options.seed ?? 1);

  const main: VfxPoint[] = [{ x: from.x, y: from.y }];
  displace(from, to, depth, jag, rng, main, decay);
  if (options.maxDev && options.maxDev > 0) {
    const span = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    limitDeviation(main, from, to, span * options.maxDev);
  }

  const branches: BoltBranch[] = [];
  for (let i = 2; i < main.length - 2; i += 1) {
    if (rng() >= branchChance) continue;
    const a = main[i];
    const b = main[i + 1];
    const angle = Math.atan2(b.y - a.y, b.x - a.x) + (rng() - 0.5) * 1.5;
    const len = Math.hypot(to.x - from.x, to.y - from.y) * branchLength * (0.5 + rng() * 0.9);
    const tip = { x: a.x + Math.cos(angle) * len, y: a.y + Math.sin(angle) * len };
    const points: VfxPoint[] = [{ x: a.x, y: a.y }];
    displace(a, tip, Math.max(1, depth - 2), jag * 1.25, rng, points, decay);
    branches.push({ points, at: i });
  }

  return { main, branches };
}

/**
 * Ограничитель бокового ухода: самоподобная ломаная с большим размахом умеет
 * «уезжать» от цели и превращаться в змею. Здесь отклонение от прямой
 * прижимается мягким тангенсом — изломы остаются резкими, но разряд всегда
 * идёт от источника к цели.
 */
function limitDeviation(points: VfxPoint[], from: VfxPoint, to: VfxPoint, maxDev: number): void {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    const vx = p.x - from.x;
    const vy = p.y - from.y;
    const dev = vx * nx + vy * ny;
    const clamped = maxDev * Math.tanh(dev / maxDev);
    if (Math.abs(dev - clamped) < 0.01) continue;
    p.x += nx * (clamped - dev);
    p.y += ny * (clamped - dev);
  }
}

/** Небольшая дуга между двумя точками — для «треска» по граням. */
export function arcPoints(from: VfxPoint, to: VfxPoint, seed: number, jag = 0.5): VfxPoint[] {
  const rng = mulberry32(seed);
  const points: VfxPoint[] = [{ x: from.x, y: from.y }];
  displace(from, to, 3, jag, rng, points);
  return points;
}

/**
 * Сужающаяся лента по ломаной: считается как полигон (левая и правая кромки),
 * поэтому заливается одним `fill` без швов между сегментами. Толщина падает
 * от начала к концу — так молния «истончается» и не выглядит верёвкой.
 */
export function ribbon(
  ctx: CanvasRenderingContext2D,
  points: VfxPoint[],
  options: {
    width: number;
    taper?: number;
    color: string;
    alpha?: number;
    /** Сглаживать ли изломы (для широкого свечения). */
    smooth?: boolean;
  }
): void {
  if (points.length < 2) return;
  const width = options.width;
  const taper = options.taper ?? 0.15;
  const alpha = options.alpha ?? 1;

  // Широкий слой не любит острых углов: на них полигон складывается «плавниками».
  // Поэтому для него путь прореживается и сглаживается.
  let path = points;
  if (options.smooth && points.length > 4) {
    path = points.filter((_point, index) => index % 2 === 0 || index === points.length - 1);
  }

  const left: VfxPoint[] = [];
  const right: VfxPoint[] = [];
  for (let i = 0; i < path.length; i += 1) {
    const prev = path[Math.max(0, i - 1)];
    const next = path[Math.min(path.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const k = i / (path.length - 1);
    const w = Math.max(0.25, (width * (1 - taper * k)) / 2);
    left.push({ x: path[i].x + nx * w, y: path[i].y + ny * w });
    right.push({ x: path[i].x - nx * w, y: path[i].y - ny * w });
  }

  ctx.globalAlpha = alpha;
  ctx.fillStyle = options.color;
  ctx.beginPath();
  ctx.moveTo(left[0].x, left[0].y);
  for (let i = 1; i < left.length; i += 1) ctx.lineTo(left[i].x, left[i].y);
  for (let i = right.length - 1; i >= 0; i -= 1) ctx.lineTo(right[i].x, right[i].y);
  ctx.closePath();
  ctx.fill();
}

/**
 * Молния тремя слоями: широкое свечение, тело и белая жила. Один и тот же
 * приём, что у неоновых вывесок: мягкий слой снизу, яркий сверху.
 */
export function strokeBolt(
  ctx: CanvasRenderingContext2D,
  tree: BoltTree,
  options: {
    width: number;
    color: string;
    core?: string;
    alpha: number;
    /** Только часть ствола, 0…1 — «лидер» разряда ещё не дошёл до цели. */
    grow?: number;
  }
): void {
  const grow = options.grow ?? 1;
  const limit = Math.max(2, Math.ceil(tree.main.length * Math.min(1, grow)));
  const main = tree.main.slice(0, limit);
  const alpha = options.alpha;
  if (alpha <= 0.004 || main.length < 2) return;

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // 1. Широкое свечение — сглаженное, чтобы не «плавники» на изломах.
  ribbon(ctx, main, {
    width: options.width * 4.2,
    taper: 0.3,
    color: options.color,
    alpha: alpha * 0.13,
    smooth: true,
  });

  // 2. Тело разряда — чуть шире жилы, цветом предмета.
  ribbon(ctx, main, {
    width: options.width * 1.9,
    taper: 0.35,
    color: options.color,
    alpha: alpha * 0.42,
  });

  // 3. Белая жила.
  ribbon(ctx, main, {
    width: options.width * 0.72,
    taper: 0.5,
    color: options.core ?? '#ffffff',
    alpha: alpha * 0.95,
  });

  // Ответвления — тонкие и тусклее ствола, и только те, что уже «проросли».
  for (let i = 0; i < tree.branches.length; i += 1) {
    const branch = tree.branches[i];
    // Ветка живёт, только если лидер до неё добрался.
    if (grow < 1 && branch.at > limit) continue;
    ribbon(ctx, branch.points, {
      width: options.width * 0.9,
      taper: 0.75,
      color: options.color,
      alpha: alpha * 0.3,
    });
    ribbon(ctx, branch.points, {
      width: options.width * 0.32,
      taper: 0.8,
      color: options.core ?? '#ffffff',
      alpha: alpha * 0.5,
    });
  }

  // Кончик лидера: яркая точка на конце, пока разряд идёт.
  if (grow < 1) {
    const tip = main[main.length - 1];
    ctx.globalAlpha = alpha;
    ctx.fillStyle = options.core ?? '#ffffff';
    const r = Math.max(1, options.width * 0.9);
    ctx.beginPath();
    ctx.arc(tip.x, tip.y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

export interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  size: number;
  color: string;
  drag: number;
  gravity: number;
}

/**
 * Искры: короткоживущие частицы с инерцией. Рисуются штрихом по вектору
 * скорости — так искра читается как искра, а не как точка.
 */
export function spawnSparks(
  list: Spark[],
  options: {
    x: number;
    y: number;
    color: string;
    count: number;
    speed: number;
    spread?: number;
    /** Направление разлёта в радианах; без него — во все стороны. */
    angle?: number;
    life?: number;
    size?: number;
    seed?: number;
    gravity?: number;
    drag?: number;
  }
): void {
  const rng = mulberry32(options.seed ?? Math.random() * 1e6);
  const count = Math.max(0, Math.min(120, Math.round(options.count)));
  for (let i = 0; i < count; i += 1) {
    const base = options.angle ?? rng() * Math.PI * 2;
    const spread = options.spread ?? Math.PI * 2;
    const angle = base + (rng() - 0.5) * spread;
    const speed = options.speed * (0.25 + rng() * 0.95);
    const life = (options.life ?? 0.5) * (0.55 + rng() * 0.9);
    list.push({
      x: options.x + (rng() - 0.5) * 0.12,
      y: options.y + (rng() - 0.5) * 0.12,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life,
      max: life,
      size: (options.size ?? 0.06) * (0.5 + rng()),
      color: options.color,
      drag: options.drag ?? 2.4,
      gravity: options.gravity ?? 1.6,
    });
  }
  if (list.length > 260) list.splice(0, list.length - 260);
}

export function stepSparks(list: Spark[], dt: number): void {
  const step = Math.min(0.05, Math.max(0, dt));
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const spark = list[i];
    spark.life -= step;
    if (spark.life <= 0) {
      list.splice(i, 1);
      continue;
    }
    const damp = Math.max(0, 1 - spark.drag * step);
    spark.vx *= damp;
    spark.vy = spark.vy * damp + spark.gravity * step;
    spark.x += spark.vx * step;
    spark.y += spark.vy * step;
  }
}

export function drawSparks(
  ctx: CanvasRenderingContext2D,
  list: Spark[],
  project: (x: number, y: number) => VfxPoint,
  cellPx: number,
  alphaScale = 1
): void {
  if (list.length === 0) return;

  // Искры рисуются «пачками»: яркость округляется до трёх ступеней, и все
  // штрихи одной ступени уходят в один путь. Так сорок искр стоят два-три
  // штриха, а не сорок — кадр не проваливается по числу вызовов.
  interface Batch {
    color: string;
    alpha: number;
    segments: number[];
    heads: number[];
    size: number;
  }
  const batches = new Map<string, Batch>();
  const stepAlpha = [0.85, 0.5, 0.24];

  for (const spark of list) {
    const k = Math.max(0, spark.life / spark.max);
    const alpha = (0.18 + 0.82 * k) * alphaScale;
    if (alpha <= 0.01) continue;
    const step = alpha > 0.62 ? 0 : alpha > 0.34 ? 1 : 2;
    const key = `${spark.color}|${step}`;
    let batch = batches.get(key);
    if (!batch) {
      batch = { color: spark.color, alpha: stepAlpha[step] * alphaScale, segments: [], heads: [], size: 0 };
      batches.set(key, batch);
    }
    const head = project(spark.x, spark.y);
    // Хвост — по вектору скорости: длина штриха = пройденный путь.
    const tail = project(spark.x - spark.vx * 0.045, spark.y - spark.vy * 0.045);
    batch.segments.push(tail.x, tail.y, head.x, head.y);
    batch.heads.push(head.x, head.y);
    batch.size = Math.max(batch.size, spark.size * cellPx);
  }

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  for (const batch of batches.values()) {
    ctx.globalAlpha = Math.min(1, batch.alpha * 0.55);
    ctx.strokeStyle = batch.color;
    ctx.lineWidth = Math.max(0.7, batch.size * 0.55);
    ctx.beginPath();
    for (let i = 0; i < batch.segments.length; i += 4) {
      ctx.moveTo(batch.segments[i], batch.segments[i + 1]);
      ctx.lineTo(batch.segments[i + 2], batch.segments[i + 3]);
    }
    ctx.stroke();

    ctx.globalAlpha = Math.min(1, batch.alpha);
    ctx.fillStyle = '#ffffff';
    const r = Math.max(0.5, batch.size * 0.3);
    for (let i = 0; i < batch.heads.length; i += 2) {
      ctx.fillRect(batch.heads[i] - r / 2, batch.heads[i + 1] - r / 2, r, r);
    }
  }
  ctx.restore();
}

export function impactEnvelope(t: number, attack = 0.06, decay = 0.5): number {
  if (t < 0) return 0;
  if (t < attack) return smoothstep(t / attack);
  return clamp01(1 - (t - attack) / decay);
}

export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** Мягкое свечение точки: один градиент, обычно самый дорогой вызов в кадре. */
export function pointGlow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  color: string,
  alpha: number,
  core = 'rgba(255, 255, 255, 0.9)'
): void {
  if (alpha <= 0.004 || radius <= 0.5) return;
  const grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
  grad.addColorStop(0, core);
  grad.addColorStop(0.45, color);
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.globalAlpha = clamp01(alpha);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}
