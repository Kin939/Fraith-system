import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { useCampaignStore } from '../lib/store';
import type { AuthUser } from '../lib/types';

export function useAuth() {
  const user = useCampaignStore((s) => s.user);
  const authReady = useCampaignStore((s) => s.authReady);
  const setUser = useCampaignStore((s) => s.setUser);
  const setAuthReady = useCampaignStore((s) => s.setAuthReady);
  const loadShell = useCampaignStore((s) => s.loadShell);
  const ensureSections = useCampaignStore((s) => s.ensureSections);
  const [authError, setAuthError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch<{ user: AuthUser }>('/api/auth/me', { timeoutMs: 8000 });
        if (cancelled) return;
        setUser(res.user);
        // Портал рисуется сразу, как только известен игрок. Всё остальное —
        // счётчики оболочки и данные вкладок — приезжает следом, каждая
        // вкладка сама, когда её открывают.
        setAuthReady(true);
        void loadShell();
        ensureSections(['characters']);
      } catch {
        if (!cancelled) {
          setUser(null);
        }
      } finally {
        if (!cancelled) {
          setAuthReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setUser, setAuthReady, loadShell, ensureSections]);

  const login = useCallback(
    async (username: string, password: string) => {
      setLoading(true);
      setAuthError(null);
      try {
        const res = await apiFetch<{ user: AuthUser }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        });
        setUser(res.user);
        setAuthReady(true);
        void loadShell();
        ensureSections(['characters']);
        return true;
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Ошибка входа');
        return false;
      } finally {
        setLoading(false);
      }
    },
    [setUser, setAuthReady, loadShell, ensureSections]
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } finally {
      setUser(null);
    }
  }, [setUser]);

  return {
    user,
    authReady,
    loading,
    authError,
    login,
    logout,
  };
}
