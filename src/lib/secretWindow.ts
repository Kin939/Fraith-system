/**
 * «Секретное окно» индикатора связи.
 *
 * Окно длится 5 секунд, но наступает не по расписанию: промежуток между окнами
 * случайный — от 30 до 60 секунд. Расписание при этом детерминированное, чтобы
 * у всех участников окно совпадало и его можно было проверить тестом: начало
 * окна с номером `k` — это `45·k + дрожь(k)`, где дрожь лежит в пределах ±7.5 с.
 * Тогда разница между соседними окнами — `45 с + (дрожь(k+1) − дрожь(k))` —
 * всегда попадает в 30…60 с, а сам номер окна ищется за пару шагов от догадки
 * `t / 45 с`, без перебора и без состояния.
 */

/** Сколько длится окно. */
export const SECRET_WINDOW_MS = 5_000;
/** Средний промежуток между окнами. */
const SECRET_STEP_MS = 45_000;
/** Полный разброс дрожи: половина уходит в плюс, половина в минус. */
const SECRET_JITTER_MS = 15_000;

/** Границы промежутка между окнами — по ним же проверяют тесты. */
export const SECRET_GAP_MIN_MS = SECRET_STEP_MS - SECRET_JITTER_MS;
export const SECRET_GAP_MAX_MS = SECRET_STEP_MS + SECRET_JITTER_MS;

/** Детерминированный шум [0, 1) от целого: одинаковый на любом устройстве. */
function hash01(index: number): number {
  let x = (index | 0) ^ 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  return ((x ^ (x >>> 15)) >>> 0) / 4_294_967_296;
}

/** Начало окна с номером `index`, мс от эпохи. */
export function secretWindowAt(index: number): number {
  return SECRET_STEP_MS * index + (hash01(index) - 0.5) * SECRET_JITTER_MS;
}

/** Номер последнего окна, начавшегося не позже `now`. */
function windowIndexBefore(now: number): number {
  // Соседние окна расходятся не больше чем на минуту, поэтому ±2 от догадки
  // достаточно при любом разбросе дрожи.
  const guess = Math.round(now / SECRET_STEP_MS);
  let found = guess - 2;
  for (let index = guess - 2; index <= guess + 2; index += 1) {
    if (secretWindowAt(index) <= now) found = index;
  }
  return found;
}

/** Идёт ли белый шум прямо сейчас. */
export function isSecretWindow(now: number = Date.now()): boolean {
  const start = secretWindowAt(windowIndexBefore(now));
  return now - start < SECRET_WINDOW_MS;
}

/** Через сколько миллисекунд начнётся следующее окно (0 — окно идёт сейчас). */
export function msUntilSecretWindow(now: number = Date.now()): number {
  if (isSecretWindow(now)) return 0;
  const next = windowIndexBefore(now) + 1;
  return Math.max(0, secretWindowAt(next) - now);
}
