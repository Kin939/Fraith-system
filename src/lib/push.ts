/**
 * Web Push: общие типы и константы для браузера и воркера.
 *
 * Модуль намеренно не зависит от DOM и от Cloudflare-биндингов: его импортируют
 * и `src/lib/pushClient.ts` (браузер), и `src/lib/webpush.ts` (Worker),
 * и e2e-скрипты.
 */

/** JSON-вид PushSubscription (то, что отдаёт `subscription.toJSON()`). */
export interface PushSubscriptionJson {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface PushPreferences {
  webPushEnabled: boolean;
  mentionNotifications: boolean;
  turnNotifications: boolean;
  questNotifications: boolean;
}

/**
 * Значения по умолчанию: всё включено. Пользователю не нужно ничего
 * настраивать — подписка сразу начинает приносить уведомления.
 */
export const DEFAULT_PUSH_PREFERENCES: PushPreferences = {
  webPushEnabled: true,
  mentionNotifications: true,
  turnNotifications: true,
  questNotifications: true,
};

/** Канал уведомления → поле тумблера в notification_preferences. */
export type PushChannel = 'mention' | 'turn' | 'quest';

/** Статус для панели настроек и для синхронизации при монтировании. */
export interface PushStatus {
  /** Публичный VAPID-ключ. `null` — на сервере не настроен (push выключен). */
  publicKey: string | null;
  /** Есть ли у текущего пользователя хотя бы одна подписка в D1. */
  subscribed: boolean;
  /** Сколько устройств подписано. */
  devices: number;
  /** Endpoint-ы подписок этого пользователя — для синхронизации с браузером. */
  endpoints?: string[];
  preferences: PushPreferences;
  /** Непрочитанные упоминания — для красной точки на колокольчике. */
  unreadMentions: number;
}

/** Payload, который service worker показывает через showNotification. */
export interface PushPayload {
  title: string;
  body: string;
  /** Куда перейти по клику (внутренний путь приложения). */
  url?: string;
  /** Схлопывание: уведомления с одинаковым tag заменяют друг друга. */
  tag?: string;
  icon?: string;
  badge?: string;
  /** Служебные данные (тип уведомления, id сообщения и т.п.). */
  data?: Record<string, unknown>;
}

export const PUSH_ICON = '/icon-192.png';
export const PUSH_BADGE = '/badge-72.png';

/** Максимальная длина тела уведомления (системный тост не умеет длинно). */
export const PUSH_BODY_LIMIT = 120;

/**
 * Ссылка на сообщение мессенджера. Роутера в приложении нет, поэтому
 * используем query-параметры + hash: приложение при старте открывает вкладку
 * «Мессенджер» и прокручивает к сообщению (`src/lib/deepLink.ts`).
 */
export function buildChatMessageUrl(messageId: number): string {
  return `/?tab=chat&message=${messageId}#message-${messageId}`;
}

/** Проверка формы подписки, пришедшей с клиента (или из sw.js). */
export function isPushSubscriptionJson(value: unknown): value is PushSubscriptionJson {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Record<string, unknown>;
  if (typeof raw.endpoint !== 'string' || raw.endpoint.length < 8) return false;
  const keys = raw.keys;
  if (!keys || typeof keys !== 'object') return false;
  const { p256dh, auth } = keys as Record<string, unknown>;
  return typeof p256dh === 'string' && p256dh.length >= 16 && typeof auth === 'string' && auth.length >= 8;
}

/** Короткая выжимка сообщения для тела push. */
export function pushBodyExcerpt(content: string, limit = PUSH_BODY_LIMIT): string {
  const flat = (content ?? '').replace(/\s+/g, ' ').trim();
  if (!flat) return 'Новое сообщение в чате';
  if (flat.length <= limit) return flat;
  return `${flat.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}
