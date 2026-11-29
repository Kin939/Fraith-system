import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, BellOff, BellRing, Check, Info, Loader2, Send, X } from 'lucide-react';
import { usePushNotifications } from '../../hooks/usePushNotifications';
import type { PushPreferences } from '../../lib/push';
import { useCampaignStore } from '../../lib/store';
import { MentionsBadge } from './MentionsBadge';

/**
 * Настройки системных (Web Push) уведомлений.
 *
 * Колокольчик в шапке мессенджера + HUD-панель. Никаких модалок при загрузке:
 * разрешение спрашивается только по кнопке «Включить уведомления».
 */
export const NotificationSettings: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [panelPosition, setPanelPosition] = useState<{ top: number; right: number }>({
    top: 64,
    right: 16,
  });
  const [testMessage, setTestMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const unreadMentionCount = useCampaignStore((s) => s.unreadMentionCount);

  const push = usePushNotifications();

  const reposition = useCallback(() => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setPanelPosition({
      top: rect.bottom + 8,
      right: Math.max(12, window.innerWidth - rect.right),
    });
  }, []);

  const openPanel = () => {
    reposition();
    setTestMessage(null);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    reposition();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('resize', reposition);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('resize', reposition);
    };
  }, [open, reposition]);

  const handleTest = async () => {
    const result = await push.sendTest();
    setTestMessage({ ok: result.ok, text: result.message });
  };

  /** Человеческий статус: одно короткое предложение, без технического шума. */
  const status = (() => {
    if (!push.supported) {
      return { tone: 'muted', text: 'Браузер не поддерживает уведомления' } as const;
    }
    if (!push.configured) {
      return { tone: 'warning', text: 'Push не настроен на сервере' } as const;
    }
    if (push.permission === 'denied') {
      return { tone: 'negative', text: 'Запрещено в настройках браузера' } as const;
    }
    if (push.subscribed) {
      return {
        tone: 'positive',
        text: push.devices > 1 ? `Активно · устройств: ${push.devices}` : 'Активно',
      } as const;
    }
    if (push.permission === 'granted') {
      return { tone: 'warning', text: 'Разрешение есть, подписка не создана' } as const;
    }
    return { tone: 'muted', text: 'Выключено' } as const;
  })();

  const toneClass: Record<string, string> = {
    positive: 'text-positive',
    negative: 'text-negative',
    warning: 'text-warning',
    muted: 'text-muted',
  };
  const dotClass: Record<string, string> = {
    positive: 'bg-positive',
    negative: 'bg-negative',
    warning: 'bg-warning',
    muted: 'bg-secondary/50',
  };

  const toggles: Array<{
    key: keyof PushPreferences;
    label: string;
    hint?: string;
    disabled?: boolean;
  }> = [
    { key: 'mentionNotifications', label: 'Упоминания через «@»' },
    { key: 'turnNotifications', label: 'Мой ход в бою', hint: 'скоро', disabled: true },
    { key: 'questNotifications', label: 'Новые квесты', hint: 'скоро', disabled: true },
  ];

  const canEnable =
    push.supported && push.configured && push.permission !== 'denied' && !push.busy;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => (open ? setOpen(false) : openPanel())}
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Уведомления"
        className={`relative h-8 w-8 inline-flex items-center justify-center border transition-colors ${
          open
            ? 'border-primary/70 text-primary bg-primary/10'
            : 'border-border text-secondary hover:text-primary hover:border-primary/60'
        }`}
        style={push.subscribed ? { boxShadow: '0 0 0 1px color-mix(in srgb, var(--primary) 35%, transparent)' } : undefined}
      >
        {push.subscribed ? (
          <BellRing className="w-4 h-4" strokeWidth={1.5} />
        ) : (
          <Bell className="w-4 h-4" strokeWidth={1.5} />
        )}
        <MentionsBadge count={unreadMentionCount} />
      </button>

      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label="Настройки уведомлений"
          className="fixed z-[70] w-[20.5rem] max-w-[calc(100vw-1.5rem)] glass-panel hud-cut border border-border shadow-glass p-3 space-y-3 animate-[uiEnter_160ms_cubic-bezier(0.22,1,0.36,1)]"
          style={{ top: panelPosition.top, right: panelPosition.right }}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Bell className="w-3.5 h-3.5 text-primary" strokeWidth={1.5} />
                <h3 className="text-xs font-medium text-text">Уведомления</h3>
              </div>
              <div className="mt-1 flex items-center gap-1.5">
                <span className={`w-1.5 h-1.5 rounded-full ${dotClass[status.tone]}`} />
                <span className={`text-[11px] ${toneClass[status.tone]}`}>{status.text}</span>
                {push.loading && <Loader2 className="w-3 h-3 text-muted animate-spin" strokeWidth={1.5} />}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-muted hover:text-text shrink-0"
              aria-label="Закрыть"
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.5} />
            </button>
          </div>

          {!push.supported && (
            <p className="text-[11px] text-secondary leading-snug flex gap-1.5">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-muted" strokeWidth={1.5} />
              <span>
                Ваш браузер не поддерживает уведомления. Мессенджер и всплывающие подсказки работают
                как раньше.
              </span>
            </p>
          )}

          {push.supported && !push.configured && (
            <p className="text-[11px] text-secondary leading-snug flex gap-1.5">
              <Info className="w-3.5 h-3.5 shrink-0 mt-0.5 text-warning" strokeWidth={1.5} />
              <span>
                На сервере не задан публичный VAPID-ключ, поэтому подписка недоступна. Инструкция — в
                README_NOTIFICATIONS.md.
              </span>
            </p>
          )}

          {push.supported && push.permission === 'denied' && (
            <div className="border border-border bg-deep/70 p-2.5 space-y-1.5">
              <div className="text-[11px] font-mono uppercase tracking-wide text-warning">
                Как вернуть разрешение
              </div>
              <ul className="text-[11px] text-secondary leading-snug space-y-1 list-disc pl-4">
                <li>
                  <span className="text-text">Chrome / Edge:</span> значок замка слева от адреса →
                  «Уведомления» → «Разрешить», затем обновите страницу.
                </li>
                <li>
                  <span className="text-text">Firefox:</span> значок замка → «Настройки
                  разрешений» → снять блокировку для уведомлений.
                </li>
                <li>
                  <span className="text-text">Safari:</span> «Safari» → «Настройки для этого
                  сайта» → «Уведомления» → «Разрешить».
                </li>
                <li>
                  <span className="text-text">iPhone / iPad:</span> сначала «Поделиться» →
                  «На экран «Домой»», затем включите уведомления уже в установленном приложении.
                </li>
              </ul>
            </div>
          )}

          {push.supported && push.configured && push.permission !== 'denied' && (
            <div className="flex items-center gap-2">
              {push.subscribed ? (
                <>
                  <button
                    type="button"
                    onClick={() => void push.disable()}
                    disabled={push.busy}
                    className="anime-btn-secondary flex-1 h-8 px-3 text-xs inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    {push.busy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                    ) : (
                      <BellOff className="w-3.5 h-3.5" strokeWidth={1.5} />
                    )}
                    <span>Отключить</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleTest()}
                    disabled={push.busy}
                    className="anime-btn-secondary h-8 px-2.5 text-xs inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                    title="Отправить тестовое уведомление"
                  >
                    <Send className="w-3.5 h-3.5" strokeWidth={1.5} />
                    <span>Тест</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void push.enable()}
                  disabled={!canEnable}
                  className="anime-btn-primary w-full h-8 px-3 text-xs inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
                >
                  {push.busy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.5} />
                  ) : (
                    <BellRing className="w-3.5 h-3.5" strokeWidth={1.5} />
                  )}
                  <span>Включить уведомления</span>
                </button>
              )}
            </div>
          )}

          <div className="space-y-1.5 border-t border-border pt-2">
            <div className="text-[10px] font-mono uppercase tracking-wide text-muted">
              Присылать push
            </div>
            {toggles.map((toggle) => {
              const checked = Boolean(push.preferences[toggle.key]);
              const disabled =
                toggle.disabled || !push.supported || push.permission === 'denied' || !push.subscribed;
              return (
                <div key={toggle.key} className="flex items-center justify-between gap-2 min-h-7">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`text-[11px] truncate ${
                        disabled ? 'text-muted' : 'text-secondary'
                      }`}
                    >
                      {toggle.label}
                    </span>
                    {toggle.hint && (
                      <span className="text-[9px] font-mono uppercase tracking-wide text-muted border border-border px-1">
                        {toggle.hint}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={checked}
                    aria-label={toggle.label}
                    disabled={disabled}
                    onClick={() => void push.togglePreference(toggle.key, !checked)}
                    className={`w-9 h-5 border relative shrink-0 transition-colors ${
                      checked ? 'border-primary/70 bg-primary/10' : 'border-border'
                    } ${disabled ? 'opacity-45 cursor-not-allowed' : ''}`}
                  >
                    <span
                      className={`absolute top-0.5 w-3.5 h-3.5 transition-all ${
                        checked ? 'right-0.5 bg-primary' : 'left-0.5 bg-secondary/60'
                      }`}
                    />
                  </button>
                </div>
              );
            })}
          </div>

          {(push.error || testMessage) && (
            <div
              className={`text-[11px] leading-snug flex gap-1.5 ${
                (testMessage?.ok ?? false) ? 'text-positive' : 'text-negative'
              }`}
            >
              {(testMessage?.ok ?? false) ? (
                <Check className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={2} />
              ) : (
                <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" strokeWidth={1.5} />
              )}
              <span>{testMessage?.text ?? push.error}</span>
            </div>
          )}

          <p className="text-[10px] text-muted leading-snug border-t border-border pt-2">
            Уведомления приходят, даже когда вкладка закрыта. Понадобится только разрешение браузера —
            один клик.
          </p>
        </div>
      )}
    </>
  );
};

export default NotificationSettings;
