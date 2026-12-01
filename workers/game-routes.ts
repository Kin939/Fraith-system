import type { Hono } from 'hono';
import type { Env, Variables } from '../functions/api/[[route]]';
import { listAllUsersWithThemes } from '../src/lib/db';
import { GAME_DEFAULT_COLORS, GAME_PLAYER_IDS } from '../src/lib/gameMap';

/**
 * HTTP-слой секретной мини-игры.
 *
 * Наружу торчит один эндпоинт — `/api/game/ws`: он проверяет сессию, собирает
 * палитру игроков из D1 (чтобы чужие кубики были нужного цвета даже офлайн)
 * и проксирует апгрейд в GameRoom. Никаких REST-мутаций нет: всё состояние
 * живёт в Durable Object.
 */

export function registerGameRoutes(app: Hono<{ Bindings: Env; Variables: Variables }>) {
  app.get('/game/ws', async (c) => {
    const user = c.get('user');
    if (!user) return c.json({ error: 'Требуется авторизация для WebSocket-подключения' }, 401);

    if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
      return c.json({ error: 'Expected WebSocket Upgrade' }, 426);
    }
    if (!c.env.GAME_ROOM) {
      return c.json({ error: 'Durable Object GAME_ROOM не настроен' }, 503);
    }

    const palette: Record<string, string> = { ...GAME_DEFAULT_COLORS };
    try {
      const users = await listAllUsersWithThemes(c.env.DB);
      for (const member of users) {
        if (member.role !== 'player' || member.playerId === null) continue;
        if (!GAME_PLAYER_IDS.includes(member.playerId)) continue;
        const color = member.theme?.primary || member.theme?.accent;
        if (color) palette[String(member.playerId)] = color;
      }
    } catch {
      /* палитра не критична — DO возьмёт цвета по умолчанию */
    }

    const stub = c.env.GAME_ROOM.get(
      c.env.GAME_ROOM.idFromName(c.env.CAMPAIGN_ID || 'fraith-main-campaign')
    );
    const doUrl = new URL('https://game-do.internal/ws');
    doUrl.searchParams.set('userId', String(user.id));
    doUrl.searchParams.set('role', user.role === 'dm' ? 'dm' : 'player');
    if (user.playerId !== null && user.playerId !== undefined) {
      doUrl.searchParams.set('playerId', String(user.playerId));
    }
    doUrl.searchParams.set('color', user.theme?.primary || user.theme?.accent || '#7a8296');
    doUrl.searchParams.set('palette', JSON.stringify(palette));

    return stub.fetch(new Request(doUrl.toString(), c.req.raw));
  });
}
