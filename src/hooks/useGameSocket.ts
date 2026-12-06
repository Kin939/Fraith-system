import { useCallback, useEffect, useRef, useState } from 'react';
import { GAME_TV_CENTER } from '../lib/gameMap';
import type { GameCell, GameCubeId, GameDir } from '../lib/gameMap';
import { reportPerf } from '../lib/perf';
import type {
  GameChatEntry,
  GameDenyReason,
  GameEntityState,
  GameLockState,
  GamePlayerState,
  GameRadioState,
  GameServerMessage,
  GameShatterPayload,
  GameTeleportPayload,
  GameTextRun,
  GameTvEmotion,
  GameTvState,
} from '../lib/gameProtocol';

export type GameSocketStatus = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

interface ShatterEvent {
  id: number;
  payload: GameShatterPayload;
}

export interface TeleportEvent {
  id: number;
  payload: GameTeleportPayload;
}

export interface ChatEvent {
  id: number;
  entry: GameChatEntry;
}

export interface TvLookEvent {
  id: number;
  look: { x: number; y: number };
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
 * по серверному `now`, чтобы отсчёты и окна у всех игроков совпадали
 * в один и тот же момент.
 */
export function useGameSocket(enabled: boolean) {
  const [status, setStatus] = useState<GameSocketStatus>('idle');
  const [players, setPlayers] = useState<GamePlayerState[]>([]);
  const [clockOffset, setClockOffset] = useState(0);
  const [shatter, setShatter] = useState<ShatterEvent | null>(null);
  const [teleport, setTeleport] = useState<TeleportEvent | null>(null);
  const [denied, setDenied] = useState<DeniedEvent | null>(null);
  const [tv, setTv] = useState<GameTvState | null>(null);
  const [tvLook, setTvLook] = useState<TvLookEvent | null>(null);
  const [radio, setRadio] = useState<GameRadioState | null>(null);
  const [lock, setLock] = useState<GameLockState | null>(null);
  const [entity, setEntity] = useState<GameEntityState | null>(null);
  const [chat, setChat] = useState<ChatEvent | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptsRef = useRef(0);
  /** Когда ушёл `ping` — чтобы посчитать RTT по `pong`. */
  const pingSentAtRef = useRef(0);
  /** Когда ушла команда шага — чтобы посчитать «шаг → снапшот». */
  const moveSentAtRef = useRef(0);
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
          if (moveSentAtRef.current > 0) {
            // Столько прошло от нажатия до кадра с новой клеткой: это то, что
            // игрок ощущает как отзывчивость куба.
            reportPerf('step-ms', performance.now() - moveSentAtRef.current);
            moveSentAtRef.current = 0;
          }
          setPlayers(parsed.payload.players);
          applyServerTime(parsed.payload.now);
          // Телевизор приходит всегда; вместе с ним — радио, замок и сущность.
          setTv(parsed.payload.tv);
          setRadio(parsed.payload.radio ?? null);
          setLock(parsed.payload.lock ?? null);
          setEntity(parsed.payload.entity ?? null);
          break;
        case 'tv-say': {
          // Новое сообщение сразу перебивает предыдущее — и на экране, и в чате.
          const payload = parsed.payload;
          const message = {
            id: payload.id,
            runs: payload.runs,
            chars: payload.chars,
            startedAt: payload.startedAt,
            expiresAt: payload.expiresAt,
            emotion: payload.emotion,
          };
          setTv((prev) => ({
            phase: payload.phase,
            phaseAt: payload.phaseAt,
            emotion: payload.emotion,
            look: prev?.look ?? { x: 0, y: 0 },
            message,
            transitionMs: prev?.transitionMs ?? 0,
            // Положение корпуса приходит снапшотом: в `tv-say` его нет.
            at: prev?.at ?? { x: GAME_TV_CENTER.x, y: GAME_TV_CENTER.y },
            move: prev?.move ?? null,
          }));
          break;
        }
        case 'tv-look':
          eventIdRef.current += 1;
          setTvLook({ id: eventIdRef.current, look: parsed.payload });
          break;
        case 'say':
          eventIdRef.current += 1;
          setChat({ id: eventIdRef.current, entry: parsed.payload });
          break;
        case 'clock':
          applyServerTime(parsed.payload.now);
          break;
        case 'pong':
          if (pingSentAtRef.current > 0) {
            reportPerf('ws-rtt', performance.now() - pingSentAtRef.current);
            pingSentAtRef.current = 0;
          }
          applyServerTime(parsed.payload.now);
          break;
        case 'shatter':
          eventIdRef.current += 1;
          setShatter({ id: eventIdRef.current, payload: parsed.payload });
          break;
        case 'teleport':
          eventIdRef.current += 1;
          setTeleport({ id: eventIdRef.current, payload: parsed.payload });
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
        if (socket.readyState === WebSocket.OPEN) {
          pingSentAtRef.current = performance.now();
          socket.send(JSON.stringify({ type: 'ping' }));
        }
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
    moveSentAtRef.current = performance.now();
    socket.send(JSON.stringify({ type: 'move', payload: { dir } }));
  }, []);

  /** Мастер двигает конкретный кубик — без ожидания (решает сервер). */
  const sendDmMove = useCallback((playerId: GameCubeId, dir: GameDir) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    moveSentAtRef.current = performance.now();
    socket.send(JSON.stringify({ type: 'dm-move', payload: { playerId, dir } }));
  }, []);

  /** Мастер переносит выбранный кубик на клетку. Решает сервер: мимо — отказ. */
  const sendDmTeleport = useCallback((playerId: GameCubeId, cell: GameCell) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'dm-teleport', payload: { playerId, cell } }));
  }, []);

  /** Мастер убивает кубик разрядом: молния, смерть и возврат на спавн. */
  const sendDmKill = useCallback((playerId: GameCubeId) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'dm-kill', payload: { playerId } }));
  }, []);

  const sendTvClaim = useCallback(() => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'tv-claim' }));
  }, []);

  const sendTvRelease = useCallback(() => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'tv-release' }));
  }, []);

  const sendTvEmote = useCallback((emotion: GameTvEmotion) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'tv-emote', payload: { emotion } }));
  }, []);

  const sendTvSay = useCallback((runs: GameTextRun[]) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'tv-say', payload: { runs } }));
  }, []);

  /** Мастер уводит телевизор в точку карты: корпус летит туда две секунды. */
  const sendTvMove = useCallback((x: number, y: number) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'tv-move', payload: { x, y } }));
  }, []);

  const sendTvLook = useCallback((x: number, y: number) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'tv-look', payload: { x, y } }));
  }, []);

  /**
   * Взаимодействие с радио. Игрок действует своим кубиком, мастер — тем,
   * который назвал (кубик стоит у радио, а игрок может быть и не в сети).
   */
  const sendRadioUse = useCallback((playerId?: GameCubeId) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'radio-use', payload: playerId ? { playerId } : undefined }));
  }, []);

  /** Игрок двигает шкалу настройки радио: канал виден и на карте, и всем. */
  const sendRadioTune = useCallback((channel: number) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'radio-tune', payload: { channel } }));
  }, []);

  /** Игрок вышел из интерфейса радио — радио гаснет и замолкает. */
  const sendRadioClose = useCallback(() => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'radio-close' }));
  }, []);

  /** Игрок открыл пин-код над вторым барьером; мастер — за названный кубик. */
  const sendPinOpen = useCallback((playerId?: GameCubeId) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'pin-open', payload: playerId ? { playerId } : undefined }));
  }, []);

  /** Нажатие числа в матрице: проверяет сервер, подсказок нет. */
  const sendPinPress = useCallback((value: number) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'pin-press', payload: { value } }));
  }, []);

  const sendPinClose = useCallback(() => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'pin-close' }));
  }, []);

  /** Мастер сбрасывает головоломку: код обнуляется, барьер возвращается. */
  const sendLockReset = useCallback(() => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'lock-reset' }));
  }, []);

  /** Реплика игрока над кубиком: без покраски, только текст. */
  const sendSay = useCallback((text: string) => {
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'say', payload: { text } }));
  }, []);

  return {
    status,
    players,
    clockOffset,
    shatter,
    teleport,
    denied,
    tv,
    tvLook,
    radio,
    lock,
    entity,
    chat,
    sendMove,
    sendDmMove,
    sendDmTeleport,
    sendDmKill,
    sendTvClaim,
    sendTvRelease,
    sendTvEmote,
    sendTvSay,
    sendTvLook,
    sendTvMove,
    sendSay,
    sendRadioUse,
    sendRadioTune,
    sendRadioClose,
    sendPinOpen,
    sendPinPress,
    sendPinClose,
    sendLockReset,
  };
}
