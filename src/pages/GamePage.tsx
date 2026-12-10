import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, X } from 'lucide-react';
import { GameRenderer } from '../components/game/gameRenderer';
import { PinPanel } from '../components/game/PinPanel';
import { RadioPanel } from '../components/game/RadioPanel';
import { GAME_RADIO_CHANNELS } from '../lib/morse';
import { useGameSocket } from '../hooks/useGameSocket';
import { useFpsProbe } from '../lib/perf';
import { GameAudio, isSingleStep } from '../lib/gameAudio';
import {
  GAME_CHAT_MAX_CHARS,
  GAME_LOCK_MAX_VALUE,
  GAME_TV_TEXT_MAX_CHARS,
  isNearLockPad,
  isNearRadio,
  type GameCell,
  type GameCubeId,
  type GameDir,
  type GamePlayerId,
} from '../lib/gameMap';
import {
  GAME_TV_EMOTIONS,
  type GameDenyReason,
  type GameTextRun,
  type GameTvEmotion,
} from '../lib/gameProtocol';
import { useCampaignStore } from '../lib/store';

/**
 * Секретная вкладка мини-игры.
 *
 * Открывается только кликом по индикатору «В сети»: игрок попадает сюда в
 * пятисекундное окно белого шума (раз в 30–60 секунд, в случайный момент),
 * мастер — в любой момент.
 * Когда вкладка активна, всё приложение скрыто: на экране только чёрное
 * поле комнаты.
 */

const DENY_TEXT: Record<GameDenyReason, string> = {
  cooldown: 'Шаг ещё не вернулся — ещё мгновение',
  wall: 'Дальше пустота',
  occupied: 'Клетка занята',
  reserved: 'Это чужая точка возрождения',
  gate: 'Порог закрыт барьером',
  spectator: 'Вы наблюдаете',
  'bad-message': 'Не понял команду',
  busy: 'Радио ещё говорит',
  frozen: 'Взгляд держит вас',
  reach: 'Ближе подойти надо',
};

/**
 * Палитра телевизора: ровно те цвета, которые сервер пропускает в текст.
 * Мастер красит ими выделенный фрагмент — сообщение может быть разноцветным.
 */
const TV_TEXT_COLORS = ['#f4f8ff', '#ff5d5d', '#ffc857', '#7cf0a8', '#6cc8ff', '#c9a6ff'] as const;

/** Реплика игрока короче: сервер режет её на 140 символах. */
const PLAYER_CHAT_MAX_CHARS = 140;

const EMOTION_LABEL: Record<GameTvEmotion, string> = {
  natural: 'Спокойно',
  happy: 'Радость',
  sad: 'Грусть',
  angry: 'Злость',
  sceptic: 'Скепсис',
  sus: 'Подозрение',
  maniac: 'Безумие',
};

/**
 * Матрица кодового замка: сетка случайных двузначных чисел. Игрок жмёт числа
 * в нужном порядке, машина молча кивает или молчит — никаких подсказок, ни
 * галочек, ни красной рамки. Мастер видит те же нажатия в своей панели.
 */
const PIN_COLS = 14;
const PIN_ROWS = 12;

/*
 * Матрица чисел для пин-кода. Перемешивание — splitmix32: соседние `seed`
 * (а он растёт на единицу с каждым открытием) дают совсем непохожие полотна,
 * поэтому запомнить «раскладку» и перенести её на следующий заход нельзя.
 */
function buildPinMatrix(seed: number): number[] {
  let state = (Math.imul(seed, 2654435761) ^ 0x9e3779b9) >>> 0;
  const next = () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 2246822507) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 3266489909) >>> 0;
    return ((z ^ (z >>> 16)) >>> 0) / 4294967296;
  };
  const cells: number[] = [];
  for (let index = 0; index < PIN_COLS * PIN_ROWS; index += 1) {
    cells.push(1 + Math.floor(next() * GAME_LOCK_MAX_VALUE));
  }
  return cells;
}

/**
 * Мини-морда для панели мастера: те же формы, что на экране телевизора,
 * только в SVG. Глаза без зрачков — как в паке спрайтов.
 */
const TvFaceIcon: React.FC<{ emotion: GameTvEmotion }> = ({ emotion }) => {
  const eyes = (() => {
    switch (emotion) {
      case 'happy':
        return (
          <>
            <path d="M4.4 9.6 V7.4 A2 2 0 0 1 8.4 7.4 V9.6 Q6.4 10.4 4.4 9.6 Z" fill="currentColor" stroke="none" />
            <path d="M11.6 9.6 V7.4 A2 2 0 0 1 15.6 7.4 V9.6 Q13.6 10.4 11.6 9.6 Z" fill="currentColor" stroke="none" />
          </>
        );
      case 'sad':
        return (
          <>
            <path d="M6.4 4.2 C8.2 6 8.4 8.6 6.4 10 C4.4 8.6 4.6 6 6.4 4.2 Z" fill="currentColor" stroke="none" />
            <path d="M13.6 4.2 C15.4 6 15.6 8.6 13.6 10 C11.6 8.6 11.8 6 13.6 4.2 Z" fill="currentColor" stroke="none" />
          </>
        );
      case 'angry':
        return (
          <>
            <path d="M7 4 L8.8 10 L5 9.4 Z" fill="currentColor" stroke="none" />
            <path d="M13 4 L12.2 9.4 L15 10 Z" fill="currentColor" stroke="none" />
          </>
        );
      case 'sceptic':
        return (
          <>
            <path d="M4.4 7.6 H8.6 Q8.2 10.4 6.6 10.4 Q5 10.4 4.4 7.6 Z" fill="currentColor" stroke="none" />
            <path d="M11.4 7.6 H15.6 Q15 10.4 13.4 10.4 Q11.8 10.4 11.4 7.6 Z" fill="currentColor" stroke="none" />
          </>
        );
      case 'sus':
        return (
          <>
            <ellipse cx="6.4" cy="7.4" rx="1.9" ry="2.6" fill="currentColor" stroke="none" />
            <path d="M11.6 7.2 H15.6 Q15 10.2 13.6 10.2 Q12.2 10.2 11.6 7.2 Z" fill="currentColor" stroke="none" />
          </>
        );
      case 'maniac':
        return (
          <>
            <ellipse cx="6.5" cy="7.2" rx="1.1" ry="1.7" fill="currentColor" stroke="none" />
            <ellipse cx="13.5" cy="7.2" rx="1.1" ry="1.7" fill="currentColor" stroke="none" />
            <ellipse cx="6.5" cy="7.2" rx="2" ry="2.6" fill="none" stroke="currentColor" strokeWidth="0.9" />
            <ellipse cx="13.5" cy="7.2" rx="2" ry="2.6" fill="none" stroke="currentColor" strokeWidth="0.9" />
          </>
        );
      default:
        return (
          <>
            <ellipse cx="6.5" cy="7.2" rx="1.9" ry="2.7" fill="currentColor" stroke="none" />
            <ellipse cx="13.5" cy="7.2" rx="1.9" ry="2.7" fill="currentColor" stroke="none" />
          </>
        );
    }
  })();

  const mouth = (() => {
    switch (emotion) {
      case 'happy':
        return <path d="M5.4 13.2 Q10 16.8 14.6 13.2 Q10 15 5.4 13.2 Z" fill="currentColor" stroke="none" />;
      case 'sad':
        return <path d="M5.6 15.4 Q10 11.8 14.4 15.4 Q10 13.6 5.6 15.4 Z" fill="currentColor" stroke="none" />;
      case 'angry':
        return <path d="M4.6 15.6 Q10 12.6 15.4 15.6 Q10 14.2 4.6 15.6 Z" fill="currentColor" stroke="none" />;
      case 'maniac':
        return <path d="M3.6 13.6 Q10 19 16.4 13.6 Q10 16.2 3.6 13.6 Z" fill="currentColor" stroke="none" />;
      case 'sceptic':
      case 'sus':
        return <path d="M7.4 14.6 H12.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />;
      default:
        return <rect x="7" y="13.6" width="6" height="1.7" rx="0.85" fill="currentColor" stroke="none" />;
    }
  })();

  return (
    <svg viewBox="0 0 20 20" className="h-5 w-5">
      {eyes}
      {mouth}
    </svg>
  );
};

