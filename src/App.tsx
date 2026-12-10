import React, { Suspense, useEffect, useState } from 'react';
import { AlertTriangle, ChevronLeft, ChevronRight, RotateCcw, X } from 'lucide-react';
import { SelectionFormatToolbar } from './components/common/SelectionFormatToolbar';
import { MentionNotifications } from './components/messenger/MentionNotifications';
import { Sidebar } from './components/layout/Sidebar';
import { TabBar } from './components/layout/TabBar';
import { UpdatePrompt } from './components/layout/UpdatePrompt';
import { isRecoverableSectionError, recoverFromChunkError, reloadPage } from './lib/chunkRecovery';
import { lazyPage } from './lib/lazyPage';
import { prefetchSection, prefetchSectionsOnIdle } from './lib/prefetch';
import { useAuth } from './hooks/useAuth';
import { useWebSocket } from './hooks/useWebSocket';
import type { CompendiumKind } from './lib/compendium';
import { useCampaignStore, type CampaignTabId, type SectionId } from './lib/store';
import { clearChatDeepLink, parseChatDeepLink, readChatDeepLink } from './lib/deepLink';
import { fetchPushStatus, getPermissionState, syncSubscription } from './lib/pushClient';
import { LoginPage } from './pages/LoginPage';

const CharacterPage = lazyPage(() => import('./pages/CharacterPage'), 'CharacterPage');
const QuestsPage = lazyPage(() => import('./pages/QuestsPage'), 'QuestsPage');
const BestiaryPage = lazyPage(() => import('./pages/BestiaryPage'), 'BestiaryPage');
const SpellsPage = lazyPage(() => import('./pages/SpellsPage'), 'SpellsPage');
const CompendiumPage = lazyPage<{ kind: CompendiumKind }>(() => import('./pages/CompendiumPage'), 'CompendiumPage');
const TalentsPage = lazyPage(() => import('./pages/TalentsPage'), 'TalentsPage');
const ConnectionsPage = lazyPage(() => import('./pages/ConnectionsPage'), 'ConnectionsPage');
const MessengerPage = lazyPage(() => import('./pages/MessengerPage'), 'MessengerPage');
const BoardPage = lazyPage(() => import('./pages/BoardPage'), 'BoardPage');
const CombatPage = lazyPage(() => import('./pages/CombatPage'), 'CombatPage');
const LiteraturePage = lazyPage(() => import('./pages/LiteraturePage'), 'LiteraturePage');
const DmPage = lazyPage(() => import('./pages/DmPage'), 'DmPage');
const GamePage = lazyPage(() => import('./pages/GamePage'), 'GamePage');

/**
 * Что нужно каждой вкладке.
 *
 * Раньше это приезжало всё сразу на входе: портал показывал «Подключение к
 * столу кампании…», пока не приедет кампания целиком — вместе с чатом,
 * каталогами и панелью мастера. Теперь вкладка просит свой срез, когда её
 * открыли, а оболочка живёт на одном маленьком `/api/shell`.
 */
const TAB_SECTIONS: Partial<Record<CampaignTabId, SectionId[]>> = {
  character: ['characters'],
  quests: ['quests'],
  bestiary: ['bestiary'],
  spells: ['spells', 'characters'],
  artifacts: ['characters'],
  species: ['characters'],
  backgrounds: ['characters'],
  connections: ['npcs'],
  talents: ['talents'],
  chat: ['characters'],
  dm: ['characters', 'quests', 'bestiary', 'spells', 'talents', 'npcs'],
};

