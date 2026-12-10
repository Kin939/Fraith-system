/**
 * Темы поля доски.
 *
 * Тема меняет только холст (фон + цвет сетки), интерфейс остаётся тёмным:
 * так доска читается одинаково при любой теме сайта. «Как у доски» —
 * значение, которое задал Мастер в настройках доски (`bgColor`).
 */

export type BoardThemeId =
  | 'board'
  | 'night'
  | 'graphite'
  | 'ocean'
  | 'emerald'
  | 'blood'
  | 'parchment';

export interface BoardTheme {
  id: BoardThemeId;
  label: string;
  /** Фон поля. У темы «как у доски» берётся из настроек доски. */
  background: string;
  /** Цвет линий/точек сетки. */
  grid: string;
}

export const BOARD_THEMES: BoardTheme[] = [
  { id: 'board', label: 'Как у доски', background: '', grid: 'rgba(148, 163, 184, 0.22)' },
  { id: 'night', label: 'Ночь', background: '#080b12', grid: 'rgba(120, 140, 175, 0.20)' },
  { id: 'graphite', label: 'Графит', background: '#14171c', grid: 'rgba(160, 168, 180, 0.18)' },
  { id: 'ocean', label: 'Океан', background: '#07161f', grid: 'rgba(86, 180, 214, 0.22)' },
  { id: 'emerald', label: 'Изумруд', background: '#0a1712', grid: 'rgba(96, 200, 150, 0.20)' },
  { id: 'blood', label: 'Багровый', background: '#170c10', grid: 'rgba(214, 110, 130, 0.20)' },
  { id: 'parchment', label: 'Пергамент', background: '#e6dcc4', grid: 'rgba(92, 72, 44, 0.22)' },
];

const STORAGE_KEY = 'fraith.board-theme';

export function isBoardThemeId(value: unknown): value is BoardThemeId {
  return typeof value === 'string' && BOARD_THEMES.some((theme) => theme.id === value);
}

export function readBoardTheme(): BoardThemeId {
  if (typeof window === 'undefined') return 'board';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return isBoardThemeId(raw) ? raw : 'board';
  } catch {
    return 'board';
  }
}

export function writeBoardTheme(theme: BoardThemeId): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // приватный режим — тема не переживёт перезагрузку
  }
}

export function resolveBoardTheme(id: BoardThemeId): BoardTheme {
  return BOARD_THEMES.find((theme) => theme.id === id) ?? BOARD_THEMES[0];
}
