import { useEffect } from 'react';
import { BUILD_SHA } from './buildInfo';

/**
 * Минимальная RUM-телеметрия портала.
 *
 * Зачем: «лагает» — это не метрика. Пока нет чисел, любые правки производительности
 * делаются вслепую. Здесь только то, что реально отвечает на вопрос «фризит или
 * тормозит сеть»: долгие задачи главного потока, Core Web Vitals, FPS игрового
 * полотна и RTT игрового сокета.
 *
 * Ничего не тянет из сети при загрузке, не блокирует рендер и не шлёт лишнего:
 * буфер уходит одним `sendBeacon` раз в 15 секунд и на уход со страницы.
 */

export interface PerfSample {
  /** Имя метрики: `longtask`, `lcp`, `inp`, `cls`, `fps`, `slowframes`, `ws-rtt`, `step-ms`. */
  name: string;
  /** Значение в миллисекундах; `cls` — в тысячных, чтобы всё было целым числом. */
  value: number;
}

const ENDPOINT = '/api/perf';
const FLUSH_INTERVAL_MS = 15_000;
const MAX_BUFFER = 240;
const MAX_VALUE = 120_000;

let buffer: PerfSample[] = [];
let installed = false;
let flushTimer: ReturnType<typeof setInterval> | null = null;

/** Положить метрику в буфер. Дешёвая операция: её можно звать из кадра. */
export function reportPerf(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) return;
  if (buffer.length >= MAX_BUFFER) buffer.shift();
  buffer.push({ name, value: Math.min(MAX_VALUE, Math.round(value)) });
}

/** Отправить накопленное. Ошибки (в том числе офлайн) гасим: телеметрия не важнее игры. */
export function flushPerf(): void {
  if (buffer.length === 0) return;
  const samples = buffer;
  buffer = [];
  const body = JSON.stringify({
    s: samples,
    path: typeof location !== 'undefined' ? location.pathname : '',
    sha: BUILD_SHA,
  });
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }));
      return;
    }
    void fetch(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'content-type': 'application/json' } }).catch(
      () => undefined
    );
  } catch {
    /* приватный режим, запрет на beacon — молча живём дальше */
  }
}

interface LayoutShiftEntry extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
}

interface EventTimingEntry extends PerformanceEntry {
  interactionId?: number;
}

/** Подписка на метрику, если браузер её поддерживает. */
function observe(type: string, handler: (entries: PerformanceEntry[]) => void, init: Record<string, unknown> = {}): void {
  try {
    const observer = new PerformanceObserver((list) => handler(list.getEntries()));
    observer.observe({ type, buffered: true, ...init } as PerformanceObserverInit);
  } catch {
    /* Safari и старые движки — просто нет этой метрики */
  }
}

/**
 * Включить сбор. Вызывается один раз при старте приложения.
 */
export function installPerf(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  // Долгие задачи: главный признак «фризов интерфейса». Именно они превращают
  // 60 fps в дёрганое слайд-шоу.
  observe('longtask', (entries) => {
    for (const entry of entries) reportPerf('longtask', entry.duration);
  });

  observe('largest-contentful-paint', (entries) => {
    const last = entries[entries.length - 1];
    if (last) reportPerf('lcp', last.startTime);
  });

  observe('layout-shift', (entries) => {
    let cls = 0;
    for (const entry of entries as LayoutShiftEntry[]) {
      if (!entry.hadRecentInput) cls += entry.value;
    }
    if (cls > 0) reportPerf('cls', cls * 1000);
  });

  observe(
    'event',
    (entries) => {
      let worst = 0;
      for (const entry of entries as EventTimingEntry[]) {
        if (entry.interactionId) worst = Math.max(worst, entry.duration);
      }
      if (worst > 0) reportPerf('inp', worst);
    },
    { durationThreshold: 104 }
  );

  // FCP/TTFB — разовые метрики загрузки, их удобно видеть рядом с LCP.
  try {
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    if (navigation) {
      reportPerf('ttfb', navigation.responseStart);
      reportPerf('dom-ready', navigation.domContentLoadedEventEnd);
    }
    const paint = performance.getEntriesByType('paint');
    for (const entry of paint) reportPerf(entry.name === 'first-contentful-paint' ? 'fcp' : 'fp', entry.startTime);
  } catch {
    /* нет Navigation Timing — не беда */
  }

  flushTimer = setInterval(flushPerf, FLUSH_INTERVAL_MS);
  // Уход со страницы — последний шанс всё отдать.
  window.addEventListener('pagehide', flushPerf);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPerf();
  });
}

/** Выключить сбор (для тестов и для страниц, которым он не нужен). */
export function teardownPerf(): void {
  if (flushTimer) clearInterval(flushTimer);
  flushTimer = null;
  flushPerf();
  installed = false;
}

/**
 * FPS-зонд для игрового экрана: раз в полсекунды кладёт в буфер фактический FPS
 * и число «пропущенных» кадров (> 33 мс). Живёт только пока смонтирован экран.
 */
export function useFpsProbe(enabled: boolean): void {
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    let frames = 0;
    let slowFrames = 0;
    let startedAt = performance.now();
    let lastFrame = startedAt;
    let raf = 0;

    const tick = (now: number) => {
      frames += 1;
      // Кадр длиннее 33 мс — это уже «дёрнулось», а не просто 60 fps.
      if (now - lastFrame > 33) slowFrames += 1;
      lastFrame = now;
      const elapsed = now - startedAt;
      if (elapsed >= 500) {
        reportPerf('fps', (frames * 1000) / elapsed);
        if (slowFrames > 0) reportPerf('slowframes', slowFrames);
        frames = 0;
        slowFrames = 0;
        startedAt = now;
      }
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      // Уходя с экрана, отдаём хвост: иначе последние полсекунды потеряются.
      flushPerf();
    };
  }, [enabled]);
}
