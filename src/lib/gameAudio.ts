/**
 * Звук секретной комнаты.
 *
 * Правило простое: каждый слышит только своё. Фон (`ambient`) играет постоянно,
 * пока открыта вкладка, и тихо. Шаг (`movesound`) — на каждое движение
 * собственного куба, удар о стекло (`walldamage`) — на смерть собственного куба.
 * Чужие шаги и чужие смерти не звучат: два игрока в комнате одновременно слышат
 * каждый своё.
 *
 * Мастер куба не имеет, поэтому у него только фон.
 *
 * Файлы живут в `public/audio/`. Как и остальные статические файлы проекта, они
 * берутся сначала с зеркал jsDelivr (в РФ прямой Cloudflare иногда замирает),
 * а если зеркало не ответило — с собственного origin.
 */

import type { GameTvEmotion } from './gameProtocol';

/** Голос телевизора берётся не из файла, а синтезируется (см. `playTvBeep`). */
export type GameTvVoice = GameTvEmotion;

const REPO = 'Kin939/Fraith-system';

/** Фон намеренно тихий: он подложка, а не музыка. */
const MUSIC_VOLUME = 0.16;
const MOVE_VOLUME = 0.45;
const WALL_VOLUME = 0.7;
/** Плавный вход фона, чтобы не щёлкнуло на старте. */
/**
 * Голос телевизора — грубый низкий рык, а не писк: файла с таким звуком в
 * проекте нет, поэтому он синтезируется Web Audio. Пила или треугольник на
 * 62–96 Гц, резонансный фильтр, субоктава и медленное вибрато — ни одного
 * высокого тона, всё глухо и зловеще. Эхо добавляет шина (см. `ensureTvChain`):
 * голос звучит так, будто идёт из пустого коридора.
 */
interface TvVoiceProfile {
  base: number;
  wave: OscillatorType;
  /** Добротность полосового фильтра: больше — суше и ýже. */
  q: number;
  /** Длина писка, с. */
  dur: number;
  /** Во сколько раз падает высота к концу (1 — не падает). */
  drop: number;
  /** Глубина вибрато в долях от базы. */
  vibrato: number;
  vibratoHz: number;
  /** Громкость субоктавы (0 — нет). */
  sub: number;
  /** Множитель частоты фильтра. */
  filterMul: number;
  /** Общая громкость относительно базовой. */
  peak: number;
}

/**
 * Голоса взглядов. `dur` — длина одного слога: слог звучит ~136 мс (две буквы
 * при 68 мс), поэтому рык занимает почти весь слог. Все базы низкие: выше
 * 100 Гц голос начинает «пищать», а нам нужен грубый и загадочный.
 */
const TV_VOICES: Record<GameTvVoice, TvVoiceProfile> = {
  // Ровный низкий рык: пила с субоктавой и медленным биением.
  neutral: { base: 96, wave: 'sawtooth', q: 1.7, dur: 0.15, drop: 0.9, vibrato: 0.01, vibratoHz: 4.2, sub: 0.42, filterMul: 3.1, peak: 1 },
  // Злой — ниже и грязнее, высота сползает к концу слога.
  angry: { base: 72, wave: 'sawtooth', q: 1.15, dur: 0.17, drop: 0.68, vibrato: 0.006, vibratoHz: 7, sub: 0.62, filterMul: 3.8, peak: 1.22 },
  // Таинственный — самый низкий, треугольник и вязкое вибрато.
  mysterious: { base: 61, wave: 'triangle', q: 2.3, dur: 0.19, drop: 0.86, vibrato: 0.022, vibratoHz: 2.6, sub: 0.5, filterMul: 2.9, peak: 0.95 },
  // Немигающий — сухой низкий квадрат без дрожи: ровно и жутко.
  staring: { base: 82, wave: 'square', q: 1.35, dur: 0.16, drop: 0.95, vibrato: 0.003, vibratoHz: 3.1, sub: 0.36, filterMul: 2.5, peak: 1.06 },
};
const TV_VOICE_VOLUME = 0.075;
const FADE_IN_MS = 1200;
const FADE_OUT_MS = 400;
const FADE_STEP_MS = 60;

interface Track {
  el: HTMLAudioElement;
  urls: string[];
  at: number;
}

function isLocalHost(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname;
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host.slice(-8) === '.e2b.app'
  );
}

/** Зеркала, затем свой origin — или наоборот, если мы на локальной машине. */
function sourcesFor(file: string): string[] {
  const path = `audio/${file}`;
  const mirrors = [
    `https://gcore.jsdelivr.net/gh/${REPO}@main/public/${path}`,
    `https://fastly.jsdelivr.net/gh/${REPO}@main/public/${path}`,
    `https://raw.githubusercontent.com/${REPO}/main/public/${path}`,
  ];
  const local = `/${path}`;
  return isLocalHost() ? [local, ...mirrors] : [...mirrors, local];
}