class PageErrorBoundary extends React.Component<
  { resetKey: string; children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  componentDidCatch(error: Error) {
    // Чанк раздела не приехал или приехал пустым — «Повторить» не поможет:
    // модуль не появится из воздуха. Перезагружаемся начисто (см. chunkRecovery).
    if (isRecoverableSectionError(error)) recoverFromChunkError();
  }

  render() {
    if (this.state.error) {
      const chunkError = isRecoverableSectionError(this.state.error);
      return (
        <div className="glass-panel hud-cut p-8 text-center space-y-3 border border-negative/40 max-w-xl mx-auto my-8">
          <AlertTriangle className="w-5 h-5 text-negative mx-auto" strokeWidth={1.5} />
          <div className="font-medium text-base text-text">
            {chunkError ? 'Раздел не загрузился' : 'Не удалось отобразить раздел'}
          </div>
          {chunkError ? (
            <p className="text-xs text-muted leading-relaxed">
              Скорее всего, портал обновился, пока вкладка была открыта, или
              провайдер оборвал загрузку скриптов. Обновите страницу — данные не
              потеряются.
            </p>
          ) : null}
          <p className="text-xs text-muted font-mono break-words">{this.state.error.message}</p>
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={reloadPage}
              className="anime-btn-primary px-4 py-2 text-xs inline-flex items-center gap-2"
            >
              <RotateCcw className="w-4 h-4" strokeWidth={1.5} />
              <span>Обновить страницу</span>
            </button>
            {chunkError ? null : (
              <button
                type="button"
                onClick={() => this.setState({ error: null })}
                className="px-4 py-2 text-xs text-muted hover:text-text font-mono uppercase tracking-wide"
              >
                Повторить
              </button>
            )}
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export const App: React.FC = () => {
  const { user, authReady, loading, authError, login, logout } = useAuth();
  const activeTab = useCampaignStore((s) => s.activeTab);
  const dmSelectedPlayerId = useCampaignStore((s) => s.dmSelectedPlayerId);
  const toasts = useCampaignStore((s) => s.toasts);
  const dismissToast = useCampaignStore((s) => s.dismissToast);
  const focusChatMessage = useCampaignStore((s) => s.focusChatMessage);
  const setActiveTab = useCampaignStore((s) => s.setActiveTab);
  const ensureSections = useCampaignStore((s) => s.ensureSections);

  useWebSocket();

  // Открыли вкладку — сразу просим её срез: чанк раздела и данные едут
  // параллельно, а не друг за другом.
  useEffect(() => {
    const ids = TAB_SECTIONS[activeTab];
    if (ids && ids.length > 0) ensureSections(ids);
  }, [activeTab, ensureSections]);

  /**
   * Переход из системного уведомления (Web Push): открываем мессенджер и
   * прокручиваем к сообщению. Работает и при «холодном» запуске по ссылке,
   * и когда service worker прислал `push:navigate` в уже открытую вкладку.
   */
  useEffect(() => {
    if (!authReady || !user) return;

    const openFromLink = (href: string) => {
      const link = parseChatDeepLink(href);
      if (!link) return;
      if (link.messageId) {
        focusChatMessage(link.messageId);
      } else {
        setActiveTab('chat');
      }
    };

    const initial = readChatDeepLink();
    if (initial) {
      if (initial.messageId) focusChatMessage(initial.messageId);
      else setActiveTab('chat');
      clearChatDeepLink();
    }

    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | null;
      if (data?.type === 'push:navigate') {
        openFromLink(data.url ?? '/?tab=chat');
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [authReady, user, focusChatMessage, setActiveTab]);

  /**
   * Предзагрузка разделов: как только игрок вошёл, тихо подтягиваем чанки
   * самых частых вкладок, чтобы первый переход не стоил пустого экрана.
   */
  useEffect(() => {
    if (!authReady || !user) return;
    prefetchSectionsOnIdle();
  }, [authReady, user]);

  /**
   * Тихая синхронизация подписки при старте: если разрешение уже выдано,
   * сервер должен знать актуальный endpoint (например, после смены ключей
   * браузером). Разрешение здесь не запрашивается — только чтение.
   */
  useEffect(() => {
    if (!authReady || !user) return;
    if (getPermissionState() !== 'granted') return;
    let cancelled = false;
    void (async () => {
      try {
        const status = await fetchPushStatus();
        if (!cancelled) await syncSubscription(status);
      } catch {
        // Тихо: панель настроек покажет ошибку, если понадобится.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authReady, user]);

  /** Сворачивание левого меню: «язычок» на середине его правого края. */
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarEdgeHover, setSidebarEdgeHover] = useState(false);
  const sidebarVisible = !sidebarCollapsed;

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6">
        <div className="glass-panel hud-cut p-6 text-left space-y-2 max-w-sm w-full">
          <div className="font-medium text-lg text-text">Fraith</div>
          <div className="text-sm text-secondary">
            Подключение к столу кампании…
          </div>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginPage onLogin={login} loading={loading} error={authError} />;
  }

  /**
   * Секретная комната: единственная вкладка, которая прячет всё остальное.
   * Чёрное поле занимает экран целиком — ни меню, ни панелей.
   */
  if (activeTab === 'game') {
    return (
      <Suspense fallback={<div className="fixed inset-0 bg-black" />}>
        <PageErrorBoundary resetKey="game">
          <GamePage />
        </PageErrorBoundary>
      </Suspense>
    );
  }

  return (
    <div className="min-h-screen flex flex-col lg:flex-row">
      <div
        className="hidden lg:block shrink-0 overflow-hidden transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={{ width: sidebarCollapsed ? 0 : 256 }}
      >
        <Sidebar onLogout={logout} />
      </div>

      {/* Зона наведения у левого края — проявляет «язычок» свёрнутого меню */}
      {sidebarCollapsed && (
        <div
          className="hidden lg:block fixed inset-y-0 left-0 z-40 w-3"
          onPointerEnter={() => setSidebarEdgeHover(true)}
          onPointerLeave={() => setSidebarEdgeHover(false)}
        />
      )}

      <button
        type="button"
        onClick={() => {
          setSidebarCollapsed((prev) => !prev);
          setSidebarEdgeHover(false);
        }}
        onPointerEnter={() => setSidebarEdgeHover(true)}
        className={`hidden lg:flex fixed top-1/2 -translate-y-1/2 z-50 h-24 w-5 items-center justify-center border border-border bg-deep/95 text-muted hover:text-primary hover:border-primary/60 transition-all duration-300 ${
          sidebarVisible || sidebarEdgeHover ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
        style={{ left: sidebarCollapsed ? 4 : 256 }}
        title={sidebarCollapsed ? 'Показать меню' : 'Свернуть меню'}
      >
        {sidebarCollapsed ? (
          <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.5} />
        ) : (
          <ChevronLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
        )}
      </button>

      <TabBar onLogout={logout} />

      <main
        className={
          activeTab === 'board'
            ? 'flex-1 min-w-0 w-full p-0 max-w-none'
            : 'flex-1 min-w-0 p-4 sm:p-6 lg:p-8 max-w-[1520px] w-full mx-auto'
        }
      >
        <PageErrorBoundary resetKey={`${activeTab}-${dmSelectedPlayerId}`}>
          <Suspense
            fallback={
              activeTab === 'board' ? (
                // Доска — единственный раздел, который честно долго грузится:
                // движок tldraw весит почти полмегабайта сжатого кода. Говорим
                // это прямо, вместо голого «Загрузка раздела…».
                <div className="glass-panel hud-cut p-8 text-center space-y-2">
                  <div className="text-sm text-text">Готовим холст…</div>
                  <p className="text-xs text-muted max-w-md mx-auto leading-relaxed">
                    Движок доски грузится один раз и остаётся в кеше браузера:
                    следующее открытие вкладки будет мгновенным.
                  </p>
                </div>
              ) : (
                <div className="glass-panel hud-cut p-8 text-center text-sm text-muted">
                  Загрузка раздела…
                </div>
              )
            }
          >
            {activeTab === 'character' && <CharacterPage />}
            {activeTab === 'quests' && <QuestsPage />}
            {activeTab === 'bestiary' && <BestiaryPage />}
            {activeTab === 'spells' && <SpellsPage />}
            {/* Компендиум — строго после «Заклинаний» и перед «Связями» */}
            {activeTab === 'artifacts' && <CompendiumPage kind="artifact" />}
            {activeTab === 'species' && <CompendiumPage kind="race" />}
            {activeTab === 'backgrounds' && <CompendiumPage kind="background" />}
            {activeTab === 'connections' && <ConnectionsPage />}
            {activeTab === 'combat' && <CombatPage />}
            {activeTab === 'talents' && <TalentsPage />}
            {activeTab === 'chat' && <MessengerPage />}
            {activeTab === 'board' && <BoardPage />}
            {/* «Литература» — строго после «Доски» и перед «Мастером» */}
            {activeTab === 'literature' && <LiteraturePage />}
            {activeTab === 'dm' && <DmPage />}
          </Suspense>
        </PageErrorBoundary>
      </main>

      <SelectionFormatToolbar />
      <UpdatePrompt />

      {/* «Вас упомянули» — всплывает в любой вкладке, кроме мессенджера */}
      <MentionNotifications />

      {/* Quiet Toast Notifications */}
      <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto bg-raised hud-cut-sm p-4 border border-border border-l-2 shadow-glass flex items-start justify-between gap-3 ${
              t.variant === 'error'
                ? 'border-l-negative'
                : t.variant === 'success'
                  ? 'border-l-positive'
                  : t.variant === 'warning'
                    ? 'border-l-warning'
                    : 'border-l-primary'
            }`}
          >
            <div className="min-w-0">
              <div className="font-medium text-sm text-text">{t.title}</div>
              <div className="text-xs text-secondary mt-1">{t.message}</div>
            </div>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              className="text-muted hover:text-text transition-colors shrink-0 p-0.5"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

export default App;
