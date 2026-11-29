/*
 * Fraith — service worker для Web Push.
 *
 * Ничего не кэширует и не перехватывает fetch: приложение остаётся обычным SPA,
 * а service worker нужен только ради уведомлений (и переподписки при смене
 * ключей браузером).
 */

const PUBLIC_KEY_ENDPOINT = '/api/push/public-key';
const SUBSCRIBE_ENDPOINT = '/api/push/subscribe';
const DEFAULT_ICON = '/icon-192.png';

// Новая версия воркера должна сразу подхватываться, иначе баг в sw.js живёт
// до закрытия всех вкладок.
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

/** base64url → Uint8Array (applicationServerKey). */
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

function safeParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Сообщить открытым вкладкам, что подписка изменилась. */
async function notifyClients(message) {
  const clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of clientList) {
    client.postMessage(message);
  }
}

self.addEventListener('push', (event) => {
  let payload = {};
  if (event.data) {
    payload = safeParse(event.data.text()) || {};
  }

  const title = typeof payload.title === 'string' && payload.title ? payload.title : 'Fraith';
  const url = typeof payload.url === 'string' ? payload.url : '/?tab=chat';

  const options = {
    body: typeof payload.body === 'string' ? payload.body : '',
    icon: typeof payload.icon === 'string' ? payload.icon : DEFAULT_ICON,
    badge: typeof payload.badge === 'string' ? payload.badge : undefined,
    // Один и тот же tag заменяет предыдущее уведомление — чат не спамит.
    tag: typeof payload.tag === 'string' ? payload.tag : undefined,
    renotify: Boolean(payload.tag),
    data: {
      url,
      ...(payload.data && typeof payload.data === 'object' ? payload.data : {}),
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const targetUrl = typeof data.url === 'string' && data.url ? data.url : '/?tab=chat';
  const absoluteUrl = new URL(targetUrl, self.location.origin).href;

  event.waitUntil(
    (async () => {
      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });

      // 1) Уже открытая вкладка приложения — фокусируем её и просим перейти.
      for (const client of clientList) {
        if (new URL(client.url).origin !== self.location.origin) continue;
        try {
          await client.focus();
          client.postMessage({ type: 'push:navigate', url: targetUrl, data });
          return;
        } catch {
          // Не смогли сфокусировать — попробуем следующую вкладку.
        }
      }

      // 2) Ни одной вкладки — открываем новую (одну).
      if (self.clients.openWindow) {
        await self.clients.openWindow(absoluteUrl);
      }
    })()
  );
});

/**
 * Браузер пересоздал подписку (обновились ключи push-сервиса).
 * Забираем актуальный публичный ключ, подписываемся заново и отправляем
 * результат на сервер, сразу удалив старую строку по previousEndpoint.
 */
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const oldSubscription = event.oldSubscription || (await self.registration.pushManager.getSubscription());
        const oldEndpoint = oldSubscription ? oldSubscription.endpoint : '';

        const keyResponse = await fetch(PUBLIC_KEY_ENDPOINT, { credentials: 'same-origin' });
        if (!keyResponse.ok) return;
        const keyPayload = await keyResponse.json();
        if (!keyPayload || !keyPayload.publicKey) return;

        const subscription = await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(keyPayload.publicKey),
        });

        await fetch(SUBSCRIBE_ENDPOINT, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ subscription: subscription.toJSON(), previousEndpoint: oldEndpoint }),
        });

        await notifyClients({ type: 'push:subscription-changed' });
      } catch (error) {
        await notifyClients({
          type: 'push:subscription-failed',
          message: error && error.message ? error.message : 'pushsubscriptionchange failed',
        });
      }
    })()
  );
});
