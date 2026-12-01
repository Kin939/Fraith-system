import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { GameRenderer } from '../components/game/gameRenderer';
import { useGameSocket } from '../hooks/useGameSocket';
import { GameAudio, isSingleStep } from '../lib/gameAudio';
import type { GameDir, GamePlayerId } from '../lib/gameMap';
import type { GameDenyReason } from '../lib/gameProtocol';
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

export const GamePage: React.FC = () => {
  const user = useCampaignStore((s) => s.user);
  const setActiveTab = useCampaignStore((s) => s.setActiveTab);

  const isDm = user?.role === 'dm';
  const selfPlayerId = (user?.role === 'player' ? user.playerId : null) as GamePlayerId | null;

  const { status, players, clockOffset, shatter, denied, sendMove, sendDmMove } = useGameSocket(true);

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
      if (event.key === 'Escape') {
        event.preventDefault();
        setActiveTab(isDm ? 'dm' : 'character');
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
  }, [isDm, setActiveTab]);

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
        className={`pointer-events-none absolute bottom-8 left-1/2 -translate-x-1/2 transition-opacity duration-300 ${
          notice ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div className="text-[11px] tracking-[0.14em] uppercase text-white/55 whitespace-nowrap">
          {notice?.text ?? ''}
        </div>
      </div>

      {status !== 'open' && (
        <div className="pointer-events-none absolute top-5 left-1/2 -translate-x-1/2 text-[10px] tracking-[0.3em] uppercase text-white/30">
          {status === 'idle' ? '' : 'связь…'}
        </div>
      )}
    </div>
  );
};

export default GamePage;
