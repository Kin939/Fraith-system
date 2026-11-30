/**
 * Клиентская обёртка над PushManager + запросы к /api/push/*.
 *
 * Никакой бизнес-логики интерфейса: только браузерные API и сеть. Всё, что
 * связано с состоянием панели, живёт в `usePushNotifications`.
 */
import { apiFetch } from './api';
import type { PushPreferences, PushStatus, PushSubscriptionJson } from './push';

export type PushPermissionState = 'default' | 'granted' | 'denied' | 'unsupported';

export const SERVICE_WORKER_URL = '/sw.js';

/** Кэш публичного ключа на время жизни страницы. */
let cachedPublicKey: string | null = null;

/** Поддерживает ли браузер всё необходимое (secure context + Push API). */
export function isPushSupported(): boolean {
  if (typeof window === 'undefined') return false;
  if (!('serviceWorker' in navigator)) return false;
  if (typeof window.Notification === 'undefined') return false;
  if (!('PushManager' in window)) return false;
  // На http:// (кроме localhost) Push API недоступен.
  return typeof window.isSecureContext === 'boolean' ? window.isSecureContext : true;
}

export function getPermissionState(): PushPermissionState {
  if (!isPushSupported()) return 'unsupported';
  switch (Notification.permission) {
    case 'granted':
      return 'granted';
    case 'denied':
      return 'denied';
    default:
      return 'default';
  }
}

/** base64url → Uint8Array: формат applicationServerKey. */
export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) {
    output[index] = raw.charCodeAt(index);
  }
  return output;
}

/** Регистрация /sw.js (идемпотентно). */
export async function ensureServiceWorker(): Promise<ServiceWorkerRegistration> {
  const existing = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_URL);
  if (existing) return existing;
  return navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: '/' });
}

/** Активная регистрация: уже установленная или дождаться готовности (до 1,5 с). */
async function getActiveRegistration(): Promise<ServiceWorkerRegistration | null> {
  try {
    const existing = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_URL);
    if (existing) return existing;
  } catch {
    return null;
  }
  // Регистрации ещё нет (или она в процессе активации) — ждём `ready`,
  // но не бесконечно: на странице без service worker `ready` не разрешается.
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
  } catch {
    return null;
  }
}

export async function getBrowserSubscription(): Promise<PushSubscription | null> {
  try {
    const registration = await getActiveRegistration();
    if (!registration) return null;
    return await registration.pushManager.getSubscription();
  } catch {
    return null;
  }
}

/** Публичный VAPID-ключ: кэш → сервер (без авторизации). */
export async function getVapidPublicKey(force = false): Promise<string | null> {
  if (!force && cachedPublicKey) return cachedPublicKey;
  try {
    const res = await fetch('/api/push/public-key', { credentials: 'same-origin' });
    if (!res.ok) return null;
    const payload = (await res.json()) as { publicKey?: string | null };
    cachedPublicKey = payload?.publicKey ?? null;
    return cachedPublicKey;
  } catch {
    return null;
  }
}

/** Запрос разрешения у пользователя — строго по клику, не при загрузке. */
export async function requestPermission(): Promise<PushPermissionState> {
  if (!isPushSupported()) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  const result = await Notification.requestPermission();
  return result === 'granted' ? 'granted' : result === 'denied' ? 'denied' : 'default';
}

/** Создание подписки в браузере. */
export async function subscribeBrowser(publicKey: string): Promise<PushSubscription> {
  const registration = await ensureServiceWorker();
  await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  if (existing) return existing;
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    // BufferSource: Uint8Array устраивает PushManager, каст нужен из-за
    // обобщённого ArrayBufferLike в свежих типах TypeScript.
    applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as BufferSource,
  });
}

function toSubscriptionJson(subscription: PushSubscription): PushSubscriptionJson {
  const json = subscription.toJSON() as {
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  };
  return {
    endpoint: json.endpoint ?? subscription.endpoint,
    keys: {
      p256dh: json.keys?.p256dh ?? '',
      auth: json.keys?.auth ?? '',
    },
  };
}

export async function apiSubscribe(
  subscription: PushSubscription,
  previousEndpoint?: string
): Promise<PushStatus> {
  return apiFetch<PushStatus>('/api/push/subscribe', {
    method: 'POST',
    body: JSON.stringify({
      subscription: toSubscriptionJson(subscription),
      previousEndpoint: previousEndpoint || undefined,
    }),
  });
}

export async function apiUnsubscribe(endpoint: string): Promise<PushStatus> {
  return apiFetch<PushStatus>('/api/push/unsubscribe', {
    method: 'POST',
    body: JSON.stringify({ endpoint }),
  });
}

export async function fetchPushStatus(): Promise<PushStatus> {
  return apiFetch<PushStatus>('/api/push/status');
}

export async function patchPushPreferences(
  patch: Partial<PushPreferences>
): Promise<PushStatus> {
  return apiFetch<PushStatus>('/api/push/preferences', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function sendTestPush(): Promise<{
  ok: boolean;
  error?: string;
  result?: { sent: number; removed: number; failed: number; skipped: number; reason?: string };
}> {
  return apiFetch('/api/push/test', { method: 'POST', body: JSON.stringify({}) });
}

/**
 * Синхронизация «браузер ↔ D1».
 *
 *  - подписка есть в браузере, но её endpoint неизвестен серверу → отправляем;
 *  - подписки в браузере нет, а сервер считает устройство подписанным — трогать
 *    не можем (это может быть другое устройство), поэтому только отдаём статус.
 */
export async function syncSubscription(
  status: PushStatus,
  options: { allowCreate?: boolean } = {}
): Promise<PushStatus> {
  const browserSubscription = await getBrowserSubscription();
  const knownEndpoints = status.endpoints ?? [];

  if (browserSubscription) {
    if (knownEndpoints.includes(browserSubscription.endpoint)) return status;
    return apiSubscribe(browserSubscription);
  }

  if (!options.allowCreate) return status;
  const publicKey = status.publicKey ?? (await getVapidPublicKey());
  if (!publicKey) return status;
  const created = await subscribeBrowser(publicKey);
  return apiSubscribe(created);
}