export const GamePage: React.FC = () => {
  const user = useCampaignStore((s) => s.user);
  const setActiveTab = useCampaignStore((s) => s.setActiveTab);

  const isDm = user?.role === 'dm';
  const selfPlayerId = (user?.role === 'player' ? user.playerId : null) as GamePlayerId | null;

  // FPS комнаты — в общую телеметрию: по этим числам видно, помогла ли правка
  // рендера, и на каких устройствах кадр всё ещё не влезает.
  useFpsProbe(true);

  const {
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
    sendRadioUse,
    sendRadioTune,
    sendRadioClose,
    sendPinOpen,
    sendPinPress,
    sendPinClose,
    sendLockReset,
    sendTvClaim,
    sendTvRelease,
    sendTvEmote,
    sendTvSay,
    sendTvLook,
    sendTvMove,
    sendSay,
  } = useGameSocket(true);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const rendererRef = useRef<GameRenderer | null>(null);
  const sendMoveRef = useRef(sendMove);
  sendMoveRef.current = sendMove;
  const sendDmMoveRef = useRef(sendDmMove);
  sendDmMoveRef.current = sendDmMove;

  const [notice, setNotice] = useState<{ id: number; text: string } | null>(null);
  const audioRef = useRef<GameAudio | null>(null);
  const lastCellRef = useRef<{ x: number; y: number } | null>(null);
  const wallHitRef = useRef(0);

  // Отправители живут в ref: движок создаётся один раз и не должен
  // пересоздаваться из-за нового замыкания сокета.
  const sendTvClaimRef = useRef(sendTvClaim);
  sendTvClaimRef.current = sendTvClaim;
  const sendTvLookRef = useRef(sendTvLook);
  sendTvLookRef.current = sendTvLook;
  const sendTvSayRef = useRef(sendTvSay);
  sendTvSayRef.current = sendTvSay;
  const sendTvMoveRef = useRef(sendTvMove);
  sendTvMoveRef.current = sendTvMove;
  const sendSayRef = useRef(sendSay);
  sendSayRef.current = sendSay;
  const sendDmTeleportRef = useRef(sendDmTeleport);
  sendDmTeleportRef.current = sendDmTeleport;
  const sendDmKillRef = useRef(sendDmKill);
  sendDmKillRef.current = sendDmKill;

  // ---------------------------------------------------------- чат и телевизор
  // Телевизор слушается только под контролем мастера: выключенный в чат не
  // пускает — сначала ЛКМ по корпусу.
  const tvControlled = tv?.phase === 'on' || tv?.phase === 'waking';

  /*
   * Панель мастера у кубика: клик по кубу игрока — выбор, справа по центру
   * появляются «Телепорт» и «Убить». Перенос выбирает клетку на карте.
   */
  const [selectedCube, setSelectedCube] = useState<GameCubeId | null>(null);
  const [teleportMode, setTeleportMode] = useState(false);
  const selectedCubeRef = useRef<GameCubeId | null>(null);
  selectedCubeRef.current = selectedCube;
  const teleportModeRef = useRef(false);
  teleportModeRef.current = teleportMode;

  const clearCubeSelection = useCallback(() => {
    setTeleportMode(false);
    setSelectedCube(null);
  }, []);

  /*
   * Перспектива мастера. Сверху — маленькая панель с тремя кубами: клик
   * переводит взгляд в выбранный куб (камера и маска обзора как у игрока),
   * плитка сворачивается в одну с крестиком — возврат в наблюдателя. Ничего
   * переключать и ждать не нужно.
   */
  const [perspectiveCube, setPerspectiveCube] = useState<GameCubeId | null>(null);
  const perspectiveCubeRef = useRef<GameCubeId | null>(null);
  perspectiveCubeRef.current = perspectiveCube;

  /** Короткая строка снизу: что произошло и почему. */
  const flashNotice = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setNotice({ id, text });
    setTimeout(() => setNotice((current) => (current?.id === id ? null : current)), 2_800);
  }, []);

  /*
   * Радио и кодовый замок. Кнопка взаимодействия появляется сверху, когда
   * кубик подошёл: у радио — чтобы включить передачу, у замка — чтобы открыть
   * матрицу. Матрицу видит только тот, кто её открыл; мастер смотрит журнал
   * нажатий по клику на панель замка. Работает одинаково у игрока и у мастера:
   * кнопка, клавиша E или клик по самой мебели.
   */
  /*
   * Кто действует у мебели. У игрока это свой кубик, у мастера — сначала
   * выбранный, а если он ничего не выбрал, то тот, кто уже стоит у мебели:
   * мастер подогнал куб к радио или к замку и просто ткнул в мебель, ему не
   * нужно помнить про выбор. Игрок действует только своим кубиком.
   */
  const cubeNear = useCallback(
    (predicate: (cell: { x: number; y: number }) => boolean): GameCubeId | null => {
      const near = players.filter((player) => predicate(player.cell));
      if (near.length === 0) return null;
      if (isDm) {
        // В перспективе куба действует тот куб, чьими глазами мастер смотрит.
        if (perspectiveCube !== null && near.some((player) => player.playerId === perspectiveCube)) {
          return perspectiveCube;
        }
        if (selectedCube !== null && near.some((player) => player.playerId === selectedCube)) {
          return selectedCube;
        }
        return near[0].playerId;
      }
      if (selfPlayerId === null) return null;
      return near.some((player) => player.playerId === selfPlayerId) ? selfPlayerId : null;
    },
    [players, isDm, selectedCube, perspectiveCube, selfPlayerId]
  );

  /** Кубик, который стоит у радио: за него мастер и открывает интерфейс. */
  const radioActor = useMemo(() => cubeNear(isNearRadio), [cubeNear]);
  /** Кто сидит за радио прямо сейчас (по серверу). */
  const radioBy = radio?.by ?? null;
  const [dmRadioOpen, setDmRadioOpen] = useState(false);
  const [tuneChannel, setTuneChannel] = useState(0);
  // Интерфейс радио открыт у того, кто его открыл: у игрока — за свой кубик, у
  // мастера — по клику на корпус, даже если за радио никто не сидит.
  const radioOpen = isDm ? dmRadioOpen : radioBy !== null && radioBy === selfPlayerId;
  /**
   * Сессия за радио — своя у этого клиента. Мастер, который просто смотрит
   * (никого у радио или сессия чужого кубика), ничего не крутит и, главное, не
   * закрывает чужую передачу своей кнопкой «выйти».
   */
  const radioOwned = isDm
    ? radioBy !== null && radioBy === radioActor
    : radioBy !== null && radioBy === selfPlayerId;
  const radioReadOnly = !radioOwned;
  const lockActor = useMemo(() => cubeNear(isNearLockPad), [cubeNear]);
  /**
   * Знак «?» у мебели видят все, кто к ней подошёл: мебель больше никого не
   * «держит». Кто первый нажал — тот и сидит в интерфейсе, а второму нажатие
   * просто ничего не отвечает.
   */
  const nearRadio = radioActor !== null;
  const nearLock = lockActor !== null;

  /*
   * Время тикает раз в полсекунды: по нему считаются и остаток передачи, и
   * сама занятость радио. Раньше брался флаг из снапшота, и если он приходил
   * из прошлого состояния, кнопка навсегда застревала в «Радио говорит…».
   */
  const [clockNow, setClockNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);
  const serverNow = clockNow + clockOffset;
  // Свежие значения для горячих клавиш: таймер тикает раз в полсекунды, а
  // нажатие должно видеть готовность кубика в это же мгновение.
  const playersRef = useRef(players);
  playersRef.current = players;
  const clockOffsetRef = useRef(clockOffset);
  clockOffsetRef.current = clockOffset;
  const lockSolved = Boolean(lock?.solved);
  const pinOwner = lock?.owner != null && lock.owner === selfPlayerId;

  /** Матрица пересобирается при каждом открытии: два раза одна и та же — скучно. */
  const [pinSeed, setPinSeed] = useState(0);
  const pinMatrix = useMemo(() => buildPinMatrix(pinSeed + 1), [pinSeed]);
  const [lockPanelOpen, setLockPanelOpen] = useState(false);
  // Мастер видит матрицу, только когда открыл её сам: у игрока — своя, у него — своя.
  const [dmPinOpen, setDmPinOpen] = useState(false);
  const pinOpen = isDm ? dmPinOpen && !lockSolved : pinOwner && !lockSolved;
  /** Сессия у панели своя: у игрока — своя, у мастера — за названный кубик. */
  const pinOwned = isDm ? lock?.owner != null && lock.owner === lockActor : pinOwner;
  const pinOpenRef = useRef(false);
  pinOpenRef.current = pinOpen;
  const lockPanelRef = useRef(false);
  lockPanelRef.current = lockPanelOpen;

  const openPin = useCallback(
    (forCube?: GameCubeId) => {
      // Кубик можно назвать прямо: по «?» на карте мастер действует именно им.
      const actor = forCube ?? lockActor;
      // За панелью уже сидит другой кубик — у второго нажатие не отвечает
      // ничем: ни панели, ни отказа. Мастер вправе открыть матрицу заново.
      const taken = lock?.owner != null && lock.owner !== actor;
      if (!isDm && taken) return;
      if (isDm) setDmPinOpen(true);
      // Мастеру без кубика у панели открывать на сервере нечего — он смотрит.
      if (actor === null) return;
      setPinSeed((seed) => seed + 1);
      // Имя кубика нужно мастеру: у игрока сервер и так знает, кто стучится.
      sendPinOpen(isDm ? actor : undefined);
    },
    [isDm, lock?.owner, lockActor, sendPinOpen]
  );

  /** Мастер смотрит панель и без сессии: тогда нажатия никуда не идут. */
  const noopPinPress = useCallback(() => {}, []);

  const closePin = useCallback(() => {
    setDmPinOpen(false);
    // Мастер, который только смотрел, чужой ввод не обрывает.
    if (!pinOwned) return;
    sendPinClose();
  }, [pinOwned, sendPinClose]);

  /** Открыть радио: сессия живёт, пока игрок в интерфейсе. */
  const openRadio = useCallback(
    (forCube?: GameCubeId) => {
      const actor = forCube ?? radioActor;
      // Чужой уже крутит шкалу — второй сессии не будет, сервер ответит `busy`.
      // Мастеру и в этом случае есть что посмотреть: он открывает интерфейс себе.
      if (radioBy !== null && radioBy !== actor) {
        if (isDm) setDmRadioOpen(true);
        return;
      }
      setTuneChannel(radio?.channel ?? 0);
      if (isDm) setDmRadioOpen(true);
      // За шкалой уже сидит другой кубик — у второго нажатие молчит.
      if (actor === null) return;
      sendRadioUse(isDm ? actor : undefined);
    },
    [radioActor, radioBy, radio?.channel, isDm, sendRadioUse]
  );

  /** Выйти из радио — оно гаснет и замолкает. */
  const closeRadio = useCallback(() => {
    setDmRadioOpen(false);
    // Чужую сессию не закрываем: мастер мог просто смотреть на корпус.
    if (!radioOwned) return;
    sendRadioClose();
  }, [radioOwned, sendRadioClose]);

  /** Крутим шкалу: интерфейс отзывается сразу, сервер подтверждает канал. */
  const tuneRadio = useCallback(
    (next: number) => {
      // В режиме просмотра шкала не крутится вовсе — панель и не даст.
      if (!radioOwned) return;
      setTuneChannel(next);
      sendRadioTune(next);
    },
    [radioOwned, sendRadioTune]
  );

  /**
   * Готов ли свой кубик к действию прямо сейчас. Это тот же личный таймер,
   * что у шага: знак «?» у мебели появляется вместе с ним, а клавиша
   * взаимодействия в кд молчит — совсем как «?» у барьера.
   */
  const moveReadyNow = useCallback((): boolean => {
    if (selfPlayerId === null) return true;
    const me = playersRef.current.find((player) => player.playerId === selfPlayerId);
    return !me || me.readyAt <= Date.now() + clockOffsetRef.current;
  }, [selfPlayerId]);

  /**
   * Взаимодействие с тем, что рядом: знак «?» на карте и клавиша — больше
   * ничего. Живёт по тому же личному кд, что и шаг: пока кубик не готов,
   * кнопки нет и нажатие ничего не делает — совсем как «?» у барьера.
   */
  const interact = useCallback(
    (what: 'radio' | 'lock' | 'auto' = 'auto', forCube?: GameCubeId) => {
      // Кто подошёл — тот и нажимает: мебель никого не держит. Мастеру она
      // открывается и без кубика рядом — он смотрит интерфейс себе.
      const lockReach = nearLock || (isDm && what === 'lock');
      const radioReach = nearRadio || (isDm && what === 'radio');
      // Игрок в кд шага не взаимодействует: кнопки в этот момент на карте нет.
      if (!isDm && !moveReadyNow()) return;
      if (what !== 'radio' && lockReach && !lockSolved) {
        openPin(forCube);
        return;
      }
      if (what !== 'lock' && radioReach) {
        openRadio(forCube);
      }
    },
    [isDm, lockSolved, moveReadyNow, nearLock, nearRadio, openPin, openRadio]
  );
  const interactRef = useRef(interact);
  interactRef.current = interact;
  const radioActorRef = useRef(radioActor);
  radioActorRef.current = radioActor;
  const lockActorRef = useRef(lockActor);
  lockActorRef.current = lockActor;
  const openPinRef = useRef(openPin);
  openPinRef.current = openPin;
  const radioOpenRef = useRef(radioOpen);
  radioOpenRef.current = radioOpen;
  const closeRadioRef = useRef(closeRadio);
  closeRadioRef.current = closeRadio;
  const tuneRadioRef = useRef(tuneRadio);
  tuneRadioRef.current = tuneRadio;
  const tuneChannelRef = useRef(tuneChannel);
  tuneChannelRef.current = tuneChannel;

  // Замок открыли (или сбросили) — матрица мастера закрывается сама.
  useEffect(() => {
    if (lockSolved) setDmPinOpen(false);
  }, [lockSolved]);


  /*
   * Перелёт телевизора: мастер жмёт «Движение» и указывает точку на карте —
   * не клетку. Корпус летит туда две секунды, позицию хранит сервер.
   */
  const [tvMoveMode, setTvMoveMode] = useState(false);
  const tvMoveModeRef = useRef(false);
  tvMoveModeRef.current = tvMoveMode;

  const [inputMode, setInputMode] = useState<'off' | 'tv' | 'player'>('off');
  const [draft, setDraft] = useState('');
  const [, setPaintTick] = useState(0);
  const draftRef = useRef('');
  const colorsRef = useRef<string[]>([]);
  const activeColorRef = useRef<string>(TV_TEXT_COLORS[0]);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const inputModeRef = useRef<'off' | 'tv' | 'player'>('off');
  inputModeRef.current = inputMode;
  const tvControlledRef = useRef(false);
  tvControlledRef.current = tvControlled;
  // Колбэк эмоции в ref: эффект с клавиатурой вешается один раз на isDm.
  const sendTvEmoteRef = useRef(sendTvEmote);
  sendTvEmoteRef.current = sendTvEmote;

  const closeInput = useCallback(() => {
    setInputMode('off');
    setDraft('');
    draftRef.current = '';
    colorsRef.current = [];
    setPaintTick((tick) => tick + 1);
    inputRef.current?.blur();
  }, []);

  const openInput = useCallback(() => {
    if (inputModeRef.current !== 'off') return;
    // Мастер говорит голосом телевизора — только под его контролем.
    if (isDm && !tvControlledRef.current) return;
    draftRef.current = '';
    colorsRef.current = [];
    activeColorRef.current = TV_TEXT_COLORS[0];
    setDraft('');
    setInputMode(isDm ? 'tv' : 'player');
  }, [isDm]);

  /** Куски текста для сервера: одинаковые соседние цвета склеиваются в один. */
  const buildRuns = useCallback((): GameTextRun[] => {
    const text = draftRef.current;
    const colors = colorsRef.current;
    const runs: GameTextRun[] = [];
    for (let index = 0; index < text.length; index += 1) {
      const color = colors[index] ?? TV_TEXT_COLORS[0];
      const last = runs[runs.length - 1];
      if (last && last.color === color) last.text += text[index];
      else runs.push({ text: text[index], color });
    }
    return runs;
  }, []);

  const submitDraft = useCallback(() => {
    const mode = inputModeRef.current;
    if (mode === 'off') return;
    const raw = draftRef.current;
    if (!raw.trim()) {
      // Пустое сообщение закрывает чат — и у телевизора, и у игрока.
      closeInput();
      return;
    }
    if (mode === 'tv') sendTvSayRef.current(buildRuns());
    else sendSayRef.current(raw.trim());
    closeInput();
  }, [buildRuns, closeInput]);

  /** Правка текста: цвета едут вместе с буквами (вставка/удаление/замена). */
  const handleDraftChange = useCallback(
    (event: React.ChangeEvent<HTMLTextAreaElement>) => {
      const limit = inputModeRef.current === 'tv' ? GAME_TV_TEXT_MAX_CHARS : PLAYER_CHAT_MAX_CHARS;
      const next = event.target.value.slice(0, limit);
      const prev = draftRef.current;

      if (inputModeRef.current === 'tv') {
        const colors = colorsRef.current;
        if (colors.length !== prev.length) {
          colorsRef.current = Array.from({ length: next.length }, () => activeColorRef.current);
        } else {
          let start = 0;
          const max = Math.min(prev.length, next.length);
          while (start < max && prev[start] === next[start]) start += 1;
          let endPrev = prev.length;
          let endNext = next.length;
          while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
            endPrev -= 1;
            endNext -= 1;
          }
          colorsRef.current = [
            ...colors.slice(0, start),
            ...Array.from({ length: Math.max(0, endNext - start) }, () => activeColorRef.current),
            ...colors.slice(endPrev),
          ];
        }
      } else {
        colorsRef.current = [];
      }

      draftRef.current = next;
      setDraft(next);
    },
    []
  );

  /** Красим только выделенное: без выделения цвет станет цветом новых букв. */
  const paintSelection = useCallback((color: string) => {
    activeColorRef.current = color;
    const element = inputRef.current;
    if (!element) return;
    const start = element.selectionStart ?? 0;
    const end = element.selectionEnd ?? 0;
    if (start !== end) {
      const colors = colorsRef.current;
      for (let index = start; index < end && index < colors.length; index += 1) colors[index] = color;
    }
    setPaintTick((tick) => tick + 1);
  }, []);

  /** Тот же текст, но цветными кусками — подложка под прозрачным полем ввода. */
  const buildSpans = (text: string, colors: string[]): Array<{ text: string; color: string }> => {
    const spans: Array<{ text: string; color: string }> = [];
    for (let index = 0; index < text.length; index += 1) {
      const color = colors[index] ?? TV_TEXT_COLORS[0];
      const last = spans[spans.length - 1];
      if (last && last.color === color) last.text += text[index];
      else spans.push({ text: text[index], color });
    }
    return spans;
  };

  // Фокус в строке ввода: без него чат открыт, но печатать некуда.
  useEffect(() => {
    if (inputMode === 'off') return;
    const element = inputRef.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, [inputMode]);

  // Телевизор на экране, взгляд глаз и реплики игроков — всё уходит в движок.
  useEffect(() => {
    rendererRef.current?.setTv(tv ?? null);
  }, [tv]);

  // Радио, замок и сущность — такие же источники картинки, как телевизор.
  useEffect(() => {
    rendererRef.current?.setRadio(radio ?? null);
  }, [radio]);

  // Пока этот клиент сидит в интерфейсе радио, морзянка на карте ему не мигает:
  // иначе лампа просвечивала бы сквозь затемнение позади панели.
  useEffect(() => {
    rendererRef.current?.setRadioFocus(radioOpen);
  }, [radioOpen]);

  useEffect(() => {
    rendererRef.current?.setLock(lock ?? null);
  }, [lock]);

  useEffect(() => {
    rendererRef.current?.setEntity(entity ?? null);
  }, [entity]);

  // Выбранный куб и режим телепорта — это состояние движка, не React-рендера.
  useEffect(() => {
    rendererRef.current?.setSelectedCube(selectedCube);
  }, [selectedCube]);

  useEffect(() => {
    rendererRef.current?.setTeleportMode(teleportMode);
  }, [teleportMode]);

  // Прицел перелёта живёт на канвасе: пунктир, призрак корпуса и перекрестие.
  useEffect(() => {
    rendererRef.current?.setTvMoveMode(tvMoveMode);
  }, [tvMoveMode]);

  // Контроль отпущен — прицел убираем: выбирать точку уже не для чего.
  useEffect(() => {
    if (tvMoveMode && !tvControlled) setTvMoveMode(false);
  }, [tvMoveMode, tvControlled]);

  // Перспектива — состояние движка: камера и маска переезжают к выбранному кубу.
  useEffect(() => {
    rendererRef.current?.setPerspective(isDm ? perspectiveCube : null);
  }, [isDm, perspectiveCube]);

  /*
   * Игрок зашёл на сайт, пока мастер смотрел его глазами, — мастера тут же
   * возвращает в наблюдателя: чужой кубик в руках у живого игрока не держим.
   * Пока игрок в сети, его куб в панели не выбирается.
   */
  useEffect(() => {
    if (!isDm || perspectiveCube === null) return;
    const target = players.find((player) => player.playerId === perspectiveCube);
    if (target?.online) {
      setPerspectiveCube(null);
      flashNotice(`кубик ${perspectiveCube} в сети — снова наблюдатель`);
    }
  }, [isDm, players, perspectiveCube, flashNotice]);

  // Куб ушёл из комнаты — перспективу закрываем, смотреть больше не из чего.
  useEffect(() => {
    if (perspectiveCube === null) return;
    if (!players.some((player) => player.playerId === perspectiveCube)) setPerspectiveCube(null);
  }, [players, perspectiveCube]);

  // Сервер подтвердил перенос: кубик летит маленькой кометой на новую клетку,
  // а панель закрывается — действие сделано.
  useEffect(() => {
    if (!teleport) return;
    rendererRef.current?.triggerTeleport(teleport.payload);
    clearCubeSelection();
  }, [teleport, clearCubeSelection]);

  // Кубик исчез из комнаты — панель закрываем, чтобы не жать в пустоту.
  // Погасший куб (игрок не в сети или свернул вкладку) остаётся доступен:
  // перенос и разряд мастеру это не мешает.
  useEffect(() => {
    if (selectedCube === null) return;
    if (!players.some((player) => player.playerId === selectedCube)) clearCubeSelection();
  }, [players, selectedCube, clearCubeSelection]);

  useEffect(() => {
    if (!tvLook) return;
    rendererRef.current?.applyTvLook(tvLook.look.x, tvLook.look.y);
  }, [tvLook]);

  useEffect(() => {
    if (!chat) return;
    rendererRef.current?.pushChat(chat.entry);
  }, [chat]);

  // Мастер отпустил контроль — строку ввода закрываем, чтобы не печатать в пустоту.
  useEffect(() => {
    if (inputMode === 'tv' && !tvControlled) closeInput();
  }, [inputMode, tvControlled, closeInput]);

  const exit = () => setActiveTab(isDm ? 'dm' : 'character');

  // Движок живёт всё время, пока открыта вкладка.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const renderer = new GameRenderer({
      canvas,
      isDm,
      selfPlayerId,
      // Игрок двигает свой кубик; мастер — тот, по чьей стрелке кликнул.
      onMove: (dir: GameDir, playerId?: GameCubeId) => {
        if (playerId) sendDmMoveRef.current(playerId, dir);
        else sendMoveRef.current(dir);
      },
      // Мастер кликнул по корпусу — берём телевизор под контроль.
      onTvClick: () => sendTvClaimRef.current(),
      // Мастер кликнул по кубику игрока — панель действий справа.
      onCubeClick: (playerId: GameCubeId) => {
        setTeleportMode(false);
        setSelectedCube((current) => (current === playerId ? null : playerId));
      },
      // Клик по допустимой клетке в режиме телепорта — перенос.
      onTeleportTarget: (cell: GameCell) => {
        const target = selectedCubeRef.current;
        if (target === null) return;
        setTeleportMode(false);
        sendDmTeleportRef.current(target, cell);
      },
      // Клик мимо (или Esc) — из режима телепорта выходим, куб остаётся выбран.
      onTeleportCancel: () => setTeleportMode(false),
      // Клик по точке карты в режиме перелёта — телевизор летит туда.
      onTvMoveTarget: (point: { x: number; y: number }) => {
        setTvMoveMode(false);
        sendTvMoveRef.current(point.x, point.y);
      },
      // Клик за краем карты — отмена, корпус остаётся на месте.
      onTvMoveCancel: () => setTvMoveMode(false),
      onTvLook: (x: number, y: number) => sendTvLookRef.current(x, y),
      // Писк голоса на каждой напечатанной букве: его слышат все, кто видит экран.
      onTvBeep: (index: number, emotion: GameTvEmotion) => audioRef.current?.playTvBeep(emotion, index),
      // Морзянка радио: точка звонче, тире ниже — как и мигает лампочка.
      // Тот, кто сидит в интерфейсе радио, морзянку не слышит: он занят
      // поиском волны, а передачу слушает второй игрок по карте.
      onRadioSignal: (_index: number, tone: 'dot' | 'dash') => {
        if (radioOpenRef.current) return;
        audioRef.current?.playMorse(tone);
      },
      // Голос сущности: тот же писк, что у телевизора, только грубее.
      onEntityBeep: (index: number) => audioRef.current?.playEntityBeep(index),
      // Клик по панели замка у мастера — журнал ввода справа, не взаимодействие:
      // матрицу он открывает знаком «?» у кубика. У игрока панель — только
      // корпус на карте, нажимается знак.
      onLockClick: () => {
        if (isDm) setLockPanelOpen((open) => !open);
      },
      // Клик по корпусу радио у мастера — только посмотреть: корпус, шкала,
      // экранчик. Взаимодействие — знак «?» на карте или клавиша.
      onRadioClick: () => {
        if (isDm) setDmRadioOpen((open) => !open);
      },
      // «?» на месте стрелки у мебели: интерфейс открывается, кубик стоит.
      onInteract: (what, playerId) => interactRef.current(what, playerId),
    });
    rendererRef.current = renderer;
    // Движок новый — возвращаем ему текущую перспективу мастера.
    renderer.setPerspective(isDm ? perspectiveCubeRef.current : null);
    renderer.start();
    return () => {
      renderer.destroy();
      rendererRef.current = null;
    };
  }, [isDm, selfPlayerId]);

  // Звук живёт только здесь: ушли из комнаты — тишина. Каждый слышит своё,
  // фон тихий и играет всё время, пока вкладка открыта.
  useEffect(() => {
    const audio = new GameAudio();
    audioRef.current = audio;
    audio.start();
    return () => {
      audio.fadeOutAndStop();
      audioRef.current = null;
    };
  }, []);

  // Свой шаг: клетка сменилась ровно на одну. Прыжок на спавн после смерти —
  // не шаг, его озвучивает удар о стекло.
  useEffect(() => {
    if (selfPlayerId === null) return;
    const me = players.find((player) => player.playerId === selfPlayerId);
    if (!me) return;
    const previous = lastCellRef.current;
    lastCellRef.current = me.cell;
    if (isSingleStep(previous, me.cell)) audioRef.current?.playMove();
  }, [players, selfPlayerId]);

  // Своя смерть о стекло.
  useEffect(() => {
    if (!shatter || selfPlayerId === null) return;
    if (shatter.id === wallHitRef.current) return;
    wallHitRef.current = shatter.id;
    if (shatter.payload.playerId === selfPlayerId) audioRef.current?.playWallDamage();
  }, [shatter, selfPlayerId]);

  // Порядок важен: если `shatter` и `players` придут в одном рендере, смерть
  // должна зарегистрироваться раньше — иначе позиция уже отбросит куб на спавн
  // и анимация поедет в барьер из точки возрождения.
  useEffect(() => {
    if (shatter) rendererRef.current?.triggerShatter(shatter.payload);
  }, [shatter]);

  useEffect(() => {
    rendererRef.current?.setPlayers(players);
  }, [players]);

  useEffect(() => {
    rendererRef.current?.setClockOffset(clockOffset);
  }, [clockOffset]);

  useEffect(() => {
    if (!denied) return;
    const text = DENY_TEXT[denied.reason] ?? 'Шаг невозможен';
    setNotice({ id: denied.id, text });
    const timer = setTimeout(() => {
      setNotice((current) => (current?.id === denied.id ? null : current));
    }, 2400);
    return () => clearTimeout(timer);
  }, [denied]);

  // Выход по Esc, шаг с клавиатуры и запрет прокрутки страницы под чёрным полем.
  useEffect(() => {
    // Стрелки — по `key`, латиница — по `code`: так WASD работает и в русской
    // раскладке (там те же физические клавиши дают «ц», «ф», «ы», «в»).
    const stepByKey: Record<string, GameDir | undefined> = {
      ArrowUp: 'n',
      ArrowRight: 'e',
      ArrowDown: 's',
      ArrowLeft: 'w',
      KeyW: 'n',
      KeyD: 'e',
      KeyS: 's',
      KeyA: 'w',
    };
    // Мастер меняет морду телевизора цифрами 1…7 — в том же порядке, что и
    // квадраты в панели. По `code`, а не по `key`: на русской раскладке цифры
    // те же, а Shift+1 дал бы «D».
    const emotionByKey: Record<string, GameTvEmotion | undefined> = {};
    GAME_TV_EMOTIONS.forEach((emotion, index) => {
      emotionByKey[`Digit${index + 1}`] = emotion;
      emotionByKey[`Numpad${index + 1}`] = emotion;
    });

    const onKeyDown = (event: KeyboardEvent) => {
      // В строке ввода свои правила: Enter отправляет, Esc закрывает чат,
      // стрелки двигают каретку, а не кубик. Пока чат открыт, никаких горячих
      // клавиш — иначе «1» в тексте меняла бы морду телевизора.
      if (inputModeRef.current !== 'off') {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeInput();
        }
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) {
        return;
      }
      if (isDm && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const emotion = emotionByKey[event.code];
        if (emotion && tvControlledRef.current) {
          event.preventDefault();
          sendTvEmoteRef.current(emotion);
          return;
        }
      }

      // Esc первым делом снимает режим телепорта, потом выбор кубика,
      // и только потом уводит из комнаты — чтобы не вылетать случайно.
      if (event.key === 'Escape') {
        event.preventDefault();
        if (pinOpenRef.current) {
          closePin();
          return;
        }
        if (radioOpenRef.current) {
          closeRadioRef.current();
          return;
        }
        if (lockPanelRef.current) {
          setLockPanelOpen(false);
          return;
        }
        if (tvMoveModeRef.current) {
          setTvMoveMode(false);
          return;
        }
        if (teleportModeRef.current) {
          setTeleportMode(false);
          return;
        }
        if (selectedCubeRef.current !== null) {
          clearCubeSelection();
          return;
        }
        if (perspectiveCubeRef.current !== null) {
          setPerspectiveCube(null);
          return;
        }
        setActiveTab(isDm ? 'dm' : 'character');
        return;
      }
      // Пока открыт интерфейс мебели, экран занят им: ни шага, ни чата —
      // только Esc и стрелки настройки. Иначе кубик уходил бы от мебели вслепую.
      if (pinOpenRef.current) return;
      if (radioOpenRef.current) {
        if (event.key === 'ArrowLeft') {
          event.preventDefault();
          tuneRadioRef.current((tuneChannelRef.current + GAME_RADIO_CHANNELS - 1) % GAME_RADIO_CHANNELS);
          return;
        }
        if (event.key === 'ArrowRight') {
          event.preventDefault();
          tuneRadioRef.current((tuneChannelRef.current + 1) % GAME_RADIO_CHANNELS);
        }
        return;
      }
      // E (и русская У) — та же кнопка взаимодействия, что и знак «?»: у
      // мебели работает всегда, даже если кнопку не заметили, и так же
      // подчиняется личному кд шага. Шаг в сторону знака делает то же самое
      // в рендерере: там, где стоит «?», стрелки нет.
      if (!event.ctrlKey && !event.metaKey && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === 'e' || key === 'у') {
          event.preventDefault();
          interactRef.current();
          return;
        }
      }
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        openInput();
        return;
      }
      // У мастера-наблюдателя ход только мышью: клавиши ему ничего не двигают.
      // А вот в перспективе куба он ходит им же — как игрок, без своего аккаунта.
      if (isDm && perspectiveCubeRef.current === null) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const dir = stepByKey[event.code] ?? stepByKey[event.key];
      if (dir) {
        event.preventDefault();
        rendererRef.current?.press(dir);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isDm, setActiveTab, openInput, closeInput, clearCubeSelection, closePin]);

  return (
    <div className="fixed inset-0 z-[120] bg-black select-none overflow-hidden">
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full block touch-none" />

      {/* Возврат в обычное меню: едва заметная стрелка, загорается под курсором. */}
      <button
        type="button"
        onClick={exit}
        title="Назад в меню (Esc)"
        aria-label="Назад в меню"
        className="group absolute top-4 left-4 z-10 flex h-10 w-10 items-center justify-center text-white/15 transition-all duration-300 hover:text-white focus-visible:text-white focus-visible:outline-none"
      >
        {/* Ореол загорается только под курсором. */}
        <span className="pointer-events-none absolute inset-0 rounded-full bg-white/0 blur-md transition-colors duration-300 group-hover:bg-white/10" />
        <ArrowLeft
          className="h-5 w-5 transition-all duration-300 group-hover:drop-shadow-[0_0_10px_rgba(255,255,255,0.75)] group-hover:-translate-x-0.5"
          strokeWidth={1.4}
        />
      </button>

      {/*
        Панель взгляда мастера: три куба сверху по центру. Клик — смотрим
        глазами куба; панель сворачивается в одну плитку с крестиком, крестик
        возвращает в наблюдателя. Куб игрока, который сейчас в сети, выбрать
        нельзя: чужой кубик у живого игрока не отбираем.
      */}
      {isDm && (
        <div className="absolute top-4 left-1/2 z-20 -translate-x-1/2">
          {perspectiveCube === null ? (
            <div className="flex items-stretch gap-1 border border-white/10 bg-black/55 p-1 backdrop-blur-sm">
              <span className="flex items-center px-2 text-[8px] uppercase tracking-[0.32em] text-white/30">
                взгляд
              </span>
              {players.map((player) => {
                const busy = player.online;
                return (
                  <button
                    key={player.playerId}
                    type="button"
                    disabled={busy}
                    onClick={() => setPerspectiveCube(player.playerId)}
                    title={
                      busy
                        ? `Кубик ${player.playerId} в сети — взгляд занят`
                        : `Смотреть глазами кубика ${player.playerId}`
                    }
                    aria-label={`Перспектива кубика ${player.playerId}`}
                    className={`group relative flex h-9 w-9 items-center justify-center border transition-all duration-200 ${
                      busy
                        ? 'cursor-not-allowed border-white/10 opacity-30'
                        : 'border-white/15 hover:border-white/70 hover:bg-white/5'
                    }`}
                  >
                    <span
                      className="h-3.5 w-3.5 transition-transform duration-200 group-hover:scale-110"
                      style={{ background: player.color, boxShadow: `0 0 12px ${player.color}99` }}
                    />
                    <span className="absolute bottom-0 right-1 text-[7px] tabular-nums text-white/30">
                      {player.playerId}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setPerspectiveCube(null)}
              title="Вернуться в наблюдателя (Esc)"
              className="group flex h-11 items-center gap-2.5 border border-white/60 bg-black/70 px-2.5 backdrop-blur-sm transition-all duration-200 hover:border-white"
            >
              <span
                className="h-4 w-4"
                style={{
                  background: players.find((player) => player.playerId === perspectiveCube)?.color ?? '#ffffff',
                  boxShadow: '0 0 14px rgba(255,255,255,0.35)',
                }}
              />
              <span className="text-[10px] uppercase tracking-[0.22em] text-white/70">
                кубик {perspectiveCube}
              </span>
              <X className="h-3.5 w-3.5 text-white/45 transition-colors duration-200 group-hover:text-white" strokeWidth={1.6} />
            </button>
          )}
        </div>
      )}

      {/* Отказ сервера — короткая строка снизу. */}
      <div
        className={`pointer-events-none absolute left-1/2 -translate-x-1/2 transition-opacity duration-300 ${
          isDm && tvControlled ? 'bottom-32' : 'bottom-8'
        } ${notice ? 'opacity-100' : 'opacity-0'}`}
      >
        <div className="text-[11px] tracking-[0.14em] uppercase text-white/55 whitespace-nowrap">
          {notice?.text ?? ''}
        </div>
      </div>

      {/* Строка ввода: слева по центру. У мастера — голос телевизора,
          у игрока — реплика над своим кубиком. */}
      {inputMode !== 'off' && (
        <div className="absolute left-6 top-1/2 z-20 w-[min(46vw,440px)] -translate-y-1/2">
          <div className="mb-2 flex items-baseline justify-between text-[9px] uppercase tracking-[0.34em] text-white/30">
            <span>{inputMode === 'tv' ? 'голос' : 'сказать'}</span>
            {inputMode === 'player' && (
              <span className="tracking-[0.18em] text-white/25">
                {draft.length} / {PLAYER_CHAT_MAX_CHARS}
              </span>
            )}
          </div>

          <div className="border-b border-white/25 pb-2 transition-colors focus-within:border-white/60">
            <div className="relative">
              {inputMode === 'tv' && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-0 select-none whitespace-pre-wrap break-words text-[15px] leading-[1.55] tracking-[0.01em]"
                >
                  {buildSpans(draft, colorsRef.current).map((span, index) => (
                    <span key={`${index}-${span.color}`} style={{ color: span.color }}>
                      {span.text}
                    </span>
                  ))}
                </div>
              )}
              <textarea
                ref={inputRef}
                value={draft}
                rows={2}
                maxLength={inputMode === 'tv' ? GAME_TV_TEXT_MAX_CHARS : PLAYER_CHAT_MAX_CHARS}
                spellCheck={false}
                autoComplete="off"
                onChange={handleDraftChange}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    submitDraft();
                  } else if (event.key === 'Escape') {
                    event.preventDefault();
                    closeInput();
                  }
                }}
                className={`relative w-full resize-none bg-transparent text-[15px] leading-[1.55] tracking-[0.01em] outline-none ${
                  inputMode === 'tv' ? 'text-transparent caret-white' : 'text-white/85 caret-white placeholder:text-white/20'
                }`}
                placeholder=""
              />
            </div>
          </div>

          {inputMode === 'tv' && (
            <div className="mt-3 flex items-center gap-2">
              {TV_TEXT_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  aria-label={`Цвет ${color}`}
                  title="Покрасить выделенное"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => paintSelection(color)}
                  className="h-4 w-4 border transition-transform hover:scale-110"
                  style={{
                    borderColor: color,
                    backgroundColor: activeColorRef.current === color ? color : 'transparent',
                  }}
                />
              ))}
              <span className="ml-2 text-[9px] uppercase tracking-[0.22em] text-white/25">
                выдели и покрась
              </span>
            </div>
          )}

          <div className="mt-3 text-[9px] uppercase tracking-[0.26em] text-white/20">
            Enter — отправить · пусто — закрыть · Esc — отмена
          </div>
        </div>
      )}

      {/* Панель мастера: семь морд из пака и крестик освобождения контроля справа. */}
      {isDm && (
        <div
          className={`absolute bottom-10 left-1/2 z-20 -translate-x-1/2 transition-all duration-500 ${
            tvControlled ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-8 opacity-0'
          }`}
        >
          <div className="flex items-center gap-1.5 border border-white/15 bg-black/70 p-1.5 backdrop-blur-sm">
            {GAME_TV_EMOTIONS.map((emotion, index) => {
              const active = (tv?.emotion ?? 'natural') === emotion;
              return (
                <button
                  key={emotion}
                  type="button"
                  onClick={() => sendTvEmote(emotion)}
                  title={`${EMOTION_LABEL[emotion]} · ${index + 1}`}
                  aria-label={EMOTION_LABEL[emotion]}
                  aria-pressed={active}
                  className={`flex h-11 w-11 items-center justify-center border transition-all duration-200 ${
                    active
                      ? 'border-white bg-white text-black'
                      : 'border-white/20 text-white/55 hover:border-white/60 hover:text-white'
                  }`}
                >
                  <TvFaceIcon emotion={emotion} />
                </button>
              );
            })}

            <span className="ml-1.5 mr-1 text-[9px] uppercase tracking-[0.2em] text-white/25">1–7</span>

            <span className="mx-1 h-7 w-px bg-white/15" />

            {/* Освобождение контроля: телевизор засыпает и уходит в белый шум. */}
            <button
              type="button"
              onClick={() => {
                closeInput();
                sendTvRelease();
              }}
              title="Отпустить контроль"
              aria-label="Отпустить контроль"
              className="flex h-11 w-11 items-center justify-center border border-white/20 text-white/55 transition-all duration-200 hover:border-white/60 hover:text-white"
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
                <path d="M5 5 L15 15 M15 5 L5 15" />
              </svg>
            </button>

            {/* Движение: после крестика. Мастер указывает точку на карте —
                корпус летит туда ровно две секунды. */}
            <button
              type="button"
              onClick={() => {
                closeInput();
                setTeleportMode(false);
                setTvMoveMode((active) => !active);
              }}
              title="Движение — клик по любой точке карты"
              aria-label="Движение телевизора"
              aria-pressed={tvMoveMode}
              className={`flex h-11 w-11 items-center justify-center border transition-all duration-200 ${
                tvMoveMode
                  ? 'border-white bg-white text-black'
                  : 'border-white/20 text-white/55 hover:border-white/60 hover:text-white'
              }`}
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">
                <path d="M10 3.2v13.6M3.2 10h13.6" />
                <path d="M7.8 5.4 10 3.2l2.2 2.2M7.8 14.6 10 16.8l2.2-2.2M5.4 7.8 3.2 10l2.2 2.2M14.6 7.8 16.8 10l-2.2 2.2" />
              </svg>
            </button>
          </div>

          {/* Подсказка под панелью: куда жать и как отменить. */}
          <div className="mt-1.5 text-center text-[8px] uppercase tracking-[0.2em] text-white/30">
            {tvMoveMode ? 'точка на карте · Esc — отмена' : 'движение — в любую точку карты'}
          </div>
        </div>
      )}

      {/* Панель мастера у кубика: справа по центру, ровно две плитки —
          перенос на клетку и убийство разрядом. */}
      {isDm && selectedCube !== null && (
        <div className="absolute right-6 top-1/2 z-20 -translate-y-1/2 transition-all duration-300">
          <div className="flex w-[148px] flex-col gap-1.5 border border-white/15 bg-black/70 p-1.5 backdrop-blur-sm">
            <div className="flex items-center justify-between px-1 pb-0.5">
              <span className="text-[9px] uppercase tracking-[0.28em] text-white/35">
                кубик {selectedCube}
              </span>
              <span
                className="h-2 w-2"
                style={{ background: players.find((player) => player.playerId === selectedCube)?.color ?? '#ffffff' }}
              />
            </div>

            <button
              type="button"
              onClick={() => setTeleportMode((active) => !active)}
              aria-pressed={teleportMode}
              title="Перенести кубик на свободную клетку"
              className={`flex h-11 items-center gap-2.5 border px-2.5 text-[10px] uppercase tracking-[0.2em] transition-all duration-200 ${
                teleportMode
                  ? 'border-white bg-white text-black'
                  : 'border-white/20 text-white/60 hover:border-white/60 hover:text-white'
              }`}
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round">
                <circle cx="10" cy="10" r="2.4" />
                <path d="M10 2.5v3.2M10 14.3v3.2M2.5 10h3.2M14.3 10h3.2" />
              </svg>
              Телепорт
            </button>

            <button
              type="button"
              onClick={() => {
                const target = selectedCube;
                if (target === null) return;
                clearCubeSelection();
                sendDmKillRef.current(target);
              }}
              title="Убить кубик разрядом — он вернётся на точку возрождения"
              className="flex h-11 items-center gap-2.5 border border-white/20 px-2.5 text-[10px] uppercase tracking-[0.2em] text-white/60 transition-all duration-200 hover:border-white/60 hover:text-white"
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinejoin="round">
                <path d="M11.4 2.5 4.6 11h4.1l-1.3 6.5 7-8.7h-4.2z" />
              </svg>
              Убить
            </button>

            <button
              type="button"
              onClick={clearCubeSelection}
              title="Закрыть (Esc)"
              aria-label="Закрыть панель"
              className="flex h-7 items-center justify-center border border-white/10 text-white/30 transition-all duration-200 hover:border-white/40 hover:text-white"
            >
              <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
                <path d="M5 5 L15 15 M15 5 L5 15" />
              </svg>
            </button>

            <div className="px-1 pt-0.5 text-[8px] leading-relaxed uppercase tracking-[0.16em] text-white/25">
              {teleportMode ? 'выберите клетку' : 'Esc — снять выбор'}
            </div>
          </div>
        </div>
      )}

      {/* Замок: компактная панель в стиле той, что висит на карте, только у
          того, кто её открыл. Всё остальное затемнено — подсказок нет. */}
      {pinOpen && (
        <PinPanel
          values={pinMatrix}
          cols={PIN_COLS}
          entry={lock?.entry ?? []}
          length={lock?.length ?? 10}
          solved={lockSolved}
          onPress={pinOwned ? sendPinPress : noopPinPress}
          onClose={closePin}
        />
      )}

      {/* Радио: поиск волны и случайные числа. Морзянку тот, кто сидит здесь,
          не видит вовсе — её читает второй игрок по карте. */}
      {radioOpen && (
        <RadioPanel
          epoch={radio?.epoch ?? 0}
          clockOffset={clockOffset}
          channel={radioReadOnly ? (radio?.channel ?? tuneChannel) : tuneChannel}
          readOnly={radioReadOnly}
          live={Boolean(radio?.active)}
          onTune={tuneRadio}
          onClose={closeRadio}
        />
      )}

      {/* Панель мастера у кодового замка: кто вводит, что уже нажал и сброс.
          Клик по панели на карте открывает и закрывает её. */}
      {isDm && lockPanelOpen && (
        <div className="absolute right-6 top-24 z-20 w-[236px] transition-all duration-300">
          <div className="flex flex-col gap-2 border border-white/15 bg-black/75 p-2.5 backdrop-blur-sm">
            <div className="flex items-center justify-between">
              <span className="text-[9px] uppercase tracking-[0.28em] text-white/35">
                кодовый замок
              </span>
              <span
                className={`h-2 w-2 ${lock?.solved ? 'bg-emerald-400' : 'bg-red-500'}`}
              />
            </div>

            <div className="text-[10px] uppercase tracking-[0.18em] text-white/45">
              {lock?.solved
                ? 'код решён — барьер открыт'
                : lock?.owner
                  ? `вводит: кубик ${lock.owner}`
                  : 'никто не вводит'}
            </div>

            <div className="flex min-h-[26px] flex-wrap items-center gap-1 border border-white/10 p-1">
              {(lock?.entry ?? []).length === 0 ? (
                <span className="px-1 text-[10px] tracking-[0.2em] text-white/20">—</span>
              ) : (
                (lock?.entry ?? []).map((value, index) => (
                  <span
                    key={`${index}-${value}`}
                    className="border border-white/15 px-1 py-0.5 text-[10px] tabular-nums text-white/70"
                  >
                    {value}
                  </span>
                ))
              )}
            </div>

            <div className="text-[9px] uppercase tracking-[0.18em] text-white/25">
              {lock?.entry?.length ?? 0} из {lock?.length ?? 10}
            </div>

            <button
              type="button"
              onClick={() => openPin()}
              disabled={lockActor === null || lockSolved}
              title={
                lockSolved
                  ? 'Код уже решён — сначала сбросьте'
                  : lockActor === null
                    ? 'Ни один кубик не стоит у панели'
                    : `Открыть матрицу за кубик ${lockActor}`
              }
              className={`flex h-9 items-center justify-center border text-[10px] uppercase tracking-[0.2em] transition-all duration-200 ${
                lockActor === null || lockSolved
                  ? 'cursor-default border-white/10 text-white/25'
                  : 'border-white/20 text-white/60 hover:border-white/60 hover:text-white'
              }`}
            >
              {lockActor !== null ? `Матрица · кубик ${lockActor}` : 'Матрица'}
            </button>

            <button
              type="button"
              onClick={() => sendLockReset()}
              title="Обнулить код и вернуть барьер"
              className="flex h-9 items-center justify-center border border-white/20 text-[10px] uppercase tracking-[0.2em] text-white/60 transition-all duration-200 hover:border-white/60 hover:text-white"
            >
              Сбросить
            </button>

            <button
              type="button"
              onClick={() => setLockPanelOpen(false)}
              className="flex h-7 items-center justify-center border border-white/10 text-[9px] uppercase tracking-[0.2em] text-white/30 transition-all duration-200 hover:border-white/40 hover:text-white"
            >
              закрыть
            </button>
          </div>
        </div>
      )}

      {status !== 'open' && (
        <div className="pointer-events-none absolute top-5 left-1/2 -translate-x-1/2 text-[10px] tracking-[0.3em] uppercase text-white/30">
          {status === 'idle' ? '' : 'связь…'}
        </div>
      )}
    </div>
  );
};

export default GamePage;
