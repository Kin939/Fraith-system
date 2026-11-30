/**
 * Отправка Web Push из Cloudflare Worker.
 *
 * Только Web Crypto и fetch — никакого Node.js. Шифрование payload и подпись
 * VAPID делает `@pushforge/builder` (zero-dependency, Web Crypto).
 *
 * Модуль воркерный: `tsconfig.worker.json` подключает его отдельно от браузерного
 * билда (там `@pushforge/builder` не нужен).
 */
import { buildPushHTTPRequest, type PushMessage } from '@pushforge/builder';
import { deletePushSubscriptionById, getNotificationPreferences, listPushSubscriptionsByUserIds } from './db';
import {
  PUSH_BADGE,
  PUSH_ICON,
  type PushChannel,
  type PushPayload,
  type PushSubscriptionJson,
} from './push';

export interface PushEnv {
  DB: D1Database;
  /**
   * Тестовый шов: если задан origin (только в локальном .dev.vars), запрос
   * уходит на него вместо реального push-сервиса — путь и query сохраняются.
   * В продакшене переменная не задана, поведение обычное.
   */
  PUSH_TEST_ENDPOINT_ORIGIN?: string;
  /** JWK приватного VAPID-ключа в виде JSON-строки (wrangler secret). */
  VAPID_PRIVATE_KEY?: string;
  /** Контакт для push-сервисов: `mailto:...` или URL. */
  VAPID_SUBJECT?: string;
  /** Публичный ключ — нужен клиенту; здесь только для проверки конфигурации. */
  VAPID_PUBLIC_KEY?: string;
}

export const DEFAULT_VAPID_SUBJECT = 'mailto:admin@example.com';

/** Канал → поле в notification_preferences. */
const CHANNEL_PREFERENCE: Record<PushChannel, 'mentionNotifications' | 'turnNotifications' | 'questNotifications'> = {
  mention: 'mentionNotifications',
  turn: 'turnNotifications',
  quest: 'questNotifications',
};

export interface NotifyOptions {
  /** Какой тумблер уважать. По умолчанию — упоминания. */
  channel?: PushChannel;
  /** Сколько секунд push-сервис хранит сообщение (по умолчанию 12 часов). */
  ttl?: number;
  /** Подсказка батарее: чат — normal, бой — high. */
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
}

export interface NotifyResult {
  /** Сколько подписок приняли уведомление (201/200). */
  sent: number;
  /** Сколько устаревших подписок удалено (404/410). */
  removed: number;
  /** Ошибки доставки (429, 5xx, сеть). */
  failed: number;
  /** Сколько подписок пропущено из-за настроек. */
  skipped: number;
  /** Почему ничего не ушло (нет ключа, нет подписок) — для логов и /push/test. */
  reason?: string;
}

/** Разбор секрета: JWK приходит JSON-строкой; поддерживаем и объект. */
export function parseVapidPrivateKey(raw?: string | null): JsonWebKey | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;
  try {
    const parsed = text.startsWith('{') ? (JSON.parse(text) as JsonWebKey) : null;
    if (parsed && typeof parsed.d === 'string' && parsed.d.length > 0) return parsed;
  } catch {
    return null;
  }
  return null;
}

export function isPushConfigured(env: PushEnv): boolean {
  return parseVapidPrivateKey(env.VAPID_PRIVATE_KEY) !== null;
}

/** Подмена origin для e2e (см. PUSH_TEST_ENDPOINT_ORIGIN). */
function applyTestEndpoint(endpoint: string, override?: string): string {
  const origin = (override ?? '').trim();
  if (!origin) return endpoint;
  try {
    const target = new URL(endpoint);
    const base = new URL(origin);
    target.protocol = base.protocol;
    target.host = base.host;
    return target.toString();
  } catch {
    return endpoint;
  }
}

function toSubscriptionJson(row: {
  endpoint: string;
  p256dh: string;
  auth: string;
}): PushSubscriptionJson {
  return {
    endpoint: row.endpoint,
    keys: { p256dh: row.p256dh, auth: row.auth },
  };
}

/**
 * Рассылка уведомления списку пользователей.
 *
 * Гарантии:
 *  - уважает `notification_preferences` (нет строки = включено);
 *  - 404/410 от push-сервиса → подписка удаляется из D1;
 *  - 429 → без повторов в этом запросе, только лог;
 *  - сетевые ошибки ловятся, функция не бросает исключений;
 *  - ничего не блокирует: вызывающий код оборачивает её в `ctx.waitUntil`.
 */
