/**
 * E2E: Web Push уведомления.
 *
 * Запуск:
 *   1) npx wrangler dev --ip 0.0.0.0 --port 8788
 *   2) node scripts/e2e-push.mjs
 *
 * Проверяем весь серверный путь, кроме самого браузера: подписки в D1,
 * тумблеры (default-on и выключение), отправку через PushForge (шифрование и
 * VAPID-подпись реальные), реакцию на 201/410/429 от push-сервиса и то, что
 * push не заменяет realtime-события мессенджера.
 *
 * Push-сервис подменяется локальным HTTP-сервером: настоящий FCM из песочницы
 * недоступен, а поведение по статусам ответа — то же самое.
 */
import http from 'node:http';
import { createRequire } from 'node:module';
import { webcrypto as crypto } from 'node:crypto';

const nodeRequire = createRequire(import.meta.url);
let WebSocket;
try {
  WebSocket = nodeRequire('ws');
} catch {
  console.error('Для этого теста нужен пакет ws (npm ci).');
  process.exit(1);
}

const BASE = 'http://127.0.0.1:8788';
const WS_BASE = 'ws://127.0.0.1:8788';
const MOCK_PORT = 8899;

let passed = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failures.push(name);
    console.log(`  FAIL ${name}${extra !== undefined ? ` → ${JSON.stringify(extra)}` : ''}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* --------------------------------------------------- поддельный push-сервис */

const pushRequests = [];

function startMockPushService() {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const url = new URL(req.url, `http://127.0.0.1:${MOCK_PORT}`);
      pushRequests.push({
        path: url.pathname,
        mode: url.searchParams.get('mode') ?? 'ok',
        authorization: req.headers.authorization ?? '',
        cryptoKey: req.headers['crypto-key'] ?? '',
        encryption: req.headers.encryption ?? '',
        bodyLength: Buffer.concat(chunks).length,
        at: Date.now(),
      });

      const mode = url.searchParams.get('mode') ?? 'ok';
      if (mode === 'gone') {
        res.writeHead(410, { 'content-type': 'text/plain' });
        res.end('Gone');
      } else if (mode === 'limited') {
        res.writeHead(429, { 'retry-after': '30', 'content-type': 'text/plain' });
        res.end('Too Many Requests');
      } else {
        res.writeHead(201, { 'content-type': 'text/plain' });
        res.end('Created');
      }
    });
  });
  return new Promise((resolve) => server.listen(MOCK_PORT, '127.0.0.1', () => resolve(server)));
}

function requestsFor(mode) {
  return pushRequests.filter((item) => item.mode === mode);
}

/* ------------------------------------------------------------------ утилиты */

async function login(username, password) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const cookie = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, cookie, body };
}

