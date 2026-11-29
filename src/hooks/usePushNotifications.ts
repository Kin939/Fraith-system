/**
 * Состояние Web Push для панели настроек.
 *
 * Хук ничего не показывает пользователю и не запрашивает разрешение при
 * монтировании: он только синхронизирует браузер с сервером, если разрешение
 * уже выдано раньше. Разрешение запрашивается исключительно по кнопке.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../lib/api';
import { DEFAULT_PUSH_PREFERENCES, type PushPreferences, type PushStatus } from '../lib/push';
import {
  apiSubscribe,
  apiUnsubscribe,
  fetchPushStatus,
  getBrowserSubscription,
  getPermissionState,
  getVapidPublicKey,
  isPushSupported,
  patchPushPreferences,
  requestPermission,
  sendTestPush,
  subscribeBrowser,
  type PushPermissionState,
} from '../lib/pushClient';

export interface UsePushNotificationsResult {
  supported: boolean;
  /** Настроен ли сервер (есть публичный VAPID-ключ). */
  configured: boolean;
  permission: PushPermissionState;
  /** Есть ли активная подписка в этом браузере. */
  subscribed: boolean;
  /** Сколько устройств подписано в D1. */
  devices: number;
  preferences: PushPreferences;
  loading: boolean;
  busy: boolean;
  error: string | null;
  /** Включить: регистрация SW → разрешение → подписка → сервер. */
  enable: () => Promise<void>;
  /** Выключить: удалить на сервере и в браузере. */
  disable: () => Promise<void>;
  togglePreference: (key: keyof PushPreferences, value: boolean) => Promise<void>;
  sendTest: () => Promise<{ ok: boolean; message: string }>;
  refresh: () => Promise<void>;
}

function describeError(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return 'Неизвестная ошибка';
}

export function usePushNotifications(enabled = true): UsePushNotificationsResult {
  const [supported] = useState(() => isPushSupported());
  const [permission, setPermission] = useState<PushPermissionState>(() => getPermissionState());
  const [configured, setConfigured] = useState(false);
  const [subscribed, setSubscribed] = useState(false);
  const [devices, setDevices] = useState(0);
  const [preferences, setPreferences] = useState<PushPreferences>(DEFAULT_PUSH_PREFERENCES);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const applyStatus = useCallback((status: PushStatus) => {
    if (!mountedRef.current) return;
    setConfigured(Boolean(status.publicKey));
    setDevices(status.devices ?? 0);
    setPreferences(status.preferences ?? DEFAULT_PUSH_PREFERENCES);
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    try {
      const [status, browserSubscription, publicKey] = await Promise.all([
        fetchPushStatus(),
        supported ? getBrowserSubscription() : Promise.resolve(null),
        supported ? getVapidPublicKey() : Promise.resolve(null),
      ]);
      applyStatus(status);
      setConfigured(Boolean(status.publicKey ?? publicKey));
      setSubscribed(Boolean(browserSubscription));
      setPermission(getPermissionState());

      // Подписка есть в браузере, но сервер о ней не знает — переотправляем.
      if (
        browserSubscription &&
        status.endpoints &&
        !status.endpoints.includes(browserSubscription.endpoint)
      ) {
        const updated = await apiSubscribe(browserSubscription);
        applyStatus(updated);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      if (mountedRef.current) setError(describeError(err));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [applyStatus, enabled, supported]);

  // Первичная синхронизация + реакция на сообщения service worker.
  useEffect(() => {
    mountedRef.current = true;
    if (!enabled) {
      setLoading(false);
      return () => {
        mountedRef.current = false;
      };
    }
    void refresh();

    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      return () => {
        mountedRef.current = false;
      };
    }

    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; message?: string } | null;
      if (!data?.type) return;
      if (data.type === 'push:subscription-changed') {
        void refresh();
      } else if (data.type === 'push:subscription-failed') {
        setError(data.message || 'Не удалось переподписаться на уведомления');
      }
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => {
      mountedRef.current = false;
      navigator.serviceWorker.removeEventListener('message', onMessage);
    };
  }, [enabled, refresh]);

  const enable = useCallback(async () => {
    setError(null);
    if (!supported) {
      setError('Ваш браузер не поддерживает уведомления');
      return;
    }
    setBusy(true);
    try {
      const publicKey = (await getVapidPublicKey(true)) ?? '';
      if (!publicKey) {
        setError('Push не настроен на сервере: не задан публичный VAPID-ключ');
        return;
      }

      const permissionResult = await requestPermission();
      setPermission(permissionResult);
      if (permissionResult !== 'granted') {
        if (permissionResult === 'denied') {
          setError('Разрешение на уведомления запрещено в настройках браузера');
        }
        return;
      }

      const previous = await getBrowserSubscription();
      const subscription = await subscribeBrowser(publicKey);
      const status = await apiSubscribe(subscription, previous?.endpoint);
      applyStatus(status);
      setSubscribed(true);
      setDevices((current) => Math.max(current, status.devices ?? 1));
    } catch (err) {
      setError(describeError(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [applyStatus, supported]);

  const disable = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      const subscription = await getBrowserSubscription();
      if (subscription) {
        try {
          await apiUnsubscribe(subscription.endpoint);
        } catch {
          // Если сервер недоступен, локальную подписку всё равно убираем.
        }
        await subscription.unsubscribe();
      }
      setSubscribed(false);
      await refresh();
    } catch (err) {
      setError(describeError(err));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [refresh]);

  const togglePreference = useCallback(
    async (key: keyof PushPreferences, value: boolean) => {
      const previous = preferences;
      setPreferences({ ...previous, [key]: value });
      try {
        const status = await patchPushPreferences({ [key]: value });
        applyStatus(status);
      } catch (err) {
        setPreferences(previous);
        setError(describeError(err));
      }
    },
    [applyStatus, preferences]
  );

  const sendTest = useCallback(async () => {
    setError(null);
    try {
      const res = await sendTestPush();
      if (res?.ok) {
        return { ok: true, message: 'Тестовое уведомление отправлено — проверьте системные уведомления' };
      }
      const reason = res?.result?.reason;
      const message =
        res?.error ??
        (reason === 'no-subscriptions'
          ? 'Нет активной подписки — сначала включите уведомления'
          : reason === 'muted'
            ? 'Уведомления выключены в настройках'
            : 'Уведомление не доставлено: push-сервис отклонил запрос');
      setError(message);
      return { ok: false, message };
    } catch (err) {
      const message = describeError(err);
      setError(message);
      return { ok: false, message };
    }
  }, []);

  return {
    supported,
    configured,
    permission,
    subscribed,
    devices,
    preferences,
    loading,
    busy,
    error,
    enable,
    disable,
    togglePreference,
    sendTest,
    refresh,
  };
}
