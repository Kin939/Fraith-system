import React from 'react';
import { AtSign, MessageSquare, X } from 'lucide-react';
import { PlayerAvatar } from '../common/PlayerAvatar';
import { useCampaignStore } from '../../lib/store';

/**
 * Всплывающее уведомление «вас упомянули в чате».
 *
 * Живёт в корне приложения, поэтому видно на любой вкладке. В самом
 * мессенджере не показывается: там сообщение и так перед глазами
 * (см. store.focusChatMessage и обработчик `chat:mention`).
 */
export const MentionNotifications: React.FC = () => {
  const alerts = useCampaignStore((s) => s.mentionAlerts);
  const dismissMentionAlert = useCampaignStore((s) => s.dismissMentionAlert);
  const dismissAllMentionAlerts = useCampaignStore((s) => s.dismissAllMentionAlerts);
  const focusChatMessage = useCampaignStore((s) => s.focusChatMessage);

  if (alerts.length === 0) return null;

  return (
    <div className="fixed top-4 right-4 z-[60] flex flex-col gap-2 w-[19.5rem] max-w-[calc(100vw-2rem)]">
      {alerts.length > 1 && (
        <button
          type="button"
          onClick={dismissAllMentionAlerts}
          className="self-end h-6 px-2 text-[10px] font-mono uppercase tracking-wide text-muted hover:text-text bg-deep/90 border border-border"
        >
          скрыть все ({alerts.length})
        </button>
      )}

      {alerts.map((alert) => (
        <div
          key={alert.id}
          role="status"
          className="relative bg-raised border border-border border-l-2 border-l-primary shadow-glass p-3 animate-[uiEnter_180ms_cubic-bezier(0.22,1,0.36,1)]"
        >
          <div className="flex items-start gap-2.5">
            <PlayerAvatar
              avatarUrl={alert.senderAvatarUrl}
              displayName={alert.senderName}
              role={alert.senderRole}
              playerId={alert.senderPlayerId}
              size="sm"
              showRoleBadge={false}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wide text-primary">
                <AtSign className="w-3 h-3" strokeWidth={2} />
                вас упомянули
              </div>
              <div className="text-xs text-text font-medium truncate mt-0.5">
                {alert.senderName}
              </div>
              <p className="text-[11px] text-secondary leading-snug mt-1 line-clamp-2 break-words">
                {alert.excerpt || 'Вложение или голосование'}
              </p>
              <div className="mt-2 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => focusChatMessage(alert.messageId)}
                  className="h-7 px-2.5 text-[11px] inline-flex items-center gap-1.5 bg-primary/15 border border-primary/50 text-primary hover:bg-primary/25 transition-colors"
                >
                  <MessageSquare className="w-3 h-3" strokeWidth={1.75} />
                  Открыть чат
                </button>
                <button
                  type="button"
                  onClick={() => dismissMentionAlert(alert.id)}
                  className="h-7 px-2 text-[11px] text-muted hover:text-text transition-colors"
                >
                  Позже
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => dismissMentionAlert(alert.id)}
              className="text-muted hover:text-text p-0.5 shrink-0"
              title="Скрыть уведомление"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};
