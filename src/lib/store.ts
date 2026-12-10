import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { apiFetch } from './api';
import { isSheetLocallyBusy } from './syncTracker';
import {
  applyThemeToDocument,
  DEFAULT_ANIME_THEME,
  getUserThemeSlot,
  syncAllAccountThemes,
} from './theme';
import type {
  AuthUser,
  BestiaryCreature,
  CampaignNpc,
  CharacterProfile,
  ChatMessage,
  ChatPoll,
  CustomCampaignEmoji,
  JournalEntry,
  LearnedSpellRecord,
  NextSessionBanner,
  PlayerId,
  PurchasedTalent,
  EntityNote,
  NoteEntityKind,
  Quest,
  RollLogEntry,
  Spell,
  TalentNode,
  ThemeVariables,
} from './types';

export type CampaignTabId =
  | 'character'
  | 'quests'
  | 'bestiary'
  | 'spells'
  | 'artifacts'
  | 'species'
  | 'backgrounds'
  | 'feats'
  | 'connections'
  | 'combat'
  | 'talents'
  | 'chat'
  | 'board'
  | 'literature'
  | 'dm'
  /** Секретная мини-игра: открывается только с индикатора «В сети». */
  | 'game';

/**
 * Срез данных портала. Вкладка открывается — грузится только её срез; лист
 * персонажа живёт под ключом `player:N`.
 */
export type SectionId =
  | 'quests'
  | 'bestiary'
  | 'spells'
  | 'talents'
  | 'npcs'
  | 'characters'
  | 'rolls'
  | `player:${number}`;

export type SectionStatus = 'idle' | 'loading' | 'ready';

export interface TypingMember {
  userId: number;
  displayName: string;
  expiresAt: number;
}

export interface OnlineMember {
  userId: number;
  username: string;
  displayName: string;
  role: 'dm' | 'player';
  playerId: number | null;
}

/** Всплывающее уведомление «вас упомянули в чате». */
export interface MentionAlert {
  id: string;
  messageId: number;
  senderUserId: number;
  senderName: string;
  senderAvatarUrl: string | null;
  senderRole: 'dm' | 'player';
  senderPlayerId: PlayerId | null;
  excerpt: string;
  createdAt: number;
}

export interface ToastNotice {
  id: string;
  title: string;
  message: string;
  variant: 'info' | 'success' | 'warning' | 'error';
}

interface CampaignState {
  user: AuthUser | null;
  authReady: boolean;
  activeTab: CampaignTabId;
  dmSelectedPlayerId: PlayerId;
  highlightedSpellId: number | null;
  dmFocusQuestId: number | null;

  wsConnected: boolean;
  onlineUsers: OnlineMember[];

  charactersById: Partial<Record<PlayerId, CharacterProfile>>;
  journalsById: Partial<Record<PlayerId, JournalEntry>>;
  learnedSpellsById: Partial<Record<PlayerId, LearnedSpellRecord[]>>;

  quests: Quest[];
  /**
   * Party notes per entity, keyed `${kind}:${id}` (loaded on demand and kept in
   * sync over the websocket). One feed serves quests, NPCs and bestiary cards.
   */
  entityNotes: Record<string, EntityNote[]>;
  npcs: CampaignNpc[];
  bestiary: BestiaryCreature[];
  spells: Spell[];
  inspirationPoints: number;
  talentNodes: TalentNode[];
  talentPurchases: PurchasedTalent[];
  rolls: RollLogEntry[];
  chatMessages: ChatMessage[];
  customEmojis: CustomCampaignEmoji[];
  nextSession: NextSessionBanner | null;
  unreadChatCount: number;
  /** Непрочитанные упоминания — красная точка на колокольчике уведомлений */
  unreadMentionCount: number;
  /** Участники стола — нужны подсказке упоминаний через «@» */
  partyMembers: AuthUser[];
  typingUsers: TypingMember[];
  toasts: ToastNotice[];
  /** Всплывающие уведомления об упоминаниях (в любой вкладке, кроме мессенджера) */
  mentionAlerts: MentionAlert[];
  /** Сообщение, к которому нужно прокрутить мессенджер после перехода из уведомления */
  focusChatMessageId: number | null;

