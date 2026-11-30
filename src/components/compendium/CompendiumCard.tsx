import React from 'react';
import {
  Check,
  ChevronDown,
  Circle,
  Gem,
  Lock,
  Pencil,
  ScrollText,
  Trash2,
  UserRound,
} from 'lucide-react';
import type { CompendiumEntry, CompendiumKind } from '../../lib/compendium';
import { compendiumImageUrl, isHomebrewSource, rarityTone } from '../../lib/compendium';

const DETAIL_LABELS: Record<string, string> = {
  rarity: 'Редкость',
  attunement: 'Настройка',
  type: 'Тип',
  charges: 'Заряды',
  size: 'Размер',
  speed: 'Скорость',
  ability: 'Характеристики',
  subraces: 'Подрасы',
  skills: 'Навыки',
  tools: 'Инструменты',
  languages: 'Языки',
  equipment: 'Снаряжение',
};

// Редкость показываем отдельным цветным жетоном, а не строкой в списке полей.
const HIDDEN_DETAIL_KEYS = new Set(['subraces', 'rarity']);

function detailRows(details: Record<string, unknown>): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string }> = [];
  for (const [key, value] of Object.entries(details ?? {})) {
    if (HIDDEN_DETAIL_KEYS.has(key)) continue;
    if (value === null || value === undefined || value === '') continue;
    if (Array.isArray(value)) continue;
    if (typeof value === 'object') continue;
    rows.push({ label: DETAIL_LABELS[key] ?? key, value: String(value) });
  }
  return rows.slice(0, 6);
}

const KIND_ICON: Record<CompendiumKind, React.ReactNode> = {
  artifact: <Gem className="w-4 h-4" strokeWidth={1.5} />,
  race: <ScrollText className="w-4 h-4" strokeWidth={1.5} />,
  background: <ScrollText className="w-4 h-4" strokeWidth={1.5} />,
};

