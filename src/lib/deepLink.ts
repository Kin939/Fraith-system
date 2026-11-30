/**
 * Переход по ссылке из уведомления.
 *
 * В приложении нет роутера: вкладка — это состояние zustand. Поэтому ссылка из
 * push имеет вид `/?tab=chat&message=<id>#message-<id>` — её понимает и «холодный»
 * запуск, и уже открытая вкладка (service worker присылает `push:navigate`).
 */

export interface ChatDeepLink {
  /** Id сообщения, к которому нужно прокрутить. */
  messageId: number | null;
  /** Нужно ли открыть вкладку мессенджера. */
  openChat: boolean;
}

const MESSAGE_HASH = /^#?message-(\d+)$/;

function parseMessageId(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

/** Разбор внутренней ссылки (query + hash). Возвращает `null`, если это не deep link. */
export function parseChatDeepLink(href: string): ChatDeepLink | null {
  let url: URL;
  try {
    url = new URL(href, typeof window !== 'undefined' ? window.location.origin : 'https://local');
  } catch {
    return null;
  }

  if (url.origin !== (typeof window !== 'undefined' ? window.location.origin : url.origin)) {
    return null;
  }

  const hashMatch = url.hash.match(MESSAGE_HASH);
  const messageId = parseMessageId(url.searchParams.get('message') ?? (hashMatch ? hashMatch[1] : null));
  const openChat = url.searchParams.get('tab') === 'chat' || Boolean(hashMatch) || messageId !== null;

  if (!openChat) return null;
  return { messageId, openChat };
}

/** Разбор текущего адреса страницы. */
export function readChatDeepLink(): ChatDeepLink | null {
  if (typeof window === 'undefined') return null;
  return parseChatDeepLink(window.location.href);
}

/** Убираем параметры из адресной строки, чтобы ссылка не срабатывала повторно. */
export function clearChatDeepLink(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  const hadQuery = url.searchParams.has('message') || url.searchParams.has('tab');
  const hadHash = MESSAGE_HASH.test(url.hash);
  if (!hadQuery && !hadHash) return;
  url.searchParams.delete('message');
  url.searchParams.delete('tab');
  if (hadHash) url.hash = '';
  const cleaned = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(window.history.state, '', cleaned || '/');
}
