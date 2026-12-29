import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2, Eye, EyeOff, Loader2, LogOut, ShieldCheck } from 'lucide-react';
import redPandaImg from '@/assets/red-panda-core.jpg';

type AuthTab = 'signin' | 'register';

interface AuthStatus {
  authenticated: boolean;
  usernameOrEmail?: string;
}

const ERROR_MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: 'Invalid username/email or password.',
  INVALID_CREDENTIALS_INPUT: 'Please enter both username/email and password.',
  INVALID_REGISTRATION_INPUT: 'Enter a valid email, username, and a password of at least 8 characters.',
  ACCOUNT_EXISTS: 'An account with that email or username already exists.',
  REGISTRATION_REJECTED: 'Registration was rejected. Please check your details.',
  BACKEND_TIMEOUT: 'Local backend timed out. Please try again.',
  BACKEND_UNAVAILABLE: 'Local Nova backend is offline. Start FastAPI on 127.0.0.1:8000 to sign in.',
};

export const AuthPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const navAuthError =
    (location.state as { authError?: string } | null)?.authError || null;
  const [tab, setTab] = useState<AuthTab>('signin');
  const [status, setStatus] = useState<AuthStatus>({ authenticated: false });
  const [loading, setLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(navAuthError);
  const [notice, setNotice] = useState<string | null>(null);

  // Sign-in fields (kept in React state only during entry; never persisted)
  const [loginId, setLoginId] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Registration fields
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [regPassword, setRegPassword] = useState('');

  const bridgeAvailable = Boolean(window.novaDesktop?.login && window.novaDesktop?.getAuthStatus);

  useEffect(() => {
    const getStatus = window.novaDesktop?.getAuthStatus;
    if (!getStatus) return;
    void getStatus()
      .then((res) => {
        if (res && typeof res.authenticated === 'boolean') {
          setStatus(res);
        }
      })
      .catch(() => {});
  }, []);

  const formatError = (code?: string) =>
    (code && ERROR_MESSAGES[code]) || 'Authentication request failed. Please try again.';

  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!loginId.trim() || !loginPassword) {
      setError(ERROR_MESSAGES.INVALID_CREDENTIALS_INPUT);
      return;
    }
    if (!window.novaDesktop?.login) {
      setError('Desktop authentication bridge is unavailable in browser-only mode.');
      return;
    }
    setLoading(true);
    try {
      const res = await window.novaDesktop.login(loginId.trim(), loginPassword);
      setLoginPassword('');
      if (res.ok) {
        setStatus(res.status);
        setNotice('Signed in securely. Tokens are held in Electron main-process memory only.');
        window.dispatchEvent(new CustomEvent('nova:auth-changed'));
        navigate('/', { replace: true });
      } else {
        setError(formatError(res.error));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!email.trim().includes('@') || !username.trim() || regPassword.length < 8) {
      setError(ERROR_MESSAGES.INVALID_REGISTRATION_INPUT);
      return;
    }
    if (!window.novaDesktop?.register) {
      setError('Desktop registration bridge is unavailable in browser-only mode.');
      return;
    }
    setLoading(true);
    try {
      const res = await window.novaDesktop.register({
        email: email.trim(),
        username: username.trim(),
        displayName: displayName.trim() || username.trim(),
        password: regPassword,
      });
      setRegPassword('');
      if (res.ok) {
        setNotice('Account created. You can now sign in.');
        setLoginId(username.trim());
        setTab('signin');
      } else {
        setError(formatError(res.error));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = async () => {
    if (!window.novaDesktop?.logout) return;
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const res = await window.novaDesktop.logout();
      setStatus(res.status);
      setNotice('Signed out. In-memory session credentials cleared.');
      window.dispatchEvent(new CustomEvent('nova:auth-changed'));
      navigate('/auth', { replace: true });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center p-6 bg-[#07090f] bg-[radial-gradient(ellipse_at_top,_rgba(59,130,246,0.16),_rgba(7,9,15,0.98)_60%)]">
      <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-2 rounded-3xl border border-white/[0.08] bg-[#0b0e17]/80 backdrop-blur-xl shadow-2xl overflow-hidden">
        {/* Left: Nova AI Identity & Red Panda Mascot */}
        <div className="relative flex flex-col items-center justify-center p-10 bg-gradient-to-br from-[#0f172a]/90 via-[#0b0e17] to-[#1e1b4b]/60 border-b lg:border-b-0 lg:border-r border-white/[0.06]">
          <div className="relative mb-6">
            <div className="absolute -inset-4 rounded-full bg-gradient-to-tr from-blue-500/20 via-indigo-500/20 to-purple-500/20 blur-2xl" />
            <img
              src={redPandaImg}
              alt="Nova AI Red Panda Companion"
              className="relative w-44 h-44 md:w-52 md:h-52 rounded-full object-cover border border-white/15 shadow-2xl"
            />
          </div>
          <h1 className="text-3xl font-semibold tracking-tight bg-gradient-to-r from-blue-300 via-indigo-200 to-purple-300 bg-clip-text text-transparent">
            Nova AI
          </h1>
          <p className="mt-2 text-sm text-slate-400 text-center max-w-xs leading-relaxed">
            Your local-first Windows desktop partner. Sign in or create an account to unlock your workspace.
          </p>
          <div className="mt-6 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/[0.04] border border-white/[0.08] text-[11px] text-slate-300">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
            <span>Tokens stay in Electron main memory only</span>
          </div>
        </div>

        {/* Right: Minimal Authentication Panel */}
        <div className="p-8 md:p-10 flex flex-col justify-center">
          {status.authenticated ? (
            <div className="space-y-6">
              <div className="flex items-center gap-3 text-emerald-300">
                <CheckCircle2 className="w-6 h-6" />
                <div>
                  <h2 className="text-lg font-medium text-slate-100">Authenticated</h2>
                  <p className="text-xs text-slate-400">
                    Signed in as <span className="text-slate-200">{status.usernameOrEmail || 'user'}</span>
                  </p>
                </div>
              </div>
              {notice && (
                <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-400/30 text-xs text-emerald-200">
                  {notice}
                </div>
              )}
              <button
                type="button"
                disabled={loading}
                onClick={() => navigate('/', { replace: true })}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-sm font-medium text-white transition cursor-pointer disabled:opacity-50"
              >
                <span>Open Dashboard</span>
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void handleLogout()}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] border border-white/[0.12] text-sm font-medium text-slate-100 transition cursor-pointer disabled:opacity-50"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <LogOut className="w-4 h-4" />}
                <span>Sign Out</span>
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Tabs */}
              <div className="grid grid-cols-2 p-1 rounded-xl bg-white/[0.04] border border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => {
                    setTab('signin');
                    setError(null);
                    setNotice(null);
                  }}
                  className={`py-2 text-xs font-medium rounded-lg transition cursor-pointer ${
                    tab === 'signin'
                      ? 'bg-gradient-to-r from-blue-600/80 to-indigo-600/80 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab('register');
                    setError(null);
                    setNotice(null);
                  }}
                  className={`py-2 text-xs font-medium rounded-lg transition cursor-pointer ${
                    tab === 'register'
                      ? 'bg-gradient-to-r from-blue-600/80 to-indigo-600/80 text-white shadow'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Create Account
                </button>
              </div>

              {!bridgeAvailable && (
                <div className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-400/30 text-xs text-amber-200">
                  Desktop authentication requires the Nova Electron app to securely connect to the local backend.
                </div>
              )}

              {error && (
                <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-400/30 text-xs text-rose-200">
                  {error}
                </div>
              )}
              {notice && (
                <div className="px-3.5 py-2.5 rounded-xl bg-emerald-500/10 border border-emerald-400/30 text-xs text-emerald-200">
                  {notice}
                </div>
              )}

              {tab === 'signin' ? (
                <form onSubmit={(e) => void handleSignIn(e)} className="space-y-4">
                  <div className="space-y-1.5">
                    <label htmlFor="auth-login-id" className="text-xs text-slate-300">
                      Username or Email
                    </label>
                    <input
                      id="auth-login-id"
                      type="text"
                      autoComplete="username"
                      value={loginId}
                      onChange={(e) => setLoginId(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full px-3.5 py-2.5 rounded-xl bg-[#07090f] border border-white/[0.1] text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-400/60"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="auth-login-pw" className="text-xs text-slate-300">
                      Password
                    </label>
                    <div className="relative">
                      <input
                        id="auth-login-pw"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-[#07090f] border border-white/[0.1] text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-400/60"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-sm font-medium text-white transition cursor-pointer disabled:opacity-50"
                  >
                    {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Sign In</span>
                  </button>
                </form>
              ) : (
                <form onSubmit={(e) => void handleRegister(e)} className="space-y-3.5">
                  <div className="space-y-1">
                    <label htmlFor="auth-reg-email" className="text-xs text-slate-300">
                      Email
                    </label>
                    <input
                      id="auth-reg-email"
                      type="email"
                      autoComplete="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full px-3.5 py-2 rounded-xl bg-[#07090f] border border-white/[0.1] text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-400/60"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label htmlFor="auth-reg-user" className="text-xs text-slate-300">
                        Username
                      </label>
                      <input
                        id="auth-reg-user"
                        type="text"
                        autoComplete="username"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="nova_user"
                        className="w-full px-3.5 py-2 rounded-xl bg-[#07090f] border border-white/[0.1] text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-400/60"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="auth-reg-display" className="text-xs text-slate-300">
                        Display Name
                      </label>
                      <input
                        id="auth-reg-display"
                        type="text"
                        value={displayName}
                        onChange={(e) => setDisplayName(e.target.value)}
                        placeholder="Optional"
                        className="w-full px-3.5 py-2 rounded-xl bg-[#07090f] border border-white/[0.1] text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-400/60"
                      />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="auth-reg-pw" className="text-xs text-slate-300">
                      Password (min 8 chars)
                    </label>
                    <div className="relative">
                      <input
                        id="auth-reg-pw"
                        type={showPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={regPassword}
                        onChange={(e) => setRegPassword(e.target.value)}
                        placeholder="••••••••"
                        className="w-full pl-3.5 pr-10 py-2 rounded-xl bg-[#07090f] border border-white/[0.1] text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-indigo-400/60"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 cursor-pointer"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-full inline-flex items-center justify-center gap-2 py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-purple-600 hover:from-blue-500 hover:to-purple-500 text-sm font-medium text-white transition cursor-pointer disabled:opacity-50"
                  >
                    {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Create Account</span>
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default AuthPage;
