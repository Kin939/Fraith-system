/**
 * «Секретное окно» индикатора связи.
 *
 * Раз в минуту зелёная точка «В сети» на 5 секунд превращается в белый шум.
 * Только в эти 5 секунд игрок может кликнуть по ней и попасть в комнату.
 * Окно привязано к началу минуты, поэтому у всех участников оно совпадает.
 */

export const SECRET_CYCLE_MS = 60_000;
export const SECRET_WINDOW_MS = 5_000;

export function isSecretWindow(now: number = Date.now()): boolean {
  return now % SECRET_CYCLE_MS < SECRET_WINDOW_MS;
}

/** Через сколько миллисекунд начнётся следующее окно. */
export function msUntilSecretWindow(now: number = Date.now()): number {
  const phase = now % SECRET_CYCLE_MS;
  return phase < SECRET_WINDOW_MS ? 0 : SECRET_CYCLE_MS - phase;
}