function createTrack(file: string, volume: number, loop: boolean): Track {
  const urls = sourcesFor(file);
  const el = new Audio();
  // Фон весит почти три мегабайта, а звуки шага и смерти — ещё полмегабайта.
  // Качать всё это сразу, вместе с первым кадром игры, незачем: браузер
  // подтянет файл в момент воспроизведения, а `metadata` даёт длительность.
  el.preload = 'metadata';
  el.loop = loop;
  el.volume = loop ? 0 : volume; // фон поднимем фейдом
  el.setAttribute('aria-hidden', 'true');
  const track: Track = { el, urls, at: 0 };

  // Первое зеркало может не ответить (404 или блокировка) — молча идём дальше.
  el.addEventListener('error', () => {
    if (track.at >= track.urls.length - 1) return;
    track.at += 1;
    el.src = track.urls[track.at];
    el.load();
  });

  el.src = urls[0];
  return track;
}

/**
 * Шаг — это смена клетки ровно на одну. Прыжок на точку возрождения после
 * смерти шагом не считается: его озвучивает удар о стекло, а не `movesound`.
 */
export function isSingleStep(
  previous: { x: number; y: number } | null,
  next: { x: number; y: number }
): boolean {
  if (!previous) return false;
  return Math.abs(previous.x - next.x) + Math.abs(previous.y - next.y) === 1;
}

export class GameAudio {
  private ctx: AudioContext | null = null;
  private tvBus: GainNode | null = null;
  /** Узлы эха: держим ссылки, чтобы контекст не собрал их раньше времени. */
  private tvEcho: AudioNode[] = [];
  private ambient: Track | null = null;
  private move: Track[] = [];
  private wall: Track | null = null;
  private moveCursor = 0;
  private wantAmbient = false;
  private fadeTimer: ReturnType<typeof setInterval> | null = null;
  private unlockHandler: (() => void) | null = null;

  /** Зовётся один раз при входе в комнату. */
  start(): void {
    if (this.ambient || typeof Audio === 'undefined') return;
    this.ambient = createTrack('ambient.mp3', MUSIC_VOLUME, true);
    // Два шага подряд не должны обрезать друг друга.
    this.move = [
      createTrack('movesound.mp3', MOVE_VOLUME, false),
      createTrack('movesound.mp3', MOVE_VOLUME, false),
    ];
    this.wall = createTrack('walldamage.wav', WALL_VOLUME, false);

    this.wantAmbient = true;
    this.playAmbient();
  }

  /** Уходим из комнаты — звук остаётся в комнате. */
  stop(): void {
    this.wantAmbient = false;
    this.clearFade();
    this.unbindUnlock();
    for (const track of this.allTracks()) {
      try {
        track.el.pause();
        track.el.currentTime = 0;
      } catch {
        /* элемент мог не загрузиться */
      }
    }
    this.ambient = null;
    this.move = [];
    this.wall = null;
  }

  /** Свой кубик сделал шаг. */
  playMove(): void {
    if (this.move.length === 0) return;
    const track = this.move[this.moveCursor % this.move.length];
    this.moveCursor += 1;
    this.shot(track);
  }

  /** Свой кубик рассыпался о стекло. */
  playWallDamage(): void {
    if (!this.wall) return;
    this.shot(this.wall);
  }