interface CompendiumCardProps {
  entry: CompendiumEntry;
  kind: CompendiumKind;
  isDm: boolean;
  expanded: boolean;
  busy: boolean;
  /** Кто выбрал расу/предысторию в конструкторе (только для этих видов). */
  selectedBy: Array<{ playerId: number; label: string }>;
  onToggleExpand: () => void;
  onToggleObtained: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export const CompendiumCard: React.FC<CompendiumCardProps> = ({
  entry,
  kind,
  isDm,
  expanded,
  busy,
  selectedBy,
  onToggleExpand,
  onToggleObtained,
  onEdit,
  onDelete,
}) => {
  const details = detailRows(entry.details);
  const homebrew = isHomebrewSource(entry.source);
  const imageUrl = compendiumImageUrl(entry.image);
  const rarityValue = String(entry.details?.rarity ?? '') || (kind === 'artifact' ? entry.subtitle : '');
  const rarity = rarityTone(rarityValue);
  const subtitleIsRarity =
    Boolean(rarity) && entry.subtitle.trim().toLowerCase() === rarity?.label.toLowerCase();

  return (
    <article
      className={`rim-card flex flex-col ${
        entry.obtained ? 'border-l-2 border-l-positive' : ''
      }`}
    >
      <header className="flex items-start gap-3 p-4">
        <button
          type="button"
          onClick={onToggleExpand}
          className="flex-1 min-w-0 text-left group flex items-start gap-3"
          aria-expanded={expanded}
        >
          <span
            className="shrink-0 w-14 h-14 border border-border bg-surface-raised overflow-hidden flex items-center justify-center"
            style={
              !imageUrl && rarity
                ? {
                    borderColor: rarity.borderColor,
                    backgroundColor: rarity.backgroundColor,
                    color: rarity.color,
                  }
                : undefined
            }
          >
            {imageUrl ? (
              <img
                src={imageUrl}
                alt={entry.name}
                loading="lazy"
                className="w-full h-full object-cover"
              />
            ) : (
              <span className={entry.obtained ? 'text-positive' : rarity ? '' : 'text-muted'}>
                {rarity ? (
                  <Gem className="w-6 h-6" strokeWidth={1.4} />
                ) : (
                  KIND_ICON[kind]
                )}
              </span>
            )}
          </span>
          <span className="min-w-0 flex-1 block">
          <span className="flex items-center gap-2 flex-wrap">
            <h3 className="font-medium text-text truncate">{entry.name}</h3>
            {entry.nameEn ? (
              <span className="font-mono text-[11px] text-muted truncate">{entry.nameEn}</span>
            ) : null}
            {entry.isCustom ? (
              <span className="hud-keycap text-[10px] uppercase tracking-wide text-primary">
                Дом
              </span>
            ) : null}
          </span>
          <span className="mt-1 flex items-center gap-2 flex-wrap">
            {rarity ? (
              <span
                className="inline-flex items-center gap-1 px-1.5 py-0.5 border font-mono text-[10px] uppercase tracking-wide"
                style={{
                  color: rarity.color,
                  borderColor: rarity.borderColor,
                  backgroundColor: rarity.backgroundColor,
                }}
              >
                <Gem className="w-3 h-3" strokeWidth={1.8} />
                {rarity.label}
              </span>
            ) : null}
            {entry.subtitle && !subtitleIsRarity ? (
              <span className="text-xs text-secondary">{entry.subtitle}</span>
            ) : null}
            {entry.source ? (
              <span
                className={`font-mono text-[10px] px-1.5 py-0.5 border ${
                  homebrew
                    ? 'border-warning/40 text-warning'
                    : 'border-border text-muted'
                }`}
              >
                {entry.source}
              </span>
            ) : null}
          </span>
          </span>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          {kind === 'artifact' ? (
            <button
              type="button"
              onClick={onToggleObtained}
              disabled={!isDm || busy}
              title={
                isDm
                  ? entry.obtained
                    ? 'Снять отметку «получено»'
                    : 'Отметить как полученное'
                  : 'Статус «получено» отмечает только Мастер'
              }
              aria-label={entry.obtained ? 'Получено' : 'Не получено'}
              className={`h-8 px-2 flex items-center gap-1.5 border text-xs transition-colors ${
                entry.obtained
                  ? 'border-positive/60 text-positive bg-positive/10'
                  : 'border-border text-muted hover:text-text'
              } ${isDm ? 'cursor-pointer' : 'cursor-not-allowed opacity-80'}`}
            >
              {entry.obtained ? (
                <Check className="w-3.5 h-3.5" strokeWidth={2} />
              ) : isDm ? (
                <Circle className="w-3.5 h-3.5" strokeWidth={1.5} />
              ) : (
                <Lock className="w-3.5 h-3.5" strokeWidth={1.5} />
              )}
              <span className="hidden sm:inline">{entry.obtained ? 'Получено' : 'Не получено'}</span>
            </button>
          ) : null}
          {isDm && entry.isCustom ? (
            <>
              <button
                type="button"
                onClick={onEdit}
                title="Изменить запись"
                className="w-8 h-8 flex items-center justify-center border border-border text-muted hover:text-text transition-colors"
              >
                <Pencil className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={onDelete}
                title="Удалить запись"
                className="w-8 h-8 flex items-center justify-center border border-border text-muted hover:text-negative transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.5} />
              </button>
            </>
          ) : null}
          <button
            type="button"
            onClick={onToggleExpand}
            title={expanded ? 'Свернуть' : 'Развернуть'}
            className="w-8 h-8 flex items-center justify-center border border-border text-muted hover:text-text transition-colors"
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform ${expanded ? 'rotate-180' : ''}`}
              strokeWidth={1.5}
            />
          </button>
        </div>
      </header>

      {kind !== 'artifact' && selectedBy.length > 0 ? (
        <div className="px-4 pb-3 -mt-1 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-muted">Выбрана:</span>
          {selectedBy.map((player) => (
            <span
              key={player.playerId}
              className="h-6 px-2 inline-flex items-center gap-1 border border-primary/50 bg-primary/10 text-[11px] text-text"
              title={`${player.label} выбрал(а) это в конструкторе персонажа`}
            >
              <UserRound className="w-3 h-3" strokeWidth={1.6} />
              {player.label}
            </span>
          ))}
        </div>
      ) : null}

      {details.length > 0 ? (
        <div className="px-4 pb-3 flex flex-wrap gap-x-4 gap-y-1">
          {details.map((row) => (
            <span key={row.label} className="text-[11px] text-muted">
              <span className="text-secondary">{row.label}:</span> {row.value}
            </span>
          ))}
        </div>
      ) : null}

      {expanded ? (
        <div className="px-4 pb-4 space-y-3 border-t border-border pt-3">
          {imageUrl ? (
            <img
              src={imageUrl}
              alt={entry.name}
              loading="lazy"
              className="w-full max-h-72 object-cover border border-border"
            />
          ) : null}
          {entry.description ? (
            <p className="text-sm text-secondary leading-relaxed whitespace-pre-line">
              {entry.description}
            </p>
          ) : null}
          {entry.traits.length > 0 ? (
            <ul className="space-y-2">
              {entry.traits.map((trait, index) => (
                <li key={`${trait.name}-${index}`} className="text-sm">
                  <span className="text-text font-medium">{trait.name}. </span>
                  <span className="text-secondary leading-relaxed">{trait.text}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {kind === 'artifact' && entry.obtained && entry.obtainedAt ? (
            <p className="font-mono text-[10px] text-muted">
              Отмечено Мастером: {entry.obtainedAt}
            </p>
          ) : null}
        </div>
      ) : null}
    </article>
  );
};
