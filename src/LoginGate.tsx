import React, {
  FormEvent,
  ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import { LockKeyhole, ShieldCheck } from 'lucide-react';
import {
  apiFetch,
  apiUrl,
  clearAuthSession,
  formatNetworkErrorMessage,
  setAuthSession,
} from './engine/api';
import { PWAInstallButton } from './components/PWAInstallButton';

export type AuthUser = { id: string; role: 'user' | 'admin' };

interface AuthContextValue {
  user: AuthUser | null;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue>({
  user: null,
  logout: () => {},
});

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}

const LOGO_URL = `${import.meta.env.BASE_URL}market-ai-logo.svg`;

export default function LoginGate({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);

  // Login form state
  const [id, setId] = useState('');
  const [password, setPassword] = useState('');

  // First-run setup state (only shown when server env passwords are not yet configured)
  const [adminPassword, setAdminPassword] = useState('');
  const [user1Password, setUser1Password] = useState('');
  const [user2Password, setUser2Password] = useState('');

  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const checkStatus = useCallback(async () => {
    setCheckingStatus(true);
    try {
      const res = await apiFetch(apiUrl('/api/auth/status'));
      if (res.ok) {
        const data = (await res.json()) as { needsSetup?: boolean };
        setNeedsSetup(Boolean(data.needsSetup));
      }
    } catch {
      setNeedsSetup(false);
    } finally {
      setCheckingStatus(false);
    }
  }, []);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  async function handleLogin(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const response = await apiFetch(apiUrl('/api/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, password }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Unable to sign in.');
      const nextUser = data.user as AuthUser;
      setAuthSession(data.token as string, nextUser.id);
      setUser(nextUser);
      setPassword('');
    } catch (err) {
      setError(formatNetworkErrorMessage(err, 'Unable to sign in.'));
    } finally {
      setBusy(false);
    }
  }

  async function handleFirstRunSetup(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const response = await apiFetch(apiUrl('/api/auth/setup'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          adminPassword,
          user1Password: user1Password.trim() || undefined,
          user2Password: user2Password.trim() || undefined,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Unable to complete workspace setup.');
      const nextUser = data.user as AuthUser;
      setAuthSession(data.token as string, nextUser.id);
      setNeedsSetup(false);
      setUser(nextUser);
      setAdminPassword('');
      setUser1Password('');
      setUser2Password('');
    } catch (err) {
      setError(formatNetworkErrorMessage(err, 'Unable to complete workspace setup.'));
    } finally {
      setBusy(false);
    }
  }

  const logout = useCallback(() => {
    clearAuthSession();
    setUser(null);
    setPassword('');
    setId('');
    setError('');
  }, []);

  if (user) {
    return (
      <AuthContext.Provider value={{ user, logout }}>
        {React.isValidElement(children)
          ? React.cloneElement(children, { key: user.id })
          : children}
      </AuthContext.Provider>
    );
  }

  return (
    <main className="relative min-h-screen bg-[#070B12] text-white flex items-center justify-center px-4 py-10">
      <div className="fixed top-4 right-4 z-30">
        <PWAInstallButton />
      </div>
      <div className="w-full max-w-md">
        <div className="mb-7 text-center">
          <div className="mx-auto mb-5 w-full max-w-[340px]">
            <img
              src={LOGO_URL}
              alt="Market AI Trading Intelligence"
              referrerPolicy="no-referrer"
              className="w-full h-auto object-contain"
            />
          </div>
          <h1 className="text-2xl font-bold tracking-tight">
            {needsSetup ? 'Initialize Workspace Access' : 'Welcome back'}
          </h1>
          <p className="mt-1.5 text-sm text-[#94A3B8]">
            {needsSetup
              ? 'Set initial passwords for this session. Each account keeps its own isolated saved data.'
              : 'Sign in to open your private NSE F&O trading workspace.'}
          </p>
        </div>

        {checkingStatus ? (
          <div className="rounded-xl border border-[#1E293B] bg-[#0F172A] p-6 text-center text-xs text-[#94A3B8]">
            Checking workspace authentication status...
          </div>
        ) : needsSetup ? (
          <form
            onSubmit={handleFirstRunSetup}
            className="rounded-xl border border-[#1E293B] bg-[#0F172A] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center gap-2 text-sm font-semibold text-white">
              <LockKeyhole className="w-4 h-4 text-[#38BDF8]" />
              <span>First-Run Account Credentials</span>
            </div>

            <div>
              <label htmlFor="setup-admin-pw" className="mb-1.5 block text-xs font-medium text-[#CBD5E1]">
                Admin Password <span className="text-[#38BDF8]">(ID: Admin · required)</span>
              </label>
              <input
                id="setup-admin-pw"
                type="password"
                minLength={6}
                required
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
                placeholder="At least 6 characters"
                className="w-full rounded-md border border-[#334155] bg-[#080E17] px-3 py-2.5 text-sm text-white outline-none focus:border-[#38BDF8]"
              />
            </div>

            <div>
              <label htmlFor="setup-u1-pw" className="mb-1.5 block text-xs font-medium text-[#94A3B8]">
                Lenofs56@gmail.com Password <span className="text-[#64748B]">(optional)</span>
              </label>
              <input
                id="setup-u1-pw"
                type="password"
                minLength={6}
                value={user1Password}
                onChange={(e) => setUser1Password(e.target.value)}
                placeholder="Optional initial password"
                className="w-full rounded-md border border-[#1E293B] bg-[#080E17] px-3 py-2.5 text-sm text-white outline-none focus:border-[#38BDF8]"
              />
            </div>

            <div>
              <label htmlFor="setup-u2-pw" className="mb-1.5 block text-xs font-medium text-[#94A3B8]">
                Roystonfernandes21@gmail.com Password <span className="text-[#64748B]">(optional)</span>
              </label>
              <input
                id="setup-u2-pw"
                type="password"
                minLength={6}
                value={user2Password}
                onChange={(e) => setUser2Password(e.target.value)}
                placeholder="Optional initial password"
                className="w-full rounded-md border border-[#1E293B] bg-[#080E17] px-3 py-2.5 text-sm text-white outline-none focus:border-[#38BDF8]"
              />
            </div>

            {error && (
              <p
                role="alert"
                className="rounded-md border border-[#7F1D1D] bg-[#7F1D1D]/30 px-3 py-2 text-xs text-[#FCA5A5]"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] px-4 py-2.5 text-sm font-semibold text-white transition-colors disabled:opacity-60"
            >
              {busy ? 'Initializing…' : 'Set Passwords & Enter as Admin'}
            </button>

            <p className="text-[11px] leading-relaxed text-[#64748B] text-center">
              For persistent deployments, configure MARKETLAB_ADMIN_PASSWORD, MARKETLAB_USER1_PASSWORD,
              and MARKETLAB_USER2_PASSWORD in Settings &rarr; Secrets.
            </p>
          </form>
        ) : (
          <form
            onSubmit={handleLogin}
            className="rounded-xl border border-[#1E293B] bg-[#0F172A] p-6 shadow-2xl"
          >
            <div className="mb-5 flex items-center gap-2 text-sm font-semibold text-white">
              <ShieldCheck className="w-4 h-4 text-[#38BDF8]" />
              <span>Secure Account Login</span>
            </div>

            <label htmlFor="login-user-id" className="mb-1.5 block text-xs font-medium text-[#94A3B8]">
              User ID
            </label>
            <input
              id="login-user-id"
              autoComplete="username"
              value={id}
              onChange={(e) => setId(e.target.value)}
              placeholder="Email or Admin"
              required
              className="mb-4 w-full rounded-md border border-[#334155] bg-[#080E17] px-3 py-2.5 text-sm text-white outline-none focus:border-[#38BDF8]"
            />

            <label htmlFor="login-password" className="mb-1.5 block text-xs font-medium text-[#94A3B8]">
              Password
            </label>
            <input
              id="login-password"
              autoComplete="current-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              required
              className="w-full rounded-md border border-[#334155] bg-[#080E17] px-3 py-2.5 text-sm text-white outline-none focus:border-[#38BDF8]"
            />

            {error && (
              <p
                role="alert"
                className="mt-3 rounded-md border border-[#7F1D1D] bg-[#7F1D1D]/30 px-3 py-2 text-xs text-[#FCA5A5]"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="mt-5 w-full rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] px-4 py-2.5 text-sm font-semibold text-white transition-colors disabled:opacity-60"
            >
              {busy ? 'Signing in…' : 'Sign in to Market AI'}
            </button>

            <p className="mt-4 text-center text-[11px] leading-relaxed text-[#64748B]">
              Authorized accounts only (Admin, Lenofs56@gmail.com, Roystonfernandes21@gmail.com).
              Each account stores separate saved strategies and trade logs.
            </p>
          </form>
        )}
      </div>
    </main>
  );
}
