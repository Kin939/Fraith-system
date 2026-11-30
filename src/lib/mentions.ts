/**
 * Упоминания через «@» в мессенджере кампании.
 *
 * Модуль намеренно не зависит от DOM: его использует и браузер (подсказки при
 * вводе, подсветка в сообщениях), и воркер (разбор `@Имя` в тексте, запись
 * адресатов в `chat_message_mentions`, адресные события по сокету).
 */

export interface MentionCandidate {
  id: number;
  username: string;
  displayName: string;
}

/** Максимальная длина имени в токене `@…` — защита от жадного разбора. */
const MAX_MENTION_LENGTH = 40;

/** Символы, которые могут стоять сразу после имени и не мешают границе. */
const TRAILING_BOUNDARY = /[^\p{L}\p{N}_.-]/u;

function isBoundaryBefore(text: string, index: number): boolean {
  if (index <= 0) return true;
  return !/[\p{L}\p{N}_]/u.test(text[index - 1]);
}

function isBoundaryAfter(text: string, endIndex: number): boolean {
  if (endIndex >= text.length) return true;
  return TRAILING_BOUNDARY.test(text[endIndex]);
}

/** Имена/логины, по которым можно пингануть, от длинных к коротким. */
function mentionTokens(candidates: MentionCandidate[]): Array<{ token: string; userId: number }> {
  const tokens: Array<{ token: string; userId: number }> = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    for (const raw of [candidate.displayName, candidate.username]) {
      const token = (raw ?? '').trim();
      if (!token || token.includes('@') || token.length > MAX_MENTION_LENGTH) continue;
      const key = token.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tokens.push({ token, userId: candidate.id });
    }
  }
  return tokens.sort((a, b) => b.token.length - a.token.length);
}

/**
 * Возвращает id пользователей, которых упомянули в тексте.
 * `explicitIds` — то, что пришло из подсказки при вводе (приоритетнее разбора).
 */
export function resolveMentionUserIds(
  content: string,
  candidates: MentionCandidate[],
  explicitIds: number[] = []
): number[] {
  const known = new Set(candidates.map((candidate) => candidate.id));
  const result: number[] = [];
  const push = (id: number) => {
    if (!known.has(id) || result.includes(id)) return;
    result.push(id);
  };

  for (const id of explicitIds) {
    if (Number.isFinite(id)) push(Math.trunc(id));
  }

  if (!content || !content.includes('@')) return result;

  const tokens = mentionTokens(candidates);
  if (tokens.length === 0) return result;

  for (let index = 0; index < content.length; index += 1) {
    if (content[index] !== '@') continue;
    if (!isBoundaryBefore(content, index)) continue;

    const rest = content.slice(index + 1, index + 1 + MAX_MENTION_LENGTH);
    const lowerRest = rest.toLowerCase();
    for (const { token, userId } of tokens) {
      const lowerToken = token.toLowerCase();
      if (!lowerRest.startsWith(lowerToken)) continue;
      if (!isBoundaryAfter(content, index + 1 + token.length)) continue;
      push(userId);
      break;
    }
  }

  return result;
}

export interface MentionQuery {
  /** Индекс символа «@» в тексте. */
  start: number;
  /** Индекс курсора (конец запроса). */
  end: number;
  /** То, что набрано после «@». */
  query: string;
}

/**
 * Если курсор стоит сразу после «@запрос» — возвращает этот запрос,
 * чтобы показать список участников. Иначе `null`.
 */
export function findMentionQuery(text: string, caret: number): MentionQuery | null {
  if (!Number.isFinite(caret) || caret <= 0) return null;
  const safeCaret = Math.min(caret, text.length);
  const start = text.lastIndexOf('@', safeCaret - 1);
  if (start < 0) return null;
  if (!isBoundaryBefore(text, start)) return null;

  const query = text.slice(start + 1, safeCaret);
  // Перенос строки, второй «@» или слишком длинный хвост — это уже не упоминание.
  if (query.length > MAX_MENTION_LENGTH) return null;
  if (query.includes('@') || /[\r\n]/.test(query)) return null;

  return { start, end: safeCaret, query };
}

