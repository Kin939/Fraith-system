import React from 'react';

/**
 * Красная точка «есть непрочитанные упоминания» на колокольчике.
 * Живёт на обводке кнопки, поэтому позиционируется абсолютно.
 */
export const MentionsBadge: React.FC<{ count: number; className?: string }> = ({
  count,
  className = '',
}) => {
  if (count <= 0) return null;
  return (
    <span
      aria-label={`Непрочитанных упоминаний: ${count}`}
      className={`absolute -top-1 -right-1 min-w-[0.95rem] h-[0.95rem] px-[0.2rem] inline-flex items-center justify-center rounded-full bg-negative text-[9px] font-mono font-medium text-white leading-none tabular-nums ring-1 ring-deep ${className}`}
    >
      {count > 9 ? '9+' : count}
    </span>
  );
};

export default MentionsBadge;
