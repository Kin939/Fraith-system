/**
 * E2E: уведомления мессенджера — кружок непрочитанных и упоминания через «@».
 *
 * Запуск:
 *   1) npx wrangler dev --ip 0.0.0.0 --port 8788
 *   2) node scripts/e2e-chat-notifications.mjs
 *
 * Проверяет HTTP-часть (счётчик непрочитанных, отметка о прочтении, разбор
 * `@Имя`, адресные события по сокету, права) — то, что клиент только рисует.
 */
import { createRequire } from 'node:module';

// `ws` приходит вместе с wrangler (devDependencies) и умеет заголовки Cookie,
// в отличие от глобального WebSocket из Node.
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

/** Сокет участника: собирает ВСЕ события, адресные — в отдельный список. */
function openSocket(label, cookie) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${WS_BASE}/api/ws`, { headers: { cookie } });
    const events = [];
    ws.on('message', (raw) => {
      try {
        events.push({ ...JSON.parse(String(raw)), at: Date.now() });
      } catch {
        // ignore
      }
    });
    ws.on('open', () => resolve({
      label,
      events,
      close: () => ws.close(),
      mentions: () => events.filter((e) => e.type === 'chat:mention'),
      created: () => events.filter((e) => e.type === 'chat:message_created'),
    }));
    ws.on('error', reject);
    setTimeout(() => reject(new Error(`socket ${label} timeout`)), 8000);
  });
}

async function waitFor(predicate, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await sleep(50);
  }
  return false;
}

const main = async () => {
  const dm = await login('dm', 'Kin939');
  const p1 = await login('player1', 'Hero1-7394-Blade');
  const p2 = await login('player2', 'Hero2-5821-Runes');
  const p3 = await login('player3', 'Hero3-6149-Spark');
  check('логин всех четырёх аккаунтов', dm.ok && p1.ok && p2.ok && p3.ok, {
    dm: dm.ok,
    p1: p1.ok,
    p2: p2.ok,
    p3: p3.ok,
  });
  if (!dm.ok || !p1.ok || !p2.ok || !p3.ok) return;

  const dmApi = api(dm.cookie);
  const p1Api = api(p1.cookie);
  const p2Api = api(p2.cookie);
  const p3Api = api(p3.cookie);

  const chat = await dmApi('/chat');
  const users = chat.body?.partyUsers ?? [];
  const byUsername = (name) => users.find((u) => u.username === name);
  const dmUser = byUsername('dm');
  const u1 = byUsername('player1');
  const u2 = byUsername('player2');
  const u3 = byUsername('player3');
  check('в ответе /chat есть участники стола', users.length >= 4, users.length);
  check(
    'в ответе /chat есть счётчик непрочитанных',
    typeof chat.body?.unreadCount === 'number',
    chat.body?.unreadCount
  );

  const stamp = Date.now().toString(36);
  const createdMessages = [];
  let pollId = null;

  const sockets = [];
  try {
    const sock1 = await openSocket('player1', p1.cookie);
    const sock2 = await openSocket('player2', p2.cookie);
    sockets.push(sock1, sock2);
    check('сокеты участников подняты', sock1 && sock2);

    /* ------------------------------------------------- непрочитанные */
    console.log('\n== кружок непрочитанных ==');
    const cleared = await p1Api('/chat/read', { method: 'POST', body: JSON.stringify({}) });
    check('POST /chat/read: 200', cleared.status === 200, cleared.status);
    check('после отметки непрочитанных 0', cleared.body?.unreadCount === 0, cleared.body);

    const first = await dmApi('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `E2E непрочитанное ${stamp}` }),
    });
    check('мастер отправил сообщение', first.status === 200, first.body);
    createdMessages.push(first.body?.message?.id);

    const p1After = await p1Api('/chat');
    check('у игрока вырос счётчик непрочитанных', p1After.body?.unreadCount === 1, p1After.body?.unreadCount);
    const dmAfter = await dmApi('/chat');
    check('у автора нет непрочитанных от себя', dmAfter.body?.unreadCount === 0, dmAfter.body?.unreadCount);

    const ownMessage = await p1Api('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `E2E своё ${stamp}` }),
    });
    createdMessages.push(ownMessage.body?.message?.id);
    const p1Own = await p1Api('/chat');
    check(
      'своё сообщение не увеличивает счётчик',
      p1Own.body?.unreadCount === 1,
      p1Own.body?.unreadCount
    );

    const second = await p2Api('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `E2E ответ ${stamp}` }),
    });
    createdMessages.push(second.body?.message?.id);
    const p1Two = await p1Api('/chat');
    check('второе сообщение добавилось к счётчику', p1Two.body?.unreadCount === 2, p1Two.body?.unreadCount);

    const readOne = await p1Api('/chat/read', {
      method: 'POST',
      body: JSON.stringify({ lastMessageId: first.body?.message?.id }),
    });
    check('частичная отметка уменьшает счётчик', readOne.body?.unreadCount === 1, readOne.body?.unreadCount);
    const readAll = await p1Api('/chat/read', { method: 'POST', body: JSON.stringify({}) });
    check('полная отметка обнуляет счётчик', readAll.body?.unreadCount === 0, readAll.body?.unreadCount);
    const readBack = await p1Api('/chat/read', {
      method: 'POST',
      body: JSON.stringify({ lastMessageId: 0 }),
    });
    check('отметка назад не откатывается', readBack.body?.unreadCount === 0, readBack.body?.unreadCount);

    const anon = await fetch(`${BASE}/api/chat/read`, { method: 'POST' });
    check('без авторизации /chat/read → 401', anon.status === 401, anon.status);

    /* --------------------------------------------------- упоминания */
    console.log('\n== упоминания через «@» ==');
    const mentionMsg = await dmApi('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `@${u1.displayName} посмотри квест ${stamp}` }),
    });
    check('сообщение с упоминанием отправлено', mentionMsg.status === 200, mentionMsg.body);
    createdMessages.push(mentionMsg.body?.message?.id);
    check(
      'адресат распознан по имени',
      (mentionMsg.body?.message?.mentions ?? []).includes(u1.id),
      mentionMsg.body?.message?.mentions
    );
    check(
      'неупомянутый игрок не попал в адресаты',
      !(mentionMsg.body?.message?.mentions ?? []).includes(u2.id),
      mentionMsg.body?.message?.mentions
    );

    const gotMention = await waitFor(
      () => sock1.mentions().some((e) => e.payload?.messageId === mentionMsg.body?.message?.id)
    );
    check('упомянутый получил адресное событие chat:mention', gotMention, sock1.mentions().length);
    check(
      'в адресном событии только id адресата',
      (sock1.mentions().at(-1)?.payload?.mentions ?? []).every((id) => id === u1.id),
      sock1.mentions().at(-1)?.payload
    );

    const mentionPayload = sock1.mentions().at(-1)?.payload ?? {};
    check(
      'в адресном событии есть имя автора и выжимка',
      typeof mentionPayload.senderName === 'string' &&
        mentionPayload.senderName.length > 0 &&
        typeof mentionPayload.excerpt === 'string' &&
        mentionPayload.excerpt.includes(stamp),
      mentionPayload
    );

    await sleep(300);
    check(
      'неупомянутому чат:mention не приходит',
      sock2.mentions().length === 0,
      sock2.mentions().map((e) => e.payload?.messageId)
    );
    check(
      'обычное событие нового сообщения доходит всем',
      sock2.created().some((e) => e.payload?.message?.id === mentionMsg.body?.message?.id)
    );

    const byLogin = await dmApi('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `@${u2.username} пинг по логину ${stamp}` }),
    });
    createdMessages.push(byLogin.body?.message?.id);
    check(
      'упоминание по логину тоже работает',
      (byLogin.body?.message?.mentions ?? []).includes(u2.id),
      byLogin.body?.message?.mentions
    );
    check(
      'адресное событие ушло второму игроку',
      await waitFor(() => sock2.mentions().some((e) => e.payload?.messageId === byLogin.body?.message?.id))
    );

    const explicit = await dmApi('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({
        content: `привет из подсказки ${stamp}`,
        mentionUserIds: [u3.id],
      }),
    });
    createdMessages.push(explicit.body?.message?.id);
    check(
      'адресат из подсказки ввода учитывается',
      (explicit.body?.message?.mentions ?? []).includes(u3.id),
      explicit.body?.message?.mentions
    );

    const selfMention = await p1Api('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `@${u1.displayName} сам себя ${stamp}` }),
    });
    createdMessages.push(selfMention.body?.message?.id);
    check(
      'себя пинговать нельзя — адресат отброшен',
      (selfMention.body?.message?.mentions ?? []).length === 0,
      selfMention.body?.message?.mentions
    );

    const fakeUser = await dmApi('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `@Несуществующий игрок ${stamp}`, mentionUserIds: [9999] }),
    });
    createdMessages.push(fakeUser.body?.message?.id);
    check(
      'несуществующий адресат игнорируется',
      (fakeUser.body?.message?.mentions ?? []).length === 0,
      fakeUser.body?.message?.mentions
    );

    const emailLike = await dmApi('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `почта dm@example.com не упоминание ${stamp}` }),
    });
    createdMessages.push(emailLike.body?.message?.id);
    check(
      'адрес почты не считается упоминанием',
      (emailLike.body?.message?.mentions ?? []).length === 0,
      emailLike.body?.message?.mentions
    );

    /* ------------------------------------------------- правка и удаление */
    console.log('\n== правка и удаление ==');
    const editable = await dmApi('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `черновик ${stamp}` }),
    });
    createdMessages.push(editable.body?.message?.id);
    const edited = await dmApi(`/chat/messages/${editable.body.message.id}`, {
      method: 'PUT',
      body: JSON.stringify({ content: `теперь с упоминанием @${u2.displayName} ${stamp}` }),
    });
    check(
      'правка добавляет адресата',
      (edited.body?.message?.mentions ?? []).includes(u2.id),
      edited.body?.message?.mentions
    );
    await sleep(400);
    check(
      'правка не рассылает всплывашку повторно',
      !sock2.mentions().some((e) => e.payload?.messageId === editable.body?.message?.id),
      sock2.mentions().map((e) => e.payload?.messageId)
    );

    const toDelete = await dmApi('/chat/messages', {
      method: 'POST',
      body: JSON.stringify({ content: `удалю @${u3.displayName} ${stamp}` }),
    });
    createdMessages.push(toDelete.body?.message?.id);
    await dmApi(`/chat/messages/${toDelete.body.message.id}`, { method: 'DELETE' });
    createdMessages.pop();
    const afterDelete = await dmApi('/chat');
    check(
      'удалённое сообщение исчезло из чата',
      !(afterDelete.body?.messages ?? []).some((m) => m.id === toDelete.body?.message?.id)
    );

    /* -------------------------------------------------- голосование */
    console.log('\n== комментарий к голосованию ==');
    const poll = await dmApi('/chat/polls', {
      method: 'POST',
      body: JSON.stringify({
        kind: 'general',
        question: `E2E опрос ${stamp}`,
        options: [{ label: 'Да' }, { label: 'Нет' }],
        comment: `@${u3.displayName} глянь опрос ${stamp}`,
      }),
    });
    check('опрос с упоминанием создан', poll.status === 200, poll.body);
    pollId = poll.body?.message?.pollId ?? null;
    createdMessages.push(poll.body?.message?.id);
    check(
      'упоминание в комментарии к опросу распознано',
      (poll.body?.message?.mentions ?? []).includes(u3.id),
      poll.body?.message?.mentions
    );

    /* --------------------------------------------- подсветка в списке */
    const list = await p2Api('/chat');
    const listed = (list.body?.messages ?? []).find((m) => m.id === mentionMsg.body?.message?.id);
    check('у сообщений есть поле mentions', Array.isArray(listed?.mentions), listed?.mentions);
    check('адресат сохранён в истории', (listed?.mentions ?? []).includes(u1.id), listed?.mentions);

    /* ------------------------------------------------------- уборка */
    console.log('\n== уборка ==');
    for (const id of createdMessages.filter(Boolean)) {
      await dmApi(`/chat/messages/${id}`, { method: 'DELETE' });
    }
    if (pollId) await dmApi(`/chat/polls/${pollId}/close`, { method: 'POST' });
    await p1Api('/chat/read', { method: 'POST', body: JSON.stringify({}) });
    await p2Api('/chat/read', { method: 'POST', body: JSON.stringify({}) });
    await dmApi('/chat/read', { method: 'POST', body: JSON.stringify({}) });
    const clean = await dmApi('/chat');
    check(
      'тестовые сообщения удалены',
      !(clean.body?.messages ?? []).some((m) => (m.content ?? '').includes(stamp)),
      (clean.body?.messages ?? []).length
    );
    check('id мастер-аккаунта найден', typeof dmUser?.id === 'number', dmUser?.id);
  } finally {
    for (const socket of sockets) socket.close();
  }

  console.log(`\nИтог: ${passed} ok, ${failures.length} fail`);
  if (failures.length > 0) process.exitCode = 1;
};

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
