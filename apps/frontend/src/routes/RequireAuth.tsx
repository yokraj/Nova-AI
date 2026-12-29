import React, { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuthStore } from '@/stores/useAuthStore';

interface RequireAuthProps {
  children: React.ReactElement;
}

type AuthCheckState = 'checking' | 'authenticated' | 'unauthenticated';

const AUTH_CHECK_TIMEOUT_MS = 3000;

export const RequireAuth: React.FC<RequireAuthProps> = ({ children }) => {
  const location = useLocation();
  const isElectron = Boolean(window.novaDesktop?.getAuthStatus);
  const [checkState, setCheckState] = useState<AuthCheckState>(
    isElectron ? 'checking' : 'authenticated'
  );
  const [authError, setAuthError] = useState<string | null>(null);
  const [authTick, setAuthTick] = useState(0);

  useEffect(() => {
    if (!isElectron) return;
    const onAuthChanged = () => setAuthTick((t) => t + 1);
    window.addEventListener('nova:auth-changed', onAuthChanged);
    return () => {
      window.removeEventListener('nova:auth-changed', onAuthChanged);
    };
  }, [isElectron]);

  useEffect(() => {
    if (!isElectron || !window.novaDesktop?.getAuthStatus) {
      setCheckState('authenticated');
      return;
    }

    let active = true;
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!active || settled) return;
      settled = true;
      useAuthStore.getState().logout();
      setAuthError('Authentication check timed out. Please sign in or verify the desktop runtime.');
      setCheckState('unauthenticated');
    }, AUTH_CHECK_TIMEOUT_MS);

    let statusPromise: Promise<{ authenticated: boolean; usernameOrEmail?: string }>;
    try {
      statusPromise = Promise.resolve(window.novaDesktop.getAuthStatus());
    } catch {
      window.clearTimeout(timer);
      useAuthStore.getState().logout();
      setAuthError('Unable to reach desktop authentication service. Please sign in again.');
      setCheckState('unauthenticated');
      return;
    }

    void statusPromise
      .then((res) => {
        if (!active || settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (res?.authenticated) {
          const identity = res.usernameOrEmail || 'Nova User';
          useAuthStore.getState().login({
            id: 'electron-session',
            name: identity,
            email: identity.includes('@') ? identity : '',
            role: 'user',
          });
          setAuthError(null);
          setCheckState('authenticated');
        } else {
          useAuthStore.getState().logout();
          setAuthError(null);
          setCheckState('unauthenticated');
        }
      })
      .catch(() => {
        if (!active || settled) return;
        settled = true;
        window.clearTimeout(timer);
        useAuthStore.getState().logout();
        setAuthError('Unable to verify session status. Please sign in again.');
        setCheckState('unauthenticated');
      });

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [isElectron, location.pathname, authTick]);

  if (checkState === 'checking') {
    return (
      <div className="h-screen w-full flex flex-col items-center justify-center bg-[#07090f] text-slate-300 space-y-3">
        <Loader2 className="w-7 h-7 animate-spin text-indigo-400" />
        <span className="text-xs tracking-wide text-slate-400">
          Checking Nova session...
        </span>
      </div>
    );
  }

  if (checkState === 'unauthenticated') {
    return (
      <Navigate
        to="/auth"
        replace
        state={{ from: location.pathname, ...(authError ? { authError } : {}) }}
      />
    );
  }

  return children;
};

export default RequireAuth;
