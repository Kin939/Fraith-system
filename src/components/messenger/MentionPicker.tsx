import React, { useEffect, useMemo, useRef } from 'react';
import { AtSign, Crown } from 'lucide-react';
import { PlayerAvatar } from '../common/PlayerAvatar';
import type { MentionCandidate } from '../../lib/mentions';
import type { PlayerId, UserRole } from '../../lib/types';

export interface MentionPickerMember extends MentionCandidate {
  role: UserRole;
  playerId: PlayerId | null;
  avatarUrl?: string | null;
}

interface MentionPickerProps {
  members: MentionPickerMember[];
  activeIndex: number;
  query: string;
  onSelect: (member: MentionPickerMember) => void;
  onHover: (index: number) => void;
  onClose: () => void;
}

/**
 * Подсказка «кого пингануть» — появляется, как только в поле ввода набрали «@».
 * Управление с клавиатуры живёт в родителе (Enter/Tab/стрелки), здесь — только
 * отрисовка и клики мышью.
 */
export const MentionPicker: React.FC<MentionPickerProps> = ({
  members,
  activeIndex,
  query,
  onSelect,
  onHover,
  onClose,
}) => {
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const active = list.querySelector<HTMLElement>(`[data-mention-index="${activeIndex}"]`);
    active?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const heading = useMemo(
    () => (query.trim() ? `Упоминание по «${query.trim()}»` : 'Кого пингануть'),
    [query]
  );

  return (
    <div
      className="absolute bottom-[calc(100%+8px)] left-0 z-40 w-[19rem] max-w-[calc(100vw-2rem)] bg-deep border border-border shadow-glass"
      onMouseDown={(event) => {
        // Клик по списку не должен уводить фокус из textarea.
        event.preventDefault();
      }}
    >
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 border-b border-border bg-surface">
        <span className="inline-flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wide text-secondary">
          <AtSign className="w-3 h-3" strokeWidth={1.75} /> {heading}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-[10px] font-mono uppercase text-muted hover:text-text"
        >
          esc
        </button>
      </div>

      <div ref={listRef} className="max-h-56 overflow-y-auto">
        {members.length === 0 ? (
          <div className="px-3 py-3 text-[11px] text-muted">Никого не нашли — попробуйте другое имя.</div>
        ) : (
          members.map((member, index) => {
            const active = index === activeIndex;
            return (
              <button
                key={member.id}
                type="button"
                data-mention-index={index}
                onMouseEnter={() => onHover(index)}
                onClick={() => onSelect(member)}
                className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-left border-l-2 transition-colors ${
                  active
                    ? 'bg-primary/10 border-l-primary'
                    : 'border-l-transparent hover:bg-raised/50'
                }`}
              >
                <PlayerAvatar
                  avatarUrl={member.avatarUrl ?? null}
                  displayName={member.displayName}
                  role={member.role}
                  playerId={member.playerId}
                  size="xs"
                  showRoleBadge={false}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="text-xs text-text truncate">{member.displayName}</span>
                    {member.role === 'dm' && (
                      <Crown className="w-3 h-3 text-primary shrink-0" strokeWidth={1.75} />
                    )}
                  </span>
                  <span className="block text-[10px] font-mono text-muted truncate">
                    @{member.username}
                  </span>
                </span>
                {active && (
                  <span className="text-[10px] font-mono uppercase text-primary shrink-0">enter</span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
