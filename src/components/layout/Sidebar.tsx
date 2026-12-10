import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  CalendarClock,
  ChevronLeft,
  Crown,
  Dna,
  Feather,
  Gem,
  LayoutDashboard,
  Library,
  LogOut,
  MessageSquare,
  Network,
  ScrollText,
  Skull,
  Sparkles,
  Swords,
  Trash2,
  User,
  Users, Award } from 'lucide-react';
import { resolvePublicAssetUrl } from '../../lib/cdnAssets';
import { apiFetch } from '../../lib/api';
import { CampaignTabId, useCampaignStore } from '../../lib/store';
import { PresenceDot } from './PresenceDot';
import type { PlayerId } from '../../lib/types';
import { PeerAvatar } from '../common/PeerAvatar';
import { BUILD_AT, BUILD_SHA } from './UpdatePrompt';

interface SidebarProps {
  onLogout: () => void;
  /** Панель свёрнута: ширину анимируем на самой панели, а не на обёртке. */
  collapsed?: boolean;
  /** Свернуть панель: стрелка стоит рядом с плитками вкладок, а не посреди экрана. */
  onToggleCollapsed?: () => void;
}

export const Sidebar: React.FC<SidebarProps> = ({
  onLogout,
  collapsed = false,
  onToggleCollapsed,
}) => {
  const user = useCampaignStore((s) => s.user);
  const activeTab = useCampaignStore((s) => s.activeTab);
  const setActiveTab = useCampaignStore((s) => s.setActiveTab);
  const onlineUsers = useCampaignStore((s) => s.onlineUsers);
  const inspirationPoints = useCampaignStore((s) => s.inspirationPoints);
  const unreadChatCount = useCampaignStore((s) => s.unreadChatCount);
  const nextSession = useCampaignStore((s) => s.nextSession);
  const rolls = useCampaignStore((s) => s.rolls);
  const setRolls = useCampaignStore((s) => s.setRolls);
  const pushToast = useCampaignStore((s) => s.pushToast);
  const charactersById = useCampaignStore((s) => s.charactersById);

  const [clearingRolls, setClearingRolls] = useState(false);

  /** Портреты для списка «За столом»: персонаж игрока → иначе аватар аккаунта */
  const onlineAvatars = useMemo<Record<number, string | null>>(() => {
    const map: Record<number, string | null> = {};
    for (const member of onlineUsers) {
      const character = member.playerId != null ? charactersById[member.playerId as PlayerId] : undefined;
      const fromCharacter = character?.avatarUrl ?? null;
      const fromAccount = user && user.id === member.userId ? user.avatarUrl ?? null : null;
      map[member.userId] = fromCharacter ?? fromAccount;
    }
    return map;
  }, [onlineUsers, charactersById, user]);

  if (!user) return null;

  const isDm = user.role === 'dm';

  const navItems: Array<{
    id: CampaignTabId;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    {
      id: 'character',
      label: isDm ? 'Персонажи' : 'Мой персонаж',
      icon: isDm ? (
        <Users className="w-4 h-4" strokeWidth={1.5} />
      ) : (
        <User className="w-4 h-4" strokeWidth={1.5} />
      ),
    },
    { id: 'quests', label: 'Квесты', icon: <ScrollText className="w-4 h-4" strokeWidth={1.5} /> },
    { id: 'spells', label: 'Заклинания', icon: <BookOpen className="w-4 h-4" strokeWidth={1.5} /> },
    { id: 'bestiary', label: 'Бестиарий', icon: <Skull className="w-4 h-4" strokeWidth={1.5} /> },
    // Компендиум — строго после «Заклинаний» и перед «Связями»
    { id: 'artifacts', label: 'Артефакты', icon: <Gem className="w-4 h-4" strokeWidth={1.5} /> },
    { id: 'species', label: 'Рассы', icon: <Dna className="w-4 h-4" strokeWidth={1.5} /> },
    { id: 'backgrounds', label: 'Предыстории', icon: <Feather className="w-4 h-4" strokeWidth={1.5} /> },
    { id: 'feats', label: 'Черты', icon: <Award className="w-4 h-4" strokeWidth={1.5} /> },
    { id: 'connections', label: 'Связи', icon: <Network className="w-4 h-4" strokeWidth={1.5} /> },
    // «Бой» — строго после «Связей» и перед «Мастером»
    { id: 'combat', label: 'Бой', icon: <Swords className="w-4 h-4" strokeWidth={1.5} /> },
    { id: 'talents', label: 'Дерево талантов', icon: <Sparkles className="w-4 h-4" strokeWidth={1.5} /> },
    {
      id: 'chat',
      label: 'Мессенджер',
      icon: <MessageSquare className="w-4 h-4" strokeWidth={1.5} />,
      badge: unreadChatCount > 0 ? unreadChatCount : undefined,
    },
  ];

  // «Доска» — строго после «Мессенджера» и перед «Мастером»
  navItems.push({
    id: 'board',
    label: 'Доска',
    icon: <LayoutDashboard className="w-4 h-4" strokeWidth={1.5} />,
  });

  // «Литература» — строго после «Доски» и перед «Мастером»
  navItems.push({
    id: 'literature',
    label: 'Литература',
    icon: <Library className="w-4 h-4" strokeWidth={1.5} />,
  });

  if (isDm) {
    navItems.push({
      id: 'dm',
      label: 'Мастер',
      icon: <Crown className="w-4 h-4" strokeWidth={1.5} />,
    });
  }

  const handleClearRolls = async () => {
    if (!isDm || rolls.length === 0) return;
    setClearingRolls(true);
    try {
      await apiFetch('/api/dm/rolls', { method: 'DELETE' });
      setRolls([]);
      pushToast({
        title: 'Лента бросков очищена',
        message: 'История кубиков очищена у всех участников за столом',
        variant: 'info',
      });
    } catch (err) {
      pushToast({
        title: 'Ошибка очистки ленты',
        message: err instanceof Error ? err.message : 'Попробуйте снова',
        variant: 'error',
      });
    } finally {
      setClearingRolls(false);
    }
  };

  return (
    /*
      Ширину анимируем на самой панели: раньше её сжимала обёртка с
      `overflow-hidden`, из-за этого `sticky` не работал (overflow создаёт свой
      скролл-контейнер), панель уезжала вместе со страницей и тёмный столбец
      обрывался посреди экрана — выглядел огрызком. Теперь панель липнет к
      верху окна на всю высоту, тёмный фон всегда доходит до нижнего края, а
      подвал с выходом из аккаунта прижат к этому краю.
    */
    <aside
      className={`hidden lg:flex flex-col bg-deep sticky top-0 h-screen shrink-0 overflow-hidden transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
        collapsed ? 'border-r-0' : 'border-r border-border'
      }`}
      style={{ width: collapsed ? 0 : 256 }}
      aria-hidden={collapsed || undefined}
    >
      {/* Фиксированная ширина: при схлопывании содержимое обрезается, а не мнётся */}
      <div className="w-64 h-full flex flex-col p-4 pb-0">
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {/* Brand Row */}
          <div className="flex items-center justify-between h-10 px-2">
            <div className="flex items-center gap-2.5">
              <img
                src={resolvePublicAssetUrl('/favicon-64.png')}
                onError={(e) => {
                  if (!e.currentTarget.src.endsWith('/favicon.svg')) {
                    e.currentTarget.src = '/favicon.svg';
                  }
                }}
                alt="Fraith"
                className="w-6 h-6 object-cover"
              />
              <span className="font-medium text-base text-text leading-none">
                Fraith
              </span>
            </div>

            <PresenceDot showLabel />
          </div>

          {/* Shared Inspiration Row */}
          <div className="mt-4 h-9 px-2.5 bg-surface border border-border flex items-center justify-between">
            <span className="text-xs text-secondary">Вдохновение отряда</span>
            <span className="font-mono text-sm font-medium text-primary tabular-nums">
              {inspirationPoints}
            </span>
          </div>

          {/* Upcoming Session Indicator (click jumps to Messenger) */}
          {nextSession && (
            <button
              type="button"
              onClick={() => setActiveTab('chat')}
              className="mt-2 w-full px-2.5 py-2 bg-surface hover:bg-raised border border-border border-l-2 border-l-primary text-left transition-colors"
              title="Перейти к планированию игры"
            >
              <div className="flex items-center gap-1.5 text-xs text-muted">
                <CalendarClock className="w-3.5 h-3.5 text-primary shrink-0" strokeWidth={1.5} />
                <span>Следующий сбор</span>
              </div>
              <div className="text-xs font-medium text-text truncate mt-0.5 tabular-nums">
                {nextSession.label}
              </div>
            </button>
          )}

          {/* Navigation Section (24px above, 8px below, 36px rows, 4px gap) */}
          <div className="mt-6 mb-2 px-2 flex items-center justify-between gap-2">
            <span className="text-xs text-muted">Навигация</span>
            {onToggleCollapsed && (
              <button
                type="button"
                onClick={onToggleCollapsed}
                // Плитка как у вкладок: тот же фон, рамка и левый акцент при наведении.
                // -mr-2 — чтобы правый край совпал с правым краем самих вкладок
                // (у заголовка секции есть px-2, у списка — нет).
                className="-mr-2 w-6 h-6 flex items-center justify-center bg-surface border border-border border-l-2 border-l-transparent text-muted hover:text-text hover:bg-raised hover:border-l-primary transition-colors"
                title="Свернуть меню"
                aria-label="Свернуть меню"
              >
                <ChevronLeft className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            )}
          </div>
          <nav className="space-y-1" aria-label="Основная навигация">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`group w-full h-9 flex items-center justify-between gap-2 px-2.5 text-sm transition-colors border-l-2 ${
                    active
                      ? 'bg-raised text-text font-medium border-l-primary shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                      : 'text-secondary hover:text-text hover:bg-surface border-l-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`w-4 h-4 flex items-center justify-center shrink-0 transition-colors ${
                        active ? 'text-primary' : 'text-muted group-hover:text-secondary'
                      }`}
                    >
                      {item.icon}
                    </span>
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.badge ? (
                    <span
                      aria-label={`Непрочитанных сообщений: ${item.badge}`}
                      className="shrink-0 min-w-[20px] h-5 px-1 inline-flex items-center justify-center rounded-full bg-primary text-[11px] font-mono font-medium text-deep tabular-nums"
                      style={{ boxShadow: '0 0 0 1px color-mix(in srgb, var(--primary) 55%, transparent), 0 0 10px -2px var(--primary)' }}
                    >
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>

          {/* Online Party Presence (24px above, 8px below) */}
          <div className="mt-6 mb-2 px-2 flex items-center justify-between text-xs text-muted">
            <span>За столом</span>
            <span className="font-mono tabular-nums">{onlineUsers.length} из 4</span>
          </div>
          <div className="space-y-1">
            {onlineUsers.length === 0 ? (
              <div className="px-2.5 py-1.5 text-xs text-muted">Никого нет в сети</div>
            ) : (
              onlineUsers.map((m) => (
                <div
                  key={m.userId}
                  className="h-8 flex items-center justify-between px-2.5 text-xs text-secondary"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <PeerAvatar
                      name={m.displayName}
                      color={m.role === 'dm' ? '#f59e0b' : '#00e5ff'}
                      avatarUrl={onlineAvatars[m.userId] ?? null}
                      size={20}
                      crown={m.role === 'dm'}
                    />
                    <span className="w-1.5 h-1.5 rounded-full bg-positive shrink-0" />
                    <span className="truncate text-text">{m.displayName}</span>
                  </div>
                  <span className="font-mono text-xs text-muted shrink-0 tabular-nums">
                    {m.role === 'dm' ? 'Мастер' : `Игрок ${m.playerId}`}
                  </span>
                </div>
              ))
            )}
          </div>

          {/* Live Dice Roll Feed */}
          <div className="mt-6 mb-2 px-2 flex items-center justify-between">
            <span className="text-xs text-muted">Броски</span>

            {isDm && rolls.length > 0 && (
              <button
                type="button"
                disabled={clearingRolls}
                onClick={() => void handleClearRolls()}
                className="inline-flex items-center gap-1 text-xs text-muted hover:text-negative transition-colors"
                title="Очистить историю бросков у всех за столом"
              >
                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
                <span>{clearingRolls ? '…' : 'Очистить'}</span>
              </button>
            )}
          </div>

          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
            {rolls.length === 0 ? (
              <div className="px-2.5 py-2 text-xs text-muted">
                Пока нет бросков
              </div>
            ) : (
              rolls.slice(0, 8).map((r, idx) => (
                <div
                  key={`${r.id ?? idx}-${r.createdAt}`}
                  className="p-2.5 bg-surface border border-border text-xs space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-text truncate">{r.characterName}</span>
                    <span
                      className={`hud-keycap ${
                        r.isCrit
                          ? r.critKind === 'failure'
                            ? 'text-negative border-negative/30'
                            : 'text-positive border-positive/30'
                          : 'text-text'
                      }`}
                    >
                      {r.total}
                    </span>
                  </div>
                  <div className="font-mono text-xs text-muted truncate">
                    {r.title} · {r.breakdown || r.formula}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Подвал листа: прижат к самому низу панели, без отступа снизу */}
        <div className="shrink-0 mt-auto pt-3 pb-3 border-t border-border flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-medium text-text truncate">
              {user.displayName}
            </div>
            <div className="text-xs text-muted truncate">
              {isDm ? 'Мастер кампании' : `Игрок ${user.playerId} · ${user.username}`}
            </div>
            {BUILD_SHA && (
              <div
                className="text-[9px] font-mono text-muted/60 truncate"
                title={`Сборка ${BUILD_SHA}${BUILD_AT ? ` · ${new Date(BUILD_AT).toLocaleString('ru-RU')}` : ''}`}
              >
                build {BUILD_SHA.slice(0, 7)}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="w-8 h-8 flex items-center justify-center border border-border bg-surface text-muted hover:text-text transition-colors shrink-0"
            title="Выйти из аккаунта"
          >
            <LogOut className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>
      </div>
    </aside>
  );
};