export async function notifyUsers(
  env: PushEnv,
  userIds: number[],
  payload: PushPayload,
  options: NotifyOptions = {}
): Promise<NotifyResult> {
  const result: NotifyResult = { sent: 0, removed: 0, failed: 0, skipped: 0 };
  const uniqueUserIds = Array.from(
    new Set(userIds.filter((id) => Number.isFinite(id) && id > 0).map((id) => Math.trunc(id)))
  );
  if (uniqueUserIds.length === 0) {
    return { ...result, reason: 'no-recipients' };
  }

  const privateJWK = parseVapidPrivateKey(env.VAPID_PRIVATE_KEY);
  if (!privateJWK) {
    console.warn('[push] VAPID_PRIVATE_KEY не настроен — уведомление не отправлено');
    return { ...result, reason: 'no-vapid-key' };
  }

  const channel = options.channel ?? 'mention';
  const preferenceKey = CHANNEL_PREFERENCE[channel];

  // 1) Настройки: кого вообще можно будить.
  const allowed: number[] = [];
  for (const userId of uniqueUserIds) {
    try {
      const prefs = await getNotificationPreferences(env.DB, userId);
      if (!prefs.webPushEnabled || !prefs[preferenceKey]) {
        result.skipped += 1;
        continue;
      }
      allowed.push(userId);
    } catch (err) {
      console.error('[push] не удалось прочитать настройки пользователя', userId, err);
      result.failed += 1;
    }
  }
  if (allowed.length === 0) {
    return { ...result, reason: 'muted' };
  }

  // 2) Подписки (может быть несколько устройств на пользователя).
  let subscriptions: Awaited<ReturnType<typeof listPushSubscriptionsByUserIds>> = [];
  try {
    subscriptions = await listPushSubscriptionsByUserIds(env.DB, allowed);
  } catch (err) {
    console.error('[push] не удалось прочитать подписки', err);
    return { ...result, reason: 'db-error' };
  }
  if (subscriptions.length === 0) {
    return { ...result, reason: 'no-subscriptions' };
  }

  const notificationPayload: Record<string, unknown> = {
    title: payload.title,
    body: payload.body,
    icon: payload.icon ?? PUSH_ICON,
    badge: payload.badge ?? PUSH_BADGE,
    data: payload.data ?? {},
  };
  // undefined не сериализуется в Jsonifiable — добавляем поля только при наличии.
  if (payload.url) notificationPayload.url = payload.url;
  if (payload.tag) notificationPayload.tag = payload.tag;

  const message: PushMessage = {
    // Плоский объект строк/чисел — валидный Jsonifiable; каст нужен из-за
    // `Record<string, unknown>` в общем типе payload.
    payload: notificationPayload as unknown as PushMessage['payload'],
    adminContact: env.VAPID_SUBJECT?.trim() || DEFAULT_VAPID_SUBJECT,
    options: {
      ttl: options.ttl ?? 43200,
      urgency: options.urgency ?? 'normal',
    },
  };

  // 3) Отправка: по каждой подписке отдельно, ошибки не роняют остальные.
  await Promise.all(
    subscriptions.map(async (subscription) => {
      try {
        const request = await buildPushHTTPRequest({
          privateJWK,
          subscription: toSubscriptionJson(subscription),
          message,
        });
        const response = await fetch(applyTestEndpoint(request.endpoint, env.PUSH_TEST_ENDPOINT_ORIGIN), {
          method: 'POST',
          headers: request.headers,
          body: request.body,
        });

        if (response.ok) {
          result.sent += 1;
          return;
        }

        if (response.status === 404 || response.status === 410) {
          // Подписка устарела (пользователь отозвал разрешение, переустановил браузер).
          await deletePushSubscriptionById(env.DB, subscription.id);
          result.removed += 1;
          return;
        }

        if (response.status === 429) {
          // Не ретраим в этом запросе: push-сервис просит подождать.
          console.warn('[push] 429 Too Many Requests от push-сервиса', subscription.endpoint.slice(0, 60));
          result.failed += 1;
          return;
        }

        console.warn('[push] push-сервис ответил', response.status);
        result.failed += 1;
      } catch (err) {
        console.error('[push] сетевая ошибка при отправке', err);
        result.failed += 1;
      }
    })
  );

  return result;
}

/**
 * Обёртка «в фоне»: `ctx.waitUntil` есть у Pages Functions и у Durable Objects.
 * Если контекста нет (юнит-вызовы, e2e) — просто ждём промис.
 */
export function notifyUsersInBackground(
  ctx: { waitUntil: (promise: Promise<unknown>) => void } | undefined,
  env: PushEnv,
  userIds: number[],
  payload: PushPayload,
  options: NotifyOptions = {}
): Promise<NotifyResult> {
  const task = notifyUsers(env, userIds, payload, options).catch((err): NotifyResult => {
    console.error('[push] рассылка упала', err);
    return { sent: 0, removed: 0, failed: 1, skipped: 0, reason: 'exception' };
  });
  if (ctx?.waitUntil) {
    ctx.waitUntil(task);
  }
  return task;
}
