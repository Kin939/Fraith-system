import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { GameRenderer } from '../components/game/gameRenderer';
import { useGameSocket } from '../hooks/useGameSocket';
import { GameAudio, isSingleStep } from '../lib/gameAudio';
import { GAME_TV_TEXT_MAX_CHARS, GAME_TV_TYPE_MS, type GameDir, type GamePlayerId } from '../lib/gameMap';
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
  neutral: 'Спокойно',
  sad: 'Грусть',
  happy: 'Радость',
  angry: 'Злость',
};

/** Маленькая морда телевизора для панели мастера: те же овальные глаза. */
const TvFaceIcon: React.FC<{ emotion: GameTvEmotion }> = ({ emotion }) => {
  const tilt = emotion === 'angry' ? 12 : emotion === 'happy' ? -8 : emotion === 'sad' ? 8 : 0;
  const mouth =
    emotion === 'happy'
      ? 'M5.4 13.4 Q10 17.2 14.6 13.4'
      : emotion === 'sad'
        ? 'M5.4 15.6 Q10 11.4 14.6 15.6'
        : emotion === 'angry'
          ? 'M5 14.4 L7.4 12.8 L9.6 14.4 L12 12.8 L14.4 14.4'
          : 'M6.2 14 H13.8';
  return (
    <svg viewBox="0 0 20 20" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round">
      <ellipse cx="7" cy="8.4" rx="1.5" ry="2.5" transform={`rotate(${-tilt} 7 8.4)`} fill="currentColor" fillOpacity={0.85} stroke="none" />
      <ellipse cx="13" cy="8.4" rx="1.5" ry="2.5" transform={`rotate(${tilt} 13 8.4)`} fill="currentColor" fillOpacity={0.85} stroke="none" />
      <path d={mouth} />
    </svg>
  );
};

export const GamePage: React.FC = () => {
  const user = useCampaignStore((s) => s.user);
  const setActiveTab = useCampaignStore((s) => s.setActiveTab);

  const isDm = user?.role === 'dm';
  const selfPlayerId = (user?.role === 'player' ? user.playerId : null) as GamePlayerId | null;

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

  // ---------------------------------------------------------- чат и телевизор
  // Телевизор слушается только под контролем мастера: выключенный в чат не
  // пускает — сначала ЛКМ по корпусу.
  const tvControlled = tv?.phase === 'on' || tv?.phase === 'waking';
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
      onMove: (dir: GameDir, playerId?: GamePlayerId) => {
        if (playerId) sendDmMoveRef.current(playerId, dir);
        else sendMoveRef.current(dir);
      },
      // Мастер кликнул по корпусу — берём телевизор под контроль.
      onTvClick: () => sendTvClaimRef.current(),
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
    const onKeyDown = (event: KeyboardEvent) => {
      // В строке ввода свои правила: Enter отправляет, Esc закрывает чат,
      // стрелки двигают каретку, а не кубик.
      if (inputModeRef.current !== 'off') {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeInput();
        }
        return;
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
      // У мастера ход только мышью: клавиши ему ничего не двигают.
      if (isDm || event.ctrlKey || event.metaKey || event.altKey) return;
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
          <div className="mb-2 text-[9px] uppercase tracking-[0.34em] text-white/30">
            {inputMode === 'tv' ? 'голос' : 'сказать'}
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

      {/* Панель мастера: четыре эмоции и крестик освобождения контроля справа. */}
      {isDm && (
        <div
          className={`absolute bottom-10 left-1/2 z-20 -translate-x-1/2 transition-all duration-500 ${
            tvControlled ? 'translate-y-0 opacity-100' : 'pointer-events-none translate-y-8 opacity-0'
          }`}
        >
          <div className="flex items-center gap-1.5 border border-white/15 bg-black/70 p-1.5 backdrop-blur-sm">
            {GAME_TV_EMOTIONS.map((emotion) => {
              const active = (tv?.emotion ?? 'neutral') === emotion;
              return (
                <button
                  key={emotion}
                  type="button"
                  onClick={() => sendTvEmote(emotion)}
                  title={EMOTION_LABEL[emotion]}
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

      {status !== 'open' && (
        <div className="pointer-events-none absolute top-5 left-1/2 -translate-x-1/2 text-[10px] tracking-[0.3em] uppercase text-white/30">
          {status === 'idle' ? '' : 'связь…'}
        </div>
      )}
    </div>
  );
};

export default GamePage;