  /**
   * Один слог голоса телевизора. Зовётся на каждый слог печати — у всех, кто
   * видит экран: мастер и жители комнаты слышат его одновременно. Голос идёт в
   * шину с эхом, поэтому слог звучит гулко и «из коридора».
   */
  playTvBeep(emotion: GameTvVoice, seed: number): void {
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    const voice = TV_VOICES[emotion] ?? TV_VOICES.neutral;
    const at = ctx.currentTime;
    // Лёгкая «расстроенность» по номеру слога: 0.94…1.06 от базы. Шире нельзя —
    // голос начинает уезжать в высокие тоны, а он должен оставаться грубым.
    const jitter = 0.94 + 0.12 * (Math.abs(Math.sin(seed * 12.9898 + 78.233)) % 1);
    const base = voice.base * jitter;
    const peak = TV_VOICE_VOLUME * voice.peak;
    const bus = this.ensureTvChain(ctx);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    // Атака мягче, чем у писка: низкий рык с мгновенной атакой щёлкает.
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.024);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + voice.dur);
    gain.connect(bus);

    // Резонансная полоса ниже 400 Гц: голос становится «горловым», а всё
    // свистящее и звонкое отсекается.
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = voice.q;
    filter.frequency.value = Math.min(420, base * voice.filterMul);
    filter.connect(gain);

    const oscillator = ctx.createOscillator();
    oscillator.type = voice.wave;
    oscillator.frequency.setValueAtTime(base, at);
    if (voice.drop !== 1) {
      // Падающая высота — так голос звучит грубее и «сползает».
      oscillator.frequency.exponentialRampToValueAtTime(base * voice.drop, at + voice.dur);
    }
    oscillator.connect(filter);

    // Вибрато: у безумного голоса трепет быстрый и глубокий, у подозрительного — вязкий.
    if (voice.vibrato > 0) {
      const lfo = ctx.createOscillator();
      const depth = ctx.createGain();
      lfo.frequency.value = voice.vibratoHz;
      depth.gain.value = base * voice.vibrato;
      lfo.connect(depth);
      depth.connect(oscillator.frequency);
      lfo.start(at);
      lfo.stop(at + voice.dur + 0.02);
    }

    oscillator.start(at);
    oscillator.stop(at + voice.dur + 0.02);

    if (voice.sub > 0) {
      const sub = ctx.createOscillator();
      const subGain = ctx.createGain();
      sub.type = 'square';
      sub.frequency.setValueAtTime(base * 0.5, at);
      subGain.gain.setValueAtTime(peak * voice.sub, at);
      subGain.gain.exponentialRampToValueAtTime(0.0001, at + voice.dur * 0.9);
      sub.connect(subGain);
      subGain.connect(bus);
      sub.start(at);
      sub.stop(at + voice.dur);
    }
  }

  /**
   * Сигнал морзянки на лампочке радио. Точка — короткий звонкий щелчок, тире —
   * длинный и низкий: по звуку слышно то же, что видно глазом. Громкость
   * нарочно ниже голоса телевизора — это радиоприёмник в углу, а не герой.
   */
  playMorse(tone: 'dot' | 'dash'): void {
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    const at = ctx.currentTime;
    const dur = tone === 'dash' ? 0.15 : 0.05;
    const base = tone === 'dash' ? 420 : 760;
    const peak = 0.03;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    gain.connect(this.tvBus ?? ctx.destination);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.6;
    filter.frequency.value = base * 0.6;
    filter.connect(gain);

    const oscillator = ctx.createOscillator();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(base, at);
    oscillator.connect(filter);
    oscillator.start(at);
    oscillator.stop(at + dur + 0.03);
  }

  /**
   * Голос сущности: тот же писк, что у телевизора, но ниже, с шершавой
   * пилой и коротким механическим щелчком в начале — машинный, а не живой.
   * `seed` разводит буквы по высоте, чтобы фраза не была одной нотой.
   */
  playEntityBeep(seed: number): void {
    const ctx = this.ensureAudioContext();
    if (!ctx) return;
    const at = ctx.currentTime;
    const jitter = 0.86 + 0.28 * (Math.abs(Math.sin(seed * 7.13 + 2.1)) % 1);
    const base = 96 * jitter;
    const dur = 0.135;
    const peak = 0.055;
    const bus = this.tvBus ?? ctx.destination;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    gain.connect(bus);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.15;
    filter.frequency.value = base * 3.1;
    filter.connect(gain);

    const oscillator = ctx.createOscillator();
    oscillator.type = 'sawtooth';
    oscillator.frequency.setValueAtTime(base * 1.35, at);
    oscillator.frequency.exponentialRampToValueAtTime(base * 0.82, at + dur);
    oscillator.connect(filter);

    // Субгармоника: тяжесть в голосе, которой у телевизора нет.
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'square';
    sub.frequency.setValueAtTime(base * 0.5, at);
    subGain.gain.setValueAtTime(peak * 0.75, at);
    subGain.gain.exponentialRampToValueAtTime(0.0001, at + dur * 0.9);
    sub.connect(subGain);
    subGain.connect(bus);

    // Механический призвук: короткий шумовой щелчок поверх писка.
    const click = ctx.createOscillator();
    const clickGain = ctx.createGain();
    click.type = 'square';
    click.frequency.setValueAtTime(base * 7.5, at);
    clickGain.gain.setValueAtTime(peak * 0.22, at);
    clickGain.gain.exponentialRampToValueAtTime(0.0001, at + 0.02);
    click.connect(clickGain);
    clickGain.connect(bus);

    oscillator.start(at);
    oscillator.stop(at + dur + 0.03);
    sub.start(at);
    sub.stop(at + dur);
    click.start(at);
    click.stop(at + 0.03);
  }

  /**
   * Шина голоса телевизора: сухой сигнал плюс эхо. Голос уходит в задержку на
   * 130 мс, возвращается через глухой фильтр и подмешивается тихо — так речь
   * звучит в пустом помещении. Петля с обратной связью маленькая (0.34), чтобы
   * хвост не разрастался в гул.
   */
  private ensureTvChain(ctx: AudioContext): GainNode {
    if (this.tvBus) return this.tvBus;
    const bus = ctx.createGain();
    bus.gain.value = 1;

    const dry = ctx.createGain();
    dry.gain.value = 0.85;
    dry.connect(ctx.destination);
    bus.connect(dry);

    const send = ctx.createGain();
    send.gain.value = 0.5;
    const delay = ctx.createDelay(1);
    delay.delayTime.value = 0.13;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 620;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.34;
    const wet = ctx.createGain();
    wet.gain.value = 0.45;

    bus.connect(send);
    send.connect(delay);
    delay.connect(damp);
    damp.connect(feedback);
    feedback.connect(delay);
    damp.connect(wet);
    wet.connect(ctx.destination);

    this.tvBus = bus;
    this.tvEcho = [dry, send, delay, damp, feedback, wet];
    return bus;
  }

  /** Ленивый AudioContext: браузер разрешает его только после жеста входа. */
  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return this.ctx;
    }
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      const ctx = new Ctor();
      this.ctx = ctx;
      // Шина с эхом собирается один раз на контекст.
      this.ensureTvChain(ctx);
      return ctx;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ internals

  private allTracks(): Track[] {
    return [...(this.ambient ? [this.ambient] : []), ...this.move, ...(this.wall ? [this.wall] : [])];
  }

  private shot(track: Track): void {
    try {
      track.el.currentTime = 0;
    } catch {
      /* ещё не загрузился — play всё равно попробует */
    }
    void track.el.play().catch(() => {
      /* автоплей заблокирован до жеста — тогда просто тишина */
    });
  }

  private playAmbient(): void {
    const ambient = this.ambient;
    if (!ambient || !this.wantAmbient) return;
    ambient.el.volume = 0;
    void ambient.el
      .play()
      .then(() => this.fadeIn(ambient))
      .catch(() => this.bindUnlock());
  }

  /** Ретрайм фон на первом же жесте: браузеры не пускают звук до клика. */
  private bindUnlock(): void {
    if (this.unlockHandler || typeof window === 'undefined') return;
    const handler = () => {
      this.unbindUnlock();
      this.playAmbient();
    };
    this.unlockHandler = handler;
    window.addEventListener('pointerdown', handler, { once: true });
    window.addEventListener('keydown', handler, { once: true });
  }

  private unbindUnlock(): void {
    const handler = this.unlockHandler;
    if (!handler || typeof window === 'undefined') return;
    window.removeEventListener('pointerdown', handler);
    window.removeEventListener('keydown', handler);
    this.unlockHandler = null;
  }

  private fadeIn(track: Track): void {
    this.clearFade();
    const startedAt = Date.now();
    this.fadeTimer = setInterval(() => {
      const k = Math.min(1, (Date.now() - startedAt) / FADE_IN_MS);
      track.el.volume = MUSIC_VOLUME * k;
      if (k >= 1) this.clearFade();
    }, FADE_STEP_MS);
  }

  /** Тихий выход: убавляем и только потом ставим на паузу. */
  fadeOutAndStop(): void {
    this.wantAmbient = false;
    this.unbindUnlock();
    // Синтез живёт в своём контексте — закрываем его вместе с комнатой.
    const voiceCtx = this.ctx;
    this.ctx = null;
    this.tvBus = null;
    this.tvEcho = [];
    if (voiceCtx) {
      window.setTimeout(() => {
        void voiceCtx.close().catch(() => {
          /* контекст мог уже закрыться */
        });
      }, FADE_OUT_MS + 80);
    }

    const ambient = this.ambient;
    if (!ambient) return;
    this.clearFade();
    const from = ambient.el.volume;
    const startedAt = Date.now();
    this.fadeTimer = setInterval(() => {
      const k = Math.min(1, (Date.now() - startedAt) / FADE_OUT_MS);
      try {
        ambient.el.volume = from * (1 - k);
        if (k >= 1) {
          this.clearFade();
          ambient.el.pause();
        }
      } catch {
        this.clearFade();
      }
    }, FADE_STEP_MS);
  }

  private clearFade(): void {
    if (this.fadeTimer !== null) {
      clearInterval(this.fadeTimer);
      this.fadeTimer = null;
    }
  }
}
