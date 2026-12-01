import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameDir, GamePlayerId } from '../lib/gameMap';
import type {
  GameDenyReason,
  GamePlayerState,
  GameServerMessage,
  GameShatterPayload,
} from '../lib/gameProtocol';

export type GameSocketStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

interface ShatterEvent {
  id: number;
  payload: GameShatterPayload;
}

interface DeniedEvent {
  id: number;
  reason: GameDenyReason;
  retryAt?: number;
}

const RECONNECT_BASE_MS = 700;
const RECONNECT_MAX_MS = 8_000;
const PING_INTERVAL_MS = 20_000;

/**
 * WebSocket-канал секретной мини-игры.
 *
 * Состояние приходит полными снапшотами (`sync` при подключении и `players`
 * после каждого шага) — рассинхронизироваться нечему. Смещение часов считается
 * по серверному `now`, чтобы «стрелка раз в минуту» появлялась у всех игроков
 * в один и тот же момент.
 */
export function useGameSocket(enabled: boolean) {
  const [status, setStatus] = useState<GameSocketStatus>('idle');
  const [players, setPlayers] = useState<GamePlayerState[]>([]);
  const [clockOffset, setClockOffset] = useState(0);
  const [shatter, setShatter] = useState<ShatterEvent | null>(null);
  const [denied, setDenied] = useState<DeniedEvent | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptsRef = useRef(0);
  const closedByUsRef = useRef(false);
  const eventIdRef = useRef(0);

  const applyServerTime = useCallback((now: number) => {
    if (!Number.isFinite(now)) return;
    setClockOffset(now - Date.now());
  }, []);

  const handleMessage = useCallback(
    (event: MessageEvent) => {
      if (typeof event.data !== 'string') return;
      let parsed: GameServerMessage;
      try {
        parsed = JSON.parse(event.data) as GameServerMessage;
      } catch {
        return;
      }

      switch (parsed.type) {
        case 'sync':
        case 'players':
          setPlayers(parsed.payload.players);
          applyServerTime(parsed.payload.now);
          break;
        case 'clock':
          applyServerTime(parsed.payload.now);
          break;
        case 'pong':
          applyServerTime(parsed.payload.now);
          break;
        case 'shatter':
          eventIdRef.current += 1;
          setShatter({ id: eventIdRef.current, payload: parsed.payload });
          break;
        case 'denied':
          eventIdRef.current += 1;
          setDenied({
            id: eventIdRef.current,
            reason: parsed.payload.reason,
            retryAt: parsed.payload.retryAt,
          });
          break;
        default:
          break;
      }
    },
    [applyServerTime]
  );

  const connect = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState <= WebSocket.OPEN) return;

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/api/game/ws`;

    setStatus((prev) => (prev === 'open' ? prev : attemptsRef.current === 0 ? 'connecting' : 'reconnecting'));

    let socket: WebSocket;
    try {
      socket = new WebSocket(url);
    } catch {
      setStatus('closed');
      return;
    }
    wsRef.current = socket;

    socket.onopen = () => {
      attemptsRef.current = 0;
      setStatus('open');
      socket.send(JSON.stringify({ type: 'hello' }));
      // Сразу сообщаем, видима ли вкладка: по этому признаку чужие кубы
      // темнеют, пока игрок отошёл, и зажигаются, когда он вернулся.
      socket.send(
        JSON.stringify({ type: 'presence', payload: { visible: document.visibilityState !== 'hidden' } })
      );
      if (pingTimerRef.current) clearInterval(pingTimerRef.current);
      pingTimerRef.current = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'ping' }));
      }, PING_INTERVAL_MS);
    };

    socket.onmessage = handleMessage;

    socket.onclose = () => {
      if (pingTimerRef.current) {
        clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      if (closedByUsRef.current) {
        setStatus('closed');
        return;
      }
      setStatus('reconnecting');
      const delay = Math.min(RECONNECT_BASE_MS * 2 ** attemptsRef.current, RECONNECT_MAX_MS);
      attemptsRef.current += 1;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = setTimeout(connect, delay);
    };

    socket.onerror = () => {
      /* onclose придёт следом */
    };
  }, [handleMessage]);

  useEffect(() => {
    closedByUsRef.current = false;

    if (!enabled) {
      setStatus('idle');
      return;
    }

    connect();

    const sendPresence = () => {
      const socket = wsRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      socket.send(
        JSON.stringify({ type: 'presence', payload: { visible: document.visibilityState !== 'hidden' } })
      );
    };
    document.addEventListener('visibilitychange', sendPresence);

    return () => {
      document.removeEventListener('visibilitychange', sendPresence);
      closedByUsRef.current = true;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (pingTimerRef.current) {
        clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      const socket = wsRef.current;
      wsRef.current = null;
      if (socket) {
        try {
          socket.close();
        } catch {
          /* уже закрыт */
        }
      }
    };
  }, [enabled, connect]);

  const sendMove = useCallback((dir: GameDir) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'move', payload: { dir } }));
  }, []);

  /** Мастер двигает конкретный кубик — без ожидания (решает сервер). */
  const sendDmMove = useCallback((playerId: GamePlayerId, dir: GameDir) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'dm-move', payload: { playerId, dir } }));
  }, []);

  return { status, players, clockOffset, shatter, denied, sendMove, sendDmMove };
}
