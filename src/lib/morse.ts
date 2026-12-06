/**
 * Азбука Морзе для радио во второй комнате.
 *
 * Модуль общий для клиента и воркера: сервер считает, сколько длится передача
 * (и когда радио снова можно включить), а клиент по тем же формулам мигает
 * лампочкой и рисует волны на экранчике. Иначе тайминги разъехались бы на
 * доли секунды и мигание перестало бы совпадать со «звуком эфира».
 *
 *Русская таблица — та же, что в отечественной радиосвязи: у каждой буквы свой
 * код, у «ё» — как у «е», у знаков препинания — стандартные международные.
 */

/*
 * Текст передачи в открытом виде здесь не лежит: он хранится числами, каждый
 * символ завёрнут своим ключом. Так его нельзя вычитать в исходниках страницы —
 * а расшифровка в рантайме нужна, чтобы считать ленту Морзе и звук.
 *
 * Открытый вид — в `workers/secrets.ts` (файл попадает только в воркер, к
 * игрокам он не уезжает). Скрипт `scripts/morse-secret.mjs` показывает текст и
 * пересобирает эти числа, если мастер решит его поменять.
 */
const RADIO_TEXT_WORDS: number[] = [
  32275, 39168, 48204, 53945, 61867, 4253, 14327, 22148, 29061, 37048, 43967, 51763,
  59738, 2152, 11107, 20084, 28014, 34864, 41652, 49618, 57499, 2040, 9859, 17894,
  25769, 32680, 39494, 47392, 55319, 64356, 7798, 15712, 23635, 29493, 37282, 45286,
  55180, 63104, 5523, 12474, 19377, 27189, 35167, 44150, 52996, 60940, 2307, 11345,
  17219, 25035, 33000, 42895, 50943, 57740, 1240, 7112, 14888, 22864, 30739, 40711,
  48754, 56674, 64547, 5922, 12720, 20692, 30708, 38538, 46490, 53426, 61355, 2649,
  10589, 18460, 28421, 36361, 44309, 51246, 59171, 461, 8415, 18406, 26255, 34197,
  42206, 48052, 55866, 63784, 6249,
];
const RADIO_TEXT_KEY = 0x7a31;

/** Текст передачи: собирается из чисел на месте и запоминается. */
let decodedRadioText: string | null = null;
export function radioText(): string {
  if (decodedRadioText !== null) return decodedRadioText;
  let text = '';
  for (let index = 0; index < RADIO_TEXT_WORDS.length; index += 1) {
    const key = (RADIO_TEXT_KEY + index * 7919) & 0xffff;
    text += String.fromCharCode(RADIO_TEXT_WORDS[index] ^ key);
  }
  decodedRadioText = text;
  return text;
}

/** Коды букв. Точка = `.`, тире = `-`. */
const MORSE: Record<string, string> = {
  а: '.-',
  б: '-...',
  в: '.--',
  г: '--.',
  д: '-..',
  е: '.',
  ё: '.',
  ж: '...-',
  з: '--..',
  и: '..',
  й: '.---',
  к: '-.-',
  л: '.-..',
  м: '--',
  н: '-.',
  о: '---',
  п: '.--.',
  р: '.-.',
  с: '...',
  т: '-',
  у: '..-',
  ф: '..-.',
  х: '....',
  ц: '-.-.',
  ч: '---.',
  ш: '----',
  щ: '--.-',
  ъ: '--.--',
  ы: '-.--',
  ь: '-..-',
  э: '..-..',
  ю: '..--',
  я: '.-.-',
  '.': '.-.-.-',
  ',': '--..--',
  ':': '---...',
  ';': '-.-.-.',
  '?': '..--..',
  '!': '--..--',
  '-': '-....-',
  '(': '-.--.',
  ')': '-.--.-',
  '"': '.-..-.',
  '/': '-..-.',
  "'": '.----.',
};

/**
 * Длина одного «тика» в миллисекундах. 48 мс — спокойная, но живая передача:
 * вся строка укладывается примерно в сорок секунд, и лампочка успевает
 * прочитаться глазом, а не слиться в сплошное свечение.
 */
export const GAME_MORSE_UNIT_MS = 48;

/** Короткий сигнал — точка, длинный — тире. */
export type MorseTone = 'dot' | 'dash';

export interface MorseSignal {
  tone: MorseTone;
  /** Начало сигнала относительно начала передачи, мс. */
  at: number;
  /** Длительность сигнала, мс. */
  dur: number;
}

/**
 * Полная лента передачи: только включения лампочки, паузы считаются по
 * разнице между ними. Так клиенту достаточно найти последний сигнал, начало
 * которого уже прошло, — без разбора строки на каждом кадре.
 */
export function morseSignals(text: string, unit = GAME_MORSE_UNIT_MS): MorseSignal[] {
  const signals: MorseSignal[] = [];
  let cursor = 0;
  let first = true;

  for (const rawChar of text) {
    const char = rawChar.toLowerCase();

    if (char === ' ') {
      // Между словами — семь тиков, но перед первым сигналом паузы нет.
      if (!first) cursor += 7 * unit;
      continue;
    }

    const code = MORSE[char];
    if (!code) continue;

    // Между буквами — три тика.
    if (!first) cursor += 3 * unit;
    first = false;

    for (let index = 0; index < code.length; index += 1) {
      const tone: MorseTone = code[index] === '-' ? 'dash' : 'dot';
      const dur = (tone === 'dash' ? 3 : 1) * unit;
      signals.push({ tone, at: cursor, dur });
      cursor += dur;
      // Внутри буквы между знаками — один тик.
      if (index < code.length - 1) cursor += unit;
    }
  }

  return signals;
}

