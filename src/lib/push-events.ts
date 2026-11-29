/**
 * Адаптер «событие кампании → Web Push».
 *
 * Точка входа одна: `onChatMessageCreated(...)`. Её вызывает обработчик
 * создания сообщения сразу после записи в D1 и рассылки по сокету. Такой
 * адаптер легко встроить в любую другую точку (новый чат, комментарий к опросу)
 * и так же легко расширить на бой/квесты — общий транспорт один, `notifyUsers`.
 */
import { buildChatMessageUrl, pushBodyExcerpt, type PushPayload } from './push';
import { notifyUsersInBackground, type NotifyResult, type PushEnv } from './webpush';

/** Контекст выполнения Workers (`ctx.waitUntil`). */
export interface PushExecutionContext {
  waitUntil: (promise: Promise<unknown>) => void;
}

/** Минимум полей сообщения, который нужен для push. */
export interface PushableChatMessage {
  id: number;
  content: string;
  /** Кого упомянули (уже без автора, резолв делается в обработчике). */
  mentions: number[];
  userId: number;
  senderDisplayName: string;
  senderUsername?: string | null;
}

/**
 * Tag схлопывания: в кампании один общий чат, поэтому все уведомления
 * мессенджера заменяют друг друга — без «простыни» из тостов.
 */
export function chatNotificationTag(): string {
  return 'chat-main';
}

export function buildMentionPushPayload(message: PushableChatMessage): PushPayload {
  return {
    title: `${message.senderDisplayName} упомянул вас`,
    body: pushBodyExcerpt(message.content),
    url: buildChatMessageUrl(message.id),
    tag: chatNotificationTag(),
    data: {
      kind: 'mention',
      messageId: message.id,
      senderUserId: message.userId,
      senderUsername: message.senderUsername ?? null,
    },
  };
}

/**
 * Пуш об упоминании. Ничего не блокирует: работа уходит в `ctx.waitUntil`,
 * поэтому broadcast по сокету и ответ клиенту не ждут push-сервис.
 */
export function onChatMessageCreated(
  env: PushEnv,
  ctx: PushExecutionContext | undefined,
  message: PushableChatMessage
): Promise<NotifyResult> | null {
  if (message.mentions.length === 0) return null;
  const recipients = message.mentions.filter((id) => id !== message.userId);
  if (recipients.length === 0) return null;
  return notifyUsersInBackground(ctx, env, recipients, buildMentionPushPayload(message), {
    channel: 'mention',
    urgency: 'normal',
    ttl: 43200,
  });
}
