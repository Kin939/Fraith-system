import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { GameRenderer } from '../components/game/gameRenderer';
import { useGameSocket } from '../hooks/useGameSocket';
import { useFpsProbe } from '../lib/perf';
import { GameAudio, isSingleStep } from '../lib/gameAudio';
import {
  GAME_CHAT_MAX_CHARS,
  GAME_DM_CUBE_ID,
  GAME_TV_TEXT_MAX_CHARS,
  GAME_TV_TYPE_MS,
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
  spectator: 'Вы наблюдаете',
  'bad-message': 'Не понял команду',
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
    denied,
    tv,
    tvLook,
    chat,
    tvVoice,
    sendMove,
    sendDmMove,
    sendDmCubeClaim,
    sendDmCubeRelease,
    sendDmCubeMove,
    sendTvClaim,
    sendTvRelease,
    sendTvEmote,
    sendTvSay,
    sendTvLook,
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
  const sendSayRef = useRef(sendSay);
  sendSayRef.current = sendSay;
  const sendDmCubeClickRef = useRef<() => void>(() => {});
  const sendDmCubeMoveRef = useRef(sendDmCubeMove);
  sendDmCubeMoveRef.current = sendDmCubeMove;

  // ---------------------------------------------------------- чат и телевизор
  // Телевизор слушается только под контролем мастера: выключенный в чат не
  // пускает — сначала ЛКМ по корпусу.
  const tvControlled = tv?.phase === 'on' || tv?.phase === 'waking';

  // Кубик мастера: четвёртый куб во второй комнате. Пока мастер не вселился,
  // он тусклый; вселился — горит, слушается WASD и говорит.
  const dmCube = players.find((player) => player.dmCube);
  const dmCubeControlled = dmCube?.controlled === true;
  const dmCubeRef = useRef(false);
  dmCubeRef.current = dmCubeControlled;

  const [inputMode, setInputMode] = useState<'off' | 'tv' | 'player' | 'cube'>('off');
  const [draft, setDraft] = useState('');
  const [, setPaintTick] = useState(0);
  const draftRef = useRef('');
  const colorsRef = useRef<string[]>([]);
  const activeColorRef = useRef<string>(TV_TEXT_COLORS[0]);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const inputModeRef = useRef<'off' | 'tv' | 'player' | 'cube'>('off');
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
    // Мастер говорит либо голосом телевизора, либо от лица своего кубика —
    // но только когда в кого-то из них вселился.
    if (isDm && !dmCubeRef.current && !tvControlledRef.current) return;
    draftRef.current = '';
    colorsRef.current = [];
    activeColorRef.current = TV_TEXT_COLORS[0];
    setDraft('');
    setInputMode(isDm ? (dmCubeRef.current ? 'cube' : 'tv') : 'player');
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
    // Кубик мастера говорит как игрок: одна строка, без покраски.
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

  // Вселился в кубик — камера едет за ним, как у игрока.
  useEffect(() => {
    rendererRef.current?.setPossessed(dmCubeControlled ? 'dm' : null);
  }, [dmCubeControlled]);

  // Клик по кубику мастера: занять или отпустить (в ref — движок живёт один раз).
  useEffect(() => {
    sendDmCubeClickRef.current = () => {
      if (dmCubeRef.current) sendDmCubeRelease();
      else sendDmCubeClaim();
    };
  }, [sendDmCubeClaim, sendDmCubeRelease]);

  useEffect(() => {
    if (!tvLook) return;
    rendererRef.current?.applyTvLook(tvLook.look.x, tvLook.look.y);
  }, [tvLook]);

  useEffect(() => {
    if (!chat) return;
    rendererRef.current?.pushChat(chat.entry);
  }, [chat]);

  /**
   * Голос телевизора из-за стены: тем, кто не видит экран, приходит только
   * «писк». Ставим его по буквам с тем же шагом, что и печать на экране.
   */
  useEffect(() => {
    if (!tvVoice) return;
    let index = 0;
    const total = Math.max(0, Math.min(tvVoice.chars, 280));
    const startedAt = performance.now();
    const timer = setInterval(() => {
      // Догоняем реальное время: если вкладка подвисла, лишние буквы не копим.
      const due = Math.min(total, Math.floor((performance.now() - startedAt) / GAME_TV_TYPE_MS) + 1);
      while (index < due) {
        audioRef.current?.playTvBeep(tvVoice.emotion, index);
        index += 1;
      }
      if (index >= total) clearInterval(timer);
    }, GAME_TV_TYPE_MS);
    return () => clearInterval(timer);
  }, [tvVoice]);

  // Мастер отпустил контроль — строку ввода закрываем, чтобы не печатать в пустоту.
  useEffect(() => {
    if (inputMode === 'tv' && !tvControlled) closeInput();
    if (inputMode === 'cube' && !dmCubeControlled) closeInput();
  }, [inputMode, tvControlled, dmCubeControlled, closeInput]);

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
      // Мастер кликнул по своему кубику — вселяется или выходит.
      onDmCubeClick: () => sendDmCubeClickRef.current(),
      onTvLook: (x: number, y: number) => sendTvLookRef.current(x, y),
      // Писк голоса на каждой напечатанной букве: его слышат все, кто видит экран.
      onTvBeep: (index: number, emotion: GameTvEmotion) => audioRef.current?.playTvBeep(emotion, index),
    });
    rendererRef.current = renderer;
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

      if (event.key === 'Escape') {
        event.preventDefault();
        setActiveTab(isDm ? 'dm' : 'character');
        return;
      }
      if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        openInput();
        return;
      }
      // Мастер вселился в кубик — тот слушается WASD и стрелок, как игрок.
      if (isDm) {
        if (!dmCubeRef.current || event.ctrlKey || event.metaKey || event.altKey) return;
        const dmDir = stepByKey[event.code] ?? stepByKey[event.key];
        if (dmDir) {
          event.preventDefault();
          sendDmCubeMoveRef.current(dmDir);
        }
        return;
      }
      // У мастера вне кубика ход только мышью: клавиши ему ничего не двигают.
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
  }, [isDm, setActiveTab, openInput, closeInput]);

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
            {(inputMode === 'player' || inputMode === 'cube') && (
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
          </div>
        </div>
      )}

      {/* Панель кубика мастера: пока в него вселились — только крестик,
          ни квадратов эмоций, ни подсказок. */}
      {isDm && dmCubeControlled && (
        <div className="absolute bottom-10 left-1/2 z-20 -translate-x-1/2 transition-all duration-300">
          <div className="flex items-center border border-white/15 bg-black/70 p-1.5 backdrop-blur-sm">
            <button
              type="button"
              onClick={() => {
                closeInput();
                sendDmCubeRelease();
              }}
              title="Выйти из кубика"
              aria-label="Выйти из кубика"
              className="flex h-11 w-11 items-center justify-center border border-white/20 text-white/55 transition-all duration-200 hover:border-white/60 hover:text-white"
            >
              <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
                <path d="M5 5 L15 15 M15 5 L5 15" />
              </svg>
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
