import React, { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { useAuthStore } from '@/stores/useAuthStore';

interface RequireAuthProps {
  children: React.ReactElement;
}

type AuthCheckState = 'checking' | 'authenticated' | 'unauthenticated';

export const RequireAuth: React.FC<RequireAuthProps> = ({ children }) => {
  const location = useLocation();
  const isElectron = Boolean(window.novaDesktop?.getAuthStatus);
  const [checkState, setCheckState] = useState<AuthCheckState>(
    isElectron ? 'checking' : 'authenticated'
  );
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
    void window.novaDesktop
      .getAuthStatus()
      .then((res) => {
        if (!active) return;
        if (res?.authenticated) {
          const identity = res.usernameOrEmail || 'Nova User';
          useAuthStore.getState().login({
            id: 'electron-session',
            name: identity,
            email: identity.includes('@') ? identity : '',
            role: 'user',
          });
          setCheckState('authenticated');
        } else {
          useAuthStore.getState().logout();
          setCheckState('unauthenticated');
        }
      })
      .catch(() => {
        if (!active) return;
        useAuthStore.getState().logout();
        setCheckState('unauthenticated');
      });

    return () => {
      active = false;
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
    return <Navigate to="/auth" replace state={{ from: location.pathname }} />;
  }

  return children;
};

export default RequireAuth;