/**
 * Уже выбранное упоминание? Если после «@» стоит полное имя из списка и за ним
 * разделитель — подсказку показывать не нужно (иначе она всплывала бы снова при
 * наборе следующего слова).
 */
export function isMentionCommitted(
  text: string,
  start: number,
  candidates: MentionCandidate[]
): boolean {
  for (const candidate of candidates) {
    for (const raw of [candidate.displayName, candidate.username]) {
      const token = (raw ?? '').trim();
      if (!token) continue;
      const full = `@${token}`;
      if (!text.startsWith(full, start)) continue;
      const after = text[start + full.length] ?? '';
      if (after === '') continue;
      if (!/[\p{L}\p{N}_.-]/u.test(after)) return true;
    }
  }
  return false;
}

/** Подходящие под запрос участники: сначала совпадения с начала имени. */
export function filterMentionCandidates<T extends MentionCandidate>(
  query: string,
  candidates: T[],
  excludeUserId?: number | null
): T[] {
  const needle = query.trim().toLowerCase();
  const pool = candidates.filter((candidate) => candidate.id !== excludeUserId);
  if (!needle) return pool;
  const startsWith = pool.filter(
    (candidate) =>
      candidate.displayName.toLowerCase().startsWith(needle) ||
      candidate.username.toLowerCase().startsWith(needle)
  );
  const contains = pool.filter(
    (candidate) =>
      !startsWith.includes(candidate) &&
      (candidate.displayName.toLowerCase().includes(needle) ||
        candidate.username.toLowerCase().includes(needle))
  );
  return [...startsWith, ...contains];
}

/** Подставляет выбранного участника вместо «@запрос». */
export function applyMention(
  text: string,
  range: { start: number; end: number },
  displayName: string
): { text: string; caret: number } {
  const before = text.slice(0, range.start);
  const after = text.slice(range.end);
  const token = `@${displayName} `;
  // Не дублируем пробел, если он уже есть после курсора.
  const tail = /^\s/.test(after) ? after.replace(/^\s+/, ' ') : after;
  return { text: `${before}${token}${tail}`, caret: before.length + token.length };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Регулярка для подсветки `@Имя` в готовом сообщении.
 * Собирается из известных имён, поэтому ложных срабатываний почти нет.
 */
export function buildMentionRegex(candidates: MentionCandidate[]): RegExp | null {
  const tokens = mentionTokens(candidates);
  if (tokens.length === 0) return null;

  const alternatives = tokens
    .map(({ token }) => escapeRegExp(token))
    // Кириллица и латиница — регистронезависимо.
    .join('|');

  return new RegExp(`@(?:${alternatives})(?![\\p{L}\\p{N}_.-])`, 'giu');
}

/**
 * «Сырые» упоминания вида `@login` (без пробелов) в тексте.
 *
 * Отличия от `resolveMentionUserIds`: эта функция ничего не знает о
 * пользователях и не пытается сопоставить имя из списка участников. Она нужна
 * как независимый от списка слой: воркер дополнительно резолвит найденные
 * логины напрямую в БД (`resolveUsernamesToIds`), поэтому упоминание сработает
 * даже если участник почему-то не попал в список кандидатов.
 *
 * Правила:
 *  - перед `@` не должно быть буквы, цифры, `_`, `.` или `-`, поэтому
 *    `dm@example.com` адресом почты остаётся и упоминанием не считается;
 *  - допускаются буквы (в т.ч. кириллица), цифры, `_`, `.`, `-`;
 *  - хвостовые точки/дефисы отбрасываются (`@player1.` → `player1`).
 */
export function extractMentions(text: string): string[] {
  if (!text || !text.includes('@')) return [];
  const pattern = /(^|[^\p{L}\p{N}_.-])@([\p{L}\p{N}_.-]{1,40})/gu;
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(pattern)) {
    const raw = (match[2] ?? '').replace(/[.-]+$/u, '');
    if (!raw) continue;
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(raw);
  }
  return found;
}