  setUser: (user: AuthUser | null) => void;
  setAuthReady: (ready: boolean) => void;
  setActiveTab: (tab: CampaignTabId) => void;
  setDmSelectedPlayerId: (playerId: PlayerId) => void;
  jumpToSpellInCatalog: (spellId: number) => void;
  clearHighlightedSpell: () => void;
  focusQuestInDm: (questId: number) => void;
  clearFocusQuest: () => void;

  setWsConnected: (connected: boolean) => void;
  setOnlineUsers: (online: OnlineMember[]) => void;

  setQuests: (quests: Quest[]) => void;
  /** Перечитать квесты с сервера (фильтрация по видимости — на сервере) */
  refreshQuests: () => Promise<void>;
  setEntityNotes: (kind: NoteEntityKind, entityId: number, notes: EntityNote[]) => void;
  setNpcs: (npcs: CampaignNpc[]) => void;
  setBestiary: (creatures: BestiaryCreature[]) => void;
  setSpells: (spells: Spell[]) => void;
  setTalentsBundle: (bundle: {
    inspirationPoints: number;
    nodes: TalentNode[];
    purchases: PurchasedTalent[];
  }) => void;
  setInspirationPoints: (points: number) => void;

  setCharacterBundle: (
    playerId: PlayerId,
    bundle: {
      profile: CharacterProfile | null;
      journal: JournalEntry;
      learnedSpells: LearnedSpellRecord[];
    }
  ) => void;
  updateCharacterProfileInStore: (playerId: PlayerId, profile: CharacterProfile) => void;
  mergeCharacterMetadataInStore: (playerId: PlayerId, profile: CharacterProfile) => void;
  applyPlayerAvatar: (playerId: PlayerId, avatarUrl: string | null, userId?: number | null) => void;
  updateJournalInStore: (playerId: PlayerId, journal: JournalEntry) => void;
  updateLearnedSpellsInStore: (playerId: PlayerId, learned: LearnedSpellRecord[]) => void;

  prependRoll: (roll: RollLogEntry) => void;
  setRolls: (rolls: RollLogEntry[]) => void;

  setChatMessages: (messages: ChatMessage[]) => void;
  setPartyMembers: (members: AuthUser[]) => void;
  setUnreadChatCount: (count: number) => void;
  setUnreadMentionCount: (count: number) => void;
  /** Отметить общий чат прочитанным (сервер запоминает позицию) */
  markChatRead: () => Promise<void>;
  /** Перечитать счётчик непрочитанных с сервера (после переподключения сокета) */
  refreshChatUnread: () => Promise<void>;
  pushMentionAlert: (alert: Omit<MentionAlert, 'id' | 'createdAt'>) => void;
  dismissMentionAlert: (id: string) => void;
  dismissAllMentionAlerts: () => void;
  /** Перейти в чат и подсветить конкретное сообщение */
  focusChatMessage: (messageId: number) => void;
  clearFocusChatMessage: () => void;
  setCustomEmojis: (emojis: CustomCampaignEmoji[]) => void;
  upsertChatMessage: (message: ChatMessage, isIncomingFromOther?: boolean) => void;
  removeChatMessage: (messageId: number) => void;
  updateChatPollInStore: (poll: ChatPoll) => void;
  setNextSessionInStore: (nextSession: NextSessionBanner | null) => void;
  registerTypingUser: (userId: number, displayName: string) => void;

  applyLiveTheme: (theme: ThemeVariables) => void;

  pushToast: (notice: Omit<ToastNotice, 'id'>) => void;
  dismissToast: (id: string) => void;

  /** Какие срезы уже загружены: вкладка показывает скелетон, пока своего нет. */
  sections: Partial<Record<SectionId, SectionStatus>>;
  /** Загрузить срезы вкладки (бесплатно, если уже грузятся или загружены). */
  ensureSections: (ids: SectionId[]) => void;
  /** Дешёвый старт оболочки: счётчики, баннер сессии, вдохновение. */
  loadShell: () => Promise<void>;
  refreshBestiary: () => Promise<void>;
  refreshNpcs: () => Promise<void>;
}