let cachedText = '';
let cachedSignals: MorseSignal[] = [];
let cachedDuration = 0;

/** Лента передачи для текста радио — считается один раз и живёт в кэше. */
export function radioSignals(): MorseSignal[] {
  const text = radioText();
  if (cachedText !== text) {
    cachedText = text;
    cachedSignals = morseSignals(text);
    const last = cachedSignals[cachedSignals.length - 1];
    cachedDuration = last ? last.at + last.dur : 0;
  }
  return cachedSignals;
}

/**
 * Сколько длится передача целиком, мс. Плюс короткий «хвост» тишины, чтобы
 * радио не гасло ровно на последнем тире — так передача читается как
 * законченная, а не оборванная.
 */
export function radioTransmissionMs(): number {
  radioSignals();
  return cachedDuration + GAME_MORSE_UNIT_MS * 6;
}

/**
 * Горит ли лампочка в этот момент передачи. `elapsed` — сколько прошло с
 * начала, мс. Двоичный поиск по ленте: сигналов сотни, а зовут эту функцию
 * каждый кадр.
 */
export function morseLampOn(elapsed: number): boolean {
  if (elapsed <= 0) return false;
  const signals = radioSignals();
  let low = 0;
  let high = signals.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (signals[mid].at <= elapsed) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (found < 0) return false;
  const signal = signals[found];
  return elapsed < signal.at + signal.dur;
}

/**
 * Текущий сигнал передачи (точка или тире) — по нему клиент выбирает звук:
 * точка звонче и короче, тире ниже и тянется.
 */
export function morseToneAt(elapsed: number): MorseTone | null {
  if (elapsed <= 0) return null;
  const signals = radioSignals();
  for (let index = signals.length - 1; index >= 0; index -= 1) {
    const signal = signals[index];
    if (signal.at > elapsed) continue;
    return elapsed < signal.at + signal.dur ? signal.tone : null;
  }
  return null;
}

/** Сколько сигналов передано к этому моменту — для «звук один раз на сигнал». */
export function morseSignalIndexAt(elapsed: number): number {
  if (elapsed <= 0) return 0;
  const signals = radioSignals();
  let count = 0;
  for (const signal of signals) {
    if (signal.at > elapsed) break;
    count += 1;
  }
  return count;
}

/* ------------------------------------------------------------- поиск волны */

/** Сколько каналов на шкале радио: десять невидимых отрезков. */
export const GAME_RADIO_CHANNELS = 10;

/** Через сколько сигнал перескакивает на другой канал, мс. */
export const GAME_RADIO_SIGNAL_MS = 10_000;

/**
 * Где сейчас «живая» частота и какое число она показывает.
 *
 * Считается из опорного времени (`epoch` — момент, когда кто-то сел за радио)
 * и текущих часов, поэтому и сервер, и все клиенты получают одно и то же без
 * единого таймера: сигнал сам перескакивает каждые десять секунд. Число на
 * канале — приманка, отвлекающая от морзянки, поэтому оно случайное от 1 до 99.
 */
export function radioSignalAt(
  epoch: number,
  now: number
): { index: number; channel: number; value: number; untilAt: number } {
  const period = GAME_RADIO_SIGNAL_MS;
  const index = epoch > 0 ? Math.max(0, Math.floor((now - epoch) / period)) : 0;
  const untilAt = epoch > 0 ? epoch + (index + 1) * period : 0;
  return {
    index,
    channel: hashUnit(epoch, index * 2 + 1) % GAME_RADIO_CHANNELS,
    value: 1 + (hashUnit(epoch, index * 2 + 2) % 99),
    untilAt,
  };
}

/**
 * Состояние экранчика радио: что показать в этот тик.
 *
 * Живая частота — показываем её число. Сигнал ушёл на другой канал — экранчик
 * гаснет **со старым** значением, а не с новым: раньше число перерисовывалось
 * сразу, а гасло плавно, и на смене канала игрок на полсекунды видел ЧУЖОЕ
 * число, которое ещё не нашёл. Так что «последнее найденное» запоминается.
 */
export interface RadioScreen {
  /** Настроен ли игрок на живую частоту. */
  tuned: boolean;
  /** Что написано на экранчике; `null` — ещё ничего не найдено. */
  shown: number | null;
}

export function stepRadioScreen(
  previous: number | null,
  signal: { channel: number; value: number },
  channel: number
): RadioScreen {
  const tuned = signal.channel === channel;
  return { tuned, shown: tuned ? signal.value : previous };
}

/**
 * Детерминированное «случайное» число из двух целых: одна и та же пара всегда
 * даёт одно и то же, поэтому сигнал не «дёргается» при перерисовке.
 */
function hashUnit(a: number, b: number): number {
  let h = (Math.floor(a) ^ 0x9e3779b9) >>> 0;
  h = (Math.imul(h ^ Math.floor(b), 0x85ebca6b) >>> 0) ^ (h >>> 13);
  h = Math.imul(h ^ (h >>> 16), 0xc2b2ae35) >>> 0;
  return h >>> 0;
}