function api(cookie) {
  return async (path, init = {}) => {
    const res = await fetch(`${BASE}/api${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', cookie, ...(init.headers ?? {}) },
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, body: json };
  };
}

function b64url(buffer) {
  return Buffer.from(buffer).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Настоящая P-256 пара для p256dh + 16 байт auth: без них шифрование упадёт. */
async function makeSubscriptionKeys() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return { p256dh: b64url(raw), auth: b64url(auth) };
}

async function makeSubscription(mode, tag) {
  const keys = await makeSubscriptionKeys();
  // Endpoint выглядит как настоящий (HTTPS): шифрование и VAPID-подпись
  // выполняются по-настоящему. На локальный сервер запрос приводит
  // PUSH_TEST_ENDPOINT_ORIGIN из .dev.vars (в продакшене такой переменной нет).
  return {
    endpoint: `https://push.e2e.local/${mode}?mode=${mode}&tag=${tag}&t=${Date.now()}`,
    keys,
  };
}

/* --------------------------------------------------------------------- тест */

async function main() {
  const server = await startMockPushService();
  const stamp = Date.now().toString(36);
  const createdEndpoints = [];
  const createdMessages = [];

  try {
    console.log('== публичный ключ и авторизация ==');
    const keyRes = await fetch(`${BASE}/api/push/public-key`);
    const keyBody = await keyRes.json().catch(() => ({}));
    check('публичный ключ отдаётся без авторизации', keyRes.status === 200, keyRes.status);
    check(
      'ключ непустой и похож на VAPID (base64url, 80+ символов)',
      typeof keyBody.publicKey === 'string' && keyBody.publicKey.length >= 80,
      keyBody.publicKey?.length
    );

    const anonStatus = await fetch(`${BASE}/api/push/status`);
    check('без авторизации /push/status → 401', anonStatus.status === 401, anonStatus.status);
    const anonSubscribe = await fetch(`${BASE}/api/push/subscribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: 'https://example.com/x', keys: { p256dh: 'a'.repeat(30), auth: 'b'.repeat(20) } }),
    });
    check('без авторизации /push/subscribe → 401', anonSubscribe.status === 401, anonSubscribe.status);

    /* ------------------------------------------------------------ логины */
    const dm = await login('dm', 'Kin939');
    const p1 = await login('player1', 'Hero1-7394-Blade');
    const p2 = await login('player2', 'Hero2-5821-Runes');
    if (!dm.ok || !p1.ok || !p2.ok) {
      console.error('Не удалось войти тестовыми аккаунтами. Проверьте D1 (см. README).');
      process.exit(1);
    }
    const dmApi = api(dm.cookie);
    const p1Api = api(p1.cookie);
    const p2Api = api(p2.cookie);

    // Чистим подписки, оставшиеся от предыдущих прогонов.
    const initial = await p1Api('/push/status');
    for (const endpoint of initial.body?.endpoints ?? []) {
      await p1Api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) });
    }

    console.log('\n== настройки по умолчанию ==');
    const fresh = await p1Api('/push/status');
    check('статус доступен авторизованному', fresh.status === 200, fresh.status);
    check('подписок нет', fresh.body?.subscribed === false && fresh.body?.devices === 0, fresh.body);
    check(
      'все тумблеры включены по умолчанию',
      fresh.body?.preferences?.webPushEnabled === true &&
        fresh.body?.preferences?.mentionNotifications === true &&
        fresh.body?.preferences?.turnNotifications === true &&
        fresh.body?.preferences?.questNotifications === true,
      fresh.body?.preferences
    );

    /* ---------------------------------------------------------- подписка */
    console.log('\n== подписка ==');
    const badSub = await p1Api('/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint: 'https://example.com/no-keys' }),
    });
    check('подписка без ключей → 400', badSub.status === 400, badSub.body);

    const okSub = await makeSubscription('ok', stamp);
    createdEndpoints.push(okSub.endpoint);
    const sub1 = await p1Api('/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription: okSub }),
    });
    check('подписка сохранa', sub1.status === 200 && sub1.body?.subscribed === true, sub1.body?.devices);
    check('одно устройство', sub1.body?.devices === 1, sub1.body?.devices);
    check(
      'endpoint вернулся в статусе',
      (sub1.body?.endpoints ?? []).includes(okSub.endpoint),
      sub1.body?.endpoints
    );

    const sub1Again = await p1Api('/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription: okSub }),
    });
    check('повторная подписка не дублирует устройство', sub1Again.body?.devices === 1, sub1Again.body?.devices);

    const secondDevice = await makeSubscription('ok', `${stamp}-b`);
    createdEndpoints.push(secondDevice.endpoint);
    const sub2 = await p1Api('/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription: secondDevice }),
    });
    check('второе устройство добавилось', sub2.body?.devices === 2, sub2.body?.devices);

    console.log('\n== доставка ==');
    const test1 = await p1Api('/push/test', { method: 'POST', body: JSON.stringify({}) });
    check('тестовое уведомление отправлено', test1.body?.ok === true, test1.body);
    check('push-сервис получил один запрос с 201', requestsFor('ok').length >= 1, requestsFor('ok').length);
    const delivered = requestsFor('ok')[0];
    check('запрос подписан VAPID (Authorization: vapid)', /^vapid\s+t=/i.test(delivered?.authorization ?? ''), delivered?.authorization?.slice(0, 20));
    // aes128gcm: `Encryption: salt=...`, aesgcm: `Encryption: aesgcm; salt=...`
    const encryptionHeader = delivered?.encryption ?? '';
    check(
      'payload зашифрован (Crypto-Key + Encryption)',
      Boolean(delivered?.cryptoKey) && /salt=|aes128gcm|aesgcm/i.test(encryptionHeader),
      { cryptoKey: Boolean(delivered?.cryptoKey), encryption: encryptionHeader }
    );
    check('тело запроса непустое', (delivered?.bodyLength ?? 0) > 100, delivered?.bodyLength);

    /* ------------------------------------------------ устаревшие подписки */
    console.log('\n== устаревшие подписки ==');
    const goneSub = await makeSubscription('gone', stamp);
    createdEndpoints.push(goneSub.endpoint);
    await p1Api('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: goneSub }) });
    const beforeGone = await p1Api('/push/status');
    check('подписок стало три', beforeGone.body?.devices === 3, beforeGone.body?.devices);

    const goneTest = await p1Api('/push/test', { method: 'POST', body: JSON.stringify({}) });
    check('410 попал в removed', (goneTest.body?.result?.removed ?? 0) >= 1, goneTest.body?.result);
    check(
      '410 не помешал доставке на живые устройства',
      (goneTest.body?.result?.sent ?? 0) >= 1 && goneTest.body?.result?.failed === 0,
      goneTest.body?.result
    );
    const afterGone = await p1Api('/push/status');
    check(
      'подписка с 410 удалена из D1',
      !(afterGone.body?.endpoints ?? []).includes(goneSub.endpoint),
      afterGone.body?.endpoints?.length
    );

    const limitedSub = await makeSubscription('limited', stamp);
    createdEndpoints.push(limitedSub.endpoint);
    await p1Api('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: limitedSub }) });
    const limitedTest = await p1Api('/push/test', { method: 'POST', body: JSON.stringify({}) });
    check('429 не роняет запрос', limitedTest.status === 200, limitedTest.status);
    check('429 учтён как failed', (limitedTest.body?.result?.failed ?? 0) >= 1, limitedTest.body?.result);
    const afterLimited = await p1Api('/push/status');
    check(
      'подписка после 429 остаётся (не удаляем)',
      (afterLimited.body?.endpoints ?? []).includes(limitedSub.endpoint),
      afterLimited.body?.endpoints?.length
    );

    /* -------------------------------------------------------- тумблеры */
    console.log('\n== тумблеры ==');
    const muted = await p1Api('/push/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ mentionNotifications: false }),
    });
    check('тумблер упоминаний выключен', muted.body?.preferences?.mentionNotifications === false, muted.body?.preferences);
    const mutedTest = await p1Api('/push/test', { method: 'POST', body: JSON.stringify({}) });
    check('при выключенных упоминаниях push не уходит', mutedTest.body?.result?.reason === 'muted', mutedTest.body?.result);

    const unmuted = await p1Api('/push/preferences', {
      method: 'PATCH',
      body: JSON.stringify({ mentionNotifications: true }),
    });
    check('тумблер включён обратно', unmuted.body?.preferences?.mentionNotifications === true, unmuted.body?.preferences);
    check(
      'остальные тумблеры не тронуты',
      unmuted.body?.preferences?.turnNotifications === true && unmuted.body?.preferences?.questNotifications === true,
      unmuted.body?.preferences
    );

    const badPatch = await p1Api('/push/preferences', { method: 'PATCH', body: JSON.stringify({}) });
    check('пустой PATCH → 400', badPatch.status === 400, badPatch.status);

    /* --------------------------- упоминание: push + realtime одновременно */
    console.log('\n== упоминание в чате ==');
    // Оставляем ровно одно «живое» устройство, чтобы проверить доставку по факту.
    for (const endpoint of afterLimited.body?.endpoints ?? []) {
      if (endpoint !== okSub.endpoint) {
        await p1Api('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) });
      }
    }

    const u1 = p1.body?.user;
    const u2 = p2.body?.user;
    const socketEvents = [];
    const ws = new WebSocket(`${WS_BASE}/api/ws`, { headers: { cookie: p1.cookie } });
    ws.on('message', (raw) => {
      try {
        socketEvents.push(JSON.parse(String(raw)));
      } catch {
        /* ignore */
      }
    });
    await new Promise((resolve) => {
      ws.on('open', resolve);
      ws.on('error', resolve);
    });
    await sleep(300);

    const before = requestsFor('ok').length;
    const mentionMessage = await dmApi('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `@${u1.displayName} push-тест ${stamp}` }),
    });
    check('сообщение с упоминанием создано', mentionMessage.status === 200, mentionMessage.body);
    createdMessages.push(mentionMessage.body?.message?.id);
    await sleep(700);

    const mentionReceived = socketEvents.filter((e) => e.type === 'chat:mention');
    check('адресное событие по сокету дошло', mentionReceived.length >= 1, socketEvents.map((e) => e.type));
    check(
      'push отправлен в дополнение к сокету',
      requestsFor('ok').length > before,
      { before, after: requestsFor('ok').length }
    );

    const lastPush = requestsFor('ok')[requestsFor('ok').length - 1];
    check('в push есть VAPID-подпись', /^vapid\s+t=/i.test(lastPush?.authorization ?? ''), lastPush?.authorization?.slice(0, 16));

    // Упоминание себя автором не должно приводить к push самому себе.
    const beforeSelfMention = requestsFor('ok').length;
    const selfMention = await p1Api('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `@${u1.displayName} сам себя ${stamp}` }),
    });
    createdMessages.push(selfMention.body?.message?.id);
    await sleep(500);
    check(
      'себе push не отправляется',
      requestsFor('ok').length === beforeSelfMention,
      requestsFor('ok').length - beforeSelfMention
    );

    // Email не должен считаться упоминанием.
    const emailMessage = await p1Api('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `пиши на ${u2.username}@example.com ${stamp}` }),
    });
    createdMessages.push(emailMessage.body?.message?.id);
    check(
      'email-адрес не считается упоминанием',
      (emailMessage.body?.message?.mentions ?? []).length === 0,
      emailMessage.body?.message?.mentions
    );

    ws.close();

    /* ------------------------------------------------- отписка целиком */
    console.log('\n== отписка ==');
    const beforeUnsub = requestsFor('ok').length;
    const unsub = await p1Api('/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint: okSub.endpoint }),
    });
    check('отписка удалила подписку', unsub.body?.removed === true, unsub.body);
    check('устройств не осталось', unsub.body?.devices === 0, unsub.body?.devices);

    const afterUnsub = await p1Api('/push/test', { method: 'POST', body: JSON.stringify({}) });
    check('без подписок push не уходит', afterUnsub.body?.ok === false, afterUnsub.body?.ok);
    check(
      'новых запросов к push-сервису нет',
      requestsFor('ok').length === beforeUnsub,
      requestsFor('ok').length - beforeUnsub
    );

    // Чужая подписка не удаляется: endpoint принадлежит player1.
    const foreign = await makeSubscription('ok', `${stamp}-foreign`);
    createdEndpoints.push(foreign.endpoint);
    await p1Api('/push/subscribe', { method: 'POST', body: JSON.stringify({ subscription: foreign }) });
    const foreignUnsub = await p2Api('/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint: foreign.endpoint }),
    });
    check('чужая подписка не удаляется', foreignUnsub.body?.removed === false, foreignUnsub.body);
    await p1Api('/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint: foreign.endpoint }),
    });
  } finally {
    // Уборка: убираем сообщения и подписки, созданные тестом.
    try {
      const dm = await login('dm', 'Kin939');
      const dmApi = api(dm.cookie);
      for (const id of createdMessages.filter(Boolean)) {
        await dmApi(`/chat/messages/${id}`, { method: 'DELETE' });
      }
    } catch {
      /* ignore */
    }
    server.close();
  }

  console.log(`\nИтого: ${passed} ok, ${failures.length} fail`);
  if (failures.length > 0) {
    console.log('Провалено:');
    for (const name of failures) console.log(` - ${name}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