export const useCampaignStore = create<CampaignState>((set, get) => {
  /**
   * Загрузчики срезов. Каждый срез — один запрос и раскладка в стор: ничего
   * «на всякий случай» на входе больше нет.
   */
  const sectionLoaders: Record<string, () => Promise<void>> = {
    quests: () => get().refreshQuests(),
    bestiary: () => get().refreshBestiary(),
    npcs: () => get().refreshNpcs(),
    spells: async () => {
      const res = await apiFetch<{ spells: Spell[] }>('/api/spells');
      set({ spells: res.spells });
    },
    talents: async () => {
      const res = await apiFetch<{
        inspirationPoints: number;
        nodes: TalentNode[];
        purchases: PurchasedTalent[];
      }>('/api/talents');
      set({
        inspirationPoints: res.inspirationPoints,
        talentNodes: res.nodes,
        talentPurchases: res.purchases,
      });
    },
    characters: async () => {
      const res = await apiFetch<{ characters: CharacterProfile[] }>('/api/characters');
      const next: Partial<Record<PlayerId, CharacterProfile>> = {};
      for (const profile of res.characters) next[profile.playerId] = profile;
      set((s) => ({ charactersById: { ...s.charactersById, ...next } }));
    },
    rolls: async () => {
      const res = await apiFetch<{ rolls: RollLogEntry[] }>('/api/rolls');
      set({ rolls: res.rolls });
    },
  };

  /** Лист персонажа: профиль, журнал и изученные заклинания одним запросом. */
  const loadPlayerBundle = async (playerId: PlayerId): Promise<void> => {
    if (isSheetLocallyBusy(playerId)) throw new Error('Лист сейчас правится локально');
    const res = await apiFetch<{
      profile: CharacterProfile | null;
      journal: JournalEntry;
      learnedSpells: LearnedSpellRecord[];
    }>(`/api/player/${playerId}`);
    get().setCharacterBundle(playerId, res);
  };

  const loadSection = (id: SectionId): Promise<void> => {
    if (id.startsWith('player:')) {
      return loadPlayerBundle(Number(id.slice('player:'.length)) as PlayerId);
    }
    const loader = sectionLoaders[id];
    return loader ? loader() : Promise.resolve();
  };

  return {
  user: null,
  authReady: false,
  activeTab: 'character',
  dmSelectedPlayerId: 1,
  highlightedSpellId: null,
  dmFocusQuestId: null,

  wsConnected: false,
  onlineUsers: [],

  charactersById: {},
  journalsById: {},
  learnedSpellsById: { 1: [], 2: [], 3: [] },
  sections: {},

  quests: [],
  entityNotes: {},
  npcs: [],
  bestiary: [],
  spells: [],
  inspirationPoints: 0,
  talentNodes: [],
  talentPurchases: [],
  rolls: [],
  chatMessages: [],
  customEmojis: [],
  nextSession: null,
  unreadChatCount: 0,
  unreadMentionCount: 0,
  partyMembers: [],
  typingUsers: [],
  toasts: [],
  mentionAlerts: [],
  focusChatMessageId: null,

  setUser: (user) => {
    applyThemeToDocument(user?.theme ?? DEFAULT_ANIME_THEME, getUserThemeSlot(user));
    if (!user) {
      set({
        user: null,
        activeTab: 'character',
        dmSelectedPlayerId: 1,
        charactersById: {},
        journalsById: {},
        learnedSpellsById: { 1: [], 2: [], 3: [] },
        sections: {},
        entityNotes: {},
        npcs: [],
        chatMessages: [],
        customEmojis: [],
        nextSession: null,
        unreadChatCount: 0,
        unreadMentionCount: 0,
        typingUsers: [],
        mentionAlerts: [],
        focusChatMessageId: null,
        partyMembers: [],
      });
      return;
    }
    set((state) => ({
      user,
      activeTab:
        user.role !== 'dm' && state.activeTab === 'dm' ? 'character' : state.activeTab,
    }));
  },
  setAuthReady: (authReady) => set({ authReady }),
  setActiveTab: (activeTab) => {
    set((s) => ({
      activeTab,
      unreadChatCount: activeTab === 'chat' ? 0 : s.unreadChatCount,
      unreadMentionCount: activeTab === 'chat' ? 0 : s.unreadMentionCount,
      // В самом мессенджере всплывашки не нужны — сообщение и так на экране.
      mentionAlerts: activeTab === 'chat' ? [] : s.mentionAlerts,
    }));
    if (activeTab === 'chat') {
      void get().markChatRead().catch(() => undefined);
    }
  },
  setDmSelectedPlayerId: (dmSelectedPlayerId) => set({ dmSelectedPlayerId }),

  jumpToSpellInCatalog: (spellId) => set({ activeTab: 'spells', highlightedSpellId: spellId }),
  clearHighlightedSpell: () => set({ highlightedSpellId: null }),
  focusQuestInDm: (questId) => set({ activeTab: 'dm', dmFocusQuestId: questId }),
  clearFocusQuest: () => set({ dmFocusQuestId: null }),

  setWsConnected: (wsConnected) => set({ wsConnected }),
  setOnlineUsers: (onlineUsers) => set({ onlineUsers }),

  setQuests: (quests) => set({ quests }),

  setEntityNotes: (kind, entityId, notes) =>
    set((s) => {
      const next: Partial<CampaignState> = {
        entityNotes: { ...s.entityNotes, [`${kind}:${entityId}`]: notes },
      };
      if (kind === 'quest') {
        next.quests = s.quests.map((q) =>
          q.id === entityId ? { ...q, notesCount: notes.length } : q
        );
      } else if (kind === 'npc') {
        next.npcs = s.npcs.map((n) =>
          n.id === entityId ? { ...n, notesCount: notes.length } : n
        );
      } else {
        next.bestiary = s.bestiary.map((b) =>
          b.id === entityId ? { ...b, notesCount: notes.length } : b
        );
      }
      return next;
    }),

  setNpcs: (npcs) => set({ npcs }),
  setBestiary: (bestiary) => set({ bestiary }),
  setSpells: (spells) => set({ spells }),
  setTalentsBundle: ({ inspirationPoints, nodes, purchases }) =>
    set({ inspirationPoints, talentNodes: nodes, talentPurchases: purchases }),
  setInspirationPoints: (inspirationPoints) => set({ inspirationPoints }),

  setCharacterBundle: (playerId, { profile, journal, learnedSpells }) =>
    set((s) => ({
      charactersById: profile
        ? { ...s.charactersById, [playerId]: profile }
        : s.charactersById,
      journalsById: { ...s.journalsById, [playerId]: journal },
      learnedSpellsById: { ...s.learnedSpellsById, [playerId]: learnedSpells },
    })),

  updateCharacterProfileInStore: (playerId, profile) =>
    set((s) => ({
      charactersById: { ...s.charactersById, [playerId]: profile },
    })),

  applyPlayerAvatar: (playerId, avatarUrl, userId) =>
    set((s) => {
      const existing = s.charactersById[playerId];
      const nextUser =
        s.user &&
        (s.user.playerId === playerId || (typeof userId === 'number' && s.user.id === userId))
          ? { ...s.user, avatarUrl }
      : s.user;

      return {
        user: nextUser ?? null,
        charactersById: existing
          ? { ...s.charactersById, [playerId]: { ...existing, avatarUrl } }
          : s.charactersById,
        chatMessages: s.chatMessages.map((m) =>
          m.senderPlayerId === playerId ? { ...m, senderAvatarUrl: avatarUrl } : m
        ),
      };
    }),

  mergeCharacterMetadataInStore: (playerId, incoming) =>
    set((s) => {
      const existing = s.charactersById[playerId];
      if (!existing) {
        return { charactersById: { ...s.charactersById, [playerId]: incoming } };
      }
      return {
        charactersById: {
          ...s.charactersById,
          [playerId]: {
            ...existing,
            experienceCurrent: incoming.experienceCurrent,
            experienceMax: incoming.experienceMax,
            level: incoming.level,
            maxSpells: incoming.maxSpells,
            allowOffClassSpells: incoming.allowOffClassSpells,
            lastSyncedAt: incoming.lastSyncedAt,
          },
        },
      };
    }),

  updateJournalInStore: (playerId, journal) =>
    set((s) => ({
      journalsById: { ...s.journalsById, [playerId]: journal },
    })),

  updateLearnedSpellsInStore: (playerId, learned) =>
    set((s) => ({
      learnedSpellsById: { ...s.learnedSpellsById, [playerId]: learned },
    })),

  prependRoll: (roll) =>
    set((s) => ({
      rolls: [roll, ...s.rolls].slice(0, 25),
    })),

  setRolls: (rolls) => set({ rolls }),

  setChatMessages: (chatMessages) => set({ chatMessages }),
  setCustomEmojis: (customEmojis) => set({ customEmojis }),
  setPartyMembers: (partyMembers) => set({ partyMembers }),

  setUnreadChatCount: (unreadChatCount) =>
    set({ unreadChatCount: Math.max(0, Math.trunc(unreadChatCount)) }),

  setUnreadMentionCount: (unreadMentionCount) =>
    set({ unreadMentionCount: Math.max(0, Math.trunc(unreadMentionCount)) }),

  markChatRead: async () => {
    const user = get().user;
    if (!user) return;
    // Оптимистично гасим кружок и точку упоминаний, затем сверяемся с сервером.
    set({ unreadChatCount: 0, unreadMentionCount: 0 });
    try {
      const res = await apiFetch<{ unreadCount: number; unreadMentions?: number }>('/api/chat/read', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (typeof res?.unreadCount === 'number') {
        set({ unreadChatCount: Math.max(0, res.unreadCount) });
      }
      if (typeof res?.unreadMentions === 'number') {
        set({ unreadMentionCount: Math.max(0, res.unreadMentions) });
      }
    } catch {
      // Сеть недоступна — оставим ноль до следующего события.
    }
  },

  refreshChatUnread: async () => {
    if (!get().user) return;
    try {
      const res = await apiFetch<{ unreadCount: number; unreadMentions?: number }>('/api/chat/unread');
      if (typeof res?.unreadCount === 'number') {
        set({ unreadChatCount: Math.max(0, res.unreadCount) });
      }
      if (typeof res?.unreadMentions === 'number') {
        set({ unreadMentionCount: Math.max(0, res.unreadMentions) });
      }
    } catch {
      // Тихо: следующий сокет-коннект попробует снова.
    }
  },

  pushMentionAlert: (alert) => {
    const id = `${alert.messageId}-${Date.now()}`;
    set((s) => {
      if (s.mentionAlerts.some((item) => item.messageId === alert.messageId)) return s;
      return {
        mentionAlerts: [...s.mentionAlerts.slice(-2), { ...alert, id, createdAt: Date.now() }],
      };
    });
    window.setTimeout(() => {
      set((s) => ({ mentionAlerts: s.mentionAlerts.filter((item) => item.id !== id) }));
    }, 15000);
  },

  dismissMentionAlert: (id) =>
    set((s) => ({ mentionAlerts: s.mentionAlerts.filter((item) => item.id !== id) })),

  dismissAllMentionAlerts: () => set({ mentionAlerts: [] }),

  focusChatMessage: (messageId) => {
    set({
      activeTab: 'chat',
      focusChatMessageId: messageId,
      unreadChatCount: 0,
      unreadMentionCount: 0,
      mentionAlerts: [],
    });
    void get().markChatRead().catch(() => undefined);
  },

  clearFocusChatMessage: () => set({ focusChatMessageId: null }),

  upsertChatMessage: (message, isIncomingFromOther = false) =>
    set((s) => {
      const idx = s.chatMessages.findIndex((m) => m.id === message.id);
      const isBrandNew = idx === -1;
      const nextMessages = isBrandNew
        ? [...s.chatMessages, message].sort((a, b) => a.id - b.id)
        : s.chatMessages.map((m) => (m.id === message.id ? message : m));

      // Also refresh replyPreview references if an edited message is quoted
      const syncedReplies = isBrandNew
        ? nextMessages
        : nextMessages.map((m) =>
            m.replyToId === message.id && m.replyPreview
              ? {
                  ...m,
                  replyPreview: {
                    ...m.replyPreview,
                    content: message.content,
                    hasAttachments: message.attachments.length > 0,
                    hasPoll: message.pollId !== null,
                  },
                }
              : m
          );

      const shouldIncrementUnread =
        isBrandNew && isIncomingFromOther && s.activeTab !== 'chat';

      return {
        chatMessages: syncedReplies,
        unreadChatCount: shouldIncrementUnread
          ? s.unreadChatCount + 1
          : s.unreadChatCount,
        typingUsers: isBrandNew
          ? s.typingUsers.filter((t) => t.userId !== message.userId)
          : s.typingUsers,
      };
    }),

  removeChatMessage: (messageId) =>
    set((s) => ({
      chatMessages: s.chatMessages
        .filter((m) => m.id !== messageId)
        .map((m) => (m.replyToId === messageId ? { ...m, replyPreview: null } : m)),
    })),

  updateChatPollInStore: (poll) =>
    set((s) => ({
      chatMessages: s.chatMessages.map((m) =>
        m.pollId === poll.id || m.poll?.id === poll.id ? { ...m, poll } : m
      ),
    })),

  setNextSessionInStore: (nextSession) => set({ nextSession }),

  registerTypingUser: (userId, displayName) => {
    const expiresAt = Date.now() + 4000;
    set((s) => {
      if (s.user?.id === userId) return s;
      const rest = s.typingUsers.filter((t) => t.userId !== userId && t.expiresAt > Date.now());
      return { typingUsers: [...rest, { userId, displayName, expiresAt }] };
    });
    window.setTimeout(() => {
      set((s) => ({
        typingUsers: s.typingUsers.filter((t) => t.expiresAt > Date.now()),
      }));
    }, 4200);
  },

  applyLiveTheme: (theme) => {
    const current = get().user;
    applyThemeToDocument(theme, getUserThemeSlot(current));
    set((s) => ({
      user: s.user ? { ...s.user, theme } : null,
    }));
  },

  pushToast: (notice) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...notice, id }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 4500);
  },

  dismissToast: (id) =>
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  /**
   * Открыли вкладку — грузим её срез. Повторные вызовы бесплатны: срез либо
   * уже едет, либо уже приехал. Раньше всё это тянулось на входе сразу, и
   * портал стоял на «Подключение к столу кампании…», пока не приедет вся
   * кампания целиком — со всеми вкладками, чатом и каталогами.
   */
  ensureSections: (ids) => {
    for (const id of ids) {
      if ((get().sections[id] ?? 'idle') !== 'idle') continue;
      set((s) => ({ sections: { ...s.sections, [id]: 'loading' } }));
      void loadSection(id)
        .then(() => set((s) => ({ sections: { ...s.sections, [id]: 'ready' } })))
        .catch(() => set((s) => ({ sections: { ...s.sections, [id]: 'idle' } })));
    }
  },

  /**
   * Мелочь для оболочки: вдохновение, баннер следующей сессии и счётчики
   * непрочитанного. Один маленький запрос вместо целого `/api/chat` с двумя
   * сотнями сообщений и всеми аватарами.
   */
  loadShell: async () => {
    const user = get().user;
    if (!user) return;
    try {
      const shell = await apiFetch<{
        inspirationPoints: number;
        nextSession: NextSessionBanner | null;
        unreadChatCount: number;
        unreadMentionCount: number;
      }>('/api/shell');
      set({
        inspirationPoints: shell.inspirationPoints,
        nextSession: shell.nextSession,
        unreadChatCount: Math.max(0, shell.unreadChatCount ?? 0),
        unreadMentionCount: Math.max(0, shell.unreadMentionCount ?? 0),
      });
    } catch {
      // Оболочка живёт и без этих чисел: вкладки догрузят своё.
    }
    if (user.role === 'dm') {
      void apiFetch<{ users: AuthUser[] }>('/api/dm/users')
        .then((res) => syncAllAccountThemes(res.users))
        .catch(() => undefined);
    }
  },

  refreshBestiary: async () => {
    const bestiaryRes = await apiFetch<{ creatures: BestiaryCreature[] }>('/api/bestiary');
    set((s) => ({
      bestiary: bestiaryRes.creatures,
      sections: { ...s.sections, bestiary: 'ready' },
    }));
  },

  refreshQuests: async () => {
    const res = await apiFetch<{ quests: Quest[] }>('/api/quests');
    set((s) => ({ quests: res.quests, sections: { ...s.sections, quests: 'ready' } }));
  },

  refreshNpcs: async () => {
    const npcsRes = await apiFetch<{ npcs: CampaignNpc[] }>('/api/npcs');
    set((s) => ({ npcs: npcsRes.npcs, sections: { ...s.sections, npcs: 'ready' } }));
  },
  };
});

/**
 * Срез вкладки: запускает загрузку и говорит, можно ли уже рисовать.
 *
 * Пока данные не приехали, страница показывает скелетон — иначе на долю
 * секунды мелькал бы «пустой» раздел. Если запрос сорвался, хук тихо
 * повторяет его раз в три секунды.
 */
export function useSectionData(...ids: SectionId[]): boolean {
  const key = ids.join('|');
  const sections = useCampaignStore((s) => s.sections);
  const ensureSections = useCampaignStore((s) => s.ensureSections);
  const wanted = useMemo(() => key.split('|').filter(Boolean) as SectionId[], [key]);
  const ready = wanted.every((id) => sections[id] === 'ready');

  useEffect(() => {
    ensureSections(wanted);
    if (ready) return undefined;
    const timer = window.setInterval(() => ensureSections(wanted), 3000);
    return () => window.clearInterval(timer);
  }, [ensureSections, wanted, ready]);

  return ready;
}
