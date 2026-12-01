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

const REPO = 'Kin939/Fraith-system';

/** Фон намеренно тихий: он подложка, а не музыка. */
const MUSIC_VOLUME = 0.16;
const MOVE_VOLUME = 0.45;
const WALL_VOLUME = 0.7;
/** Плавный вход фона, чтобы не щёлкнуло на старте. */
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
  el.preload = 'auto';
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
