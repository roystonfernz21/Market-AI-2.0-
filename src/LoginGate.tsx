import React, { FormEvent, ReactNode, useEffect, useState } from 'react';
import { apiFetch, apiUrl } from './engine/api';
import { LogOut, ShieldCheck } from 'lucide-react';

type User = { id: string; role: 'user' | 'admin' };

export default function LoginGate({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => {
    try {
      const raw = sessionStorage.getItem('marketlab_auth_user');
      return raw ? JSON.parse(raw) as User : null;
    } catch { return null; }
  });
  const [id, setId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user || !sessionStorage.getItem('marketlab_auth_token')) return;
    let cancelled = false;
    apiFetch(apiUrl('/api/auth/me')).then(async (r) => {
      if (!r.ok) throw new Error('Session expired');
      const data = await r.json();
      if (!cancelled) setUser(data.user as User);
    }).catch(() => {
      if (!cancelled) {
        sessionStorage.removeItem('marketlab_auth_token');
        sessionStorage.removeItem('marketlab_auth_user');
        sessionStorage.removeItem('marketlab_active_user');
        setUser(null);
      }
    });
    return () => { cancelled = true; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      const response = await fetch(apiUrl('/api/auth/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, password }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Unable to sign in.');
      sessionStorage.setItem('marketlab_auth_token', data.token);
      sessionStorage.setItem('marketlab_auth_user', JSON.stringify(data.user));
      sessionStorage.setItem('marketlab_active_user', data.user.id);
      setUser(data.user as User);
      setPassword('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setBusy(false);
    }
  }

  function logout() {
    sessionStorage.removeItem('marketlab_auth_token');
    sessionStorage.removeItem('marketlab_auth_user');
    sessionStorage.removeItem('marketlab_active_user');
    setUser(null);
    setPassword('');
    setId('');
  }

  if (user) {
    return <>
      {children}
      <button onClick={logout} title="Sign out" className="fixed right-4 top-3 z-[1000] inline-flex items-center gap-2 rounded-md border border-slate-700 bg-slate-950/95 px-3 py-2 text-xs font-semibold text-slate-200 shadow-lg hover:border-cyan-500 hover:text-white">
        <LogOut size={14} /> Sign out · {user.role === 'admin' ? 'Admin' : user.id.split('@')[0]}
      </button>
    </>;
  }

  return <main className="min-h-screen bg-[#070B12] text-white flex items-center justify-center px-4 py-10">
    <div className="w-full max-w-md">
      <div className="mb-8 text-center">
        <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl border border-slate-700 bg-slate-900/80 p-2">
          <img src="/Market-AI-2.0-/market-ai-bull-bear.svg" alt="Bull versus bear trading logo" className="h-full w-full object-contain" />
        </div>
        <p className="text-xs font-bold uppercase tracking-[0.28em] text-cyan-400">MarketLab NSE</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight">Welcome back</h1>
        <p className="mt-2 text-sm text-slate-400">Sign in to open your private trading workspace.</p>
      </div>
      <form onSubmit={submit} className="rounded-2xl border border-slate-800 bg-[#0D1420] p-6 shadow-2xl">
        <div className="mb-5 flex items-center gap-2 text-sm font-semibold text-slate-200">
          <ShieldCheck size={17} className="text-cyan-400" /> Secure account login
        </div>
        <label className="mb-2 block text-xs font-medium text-slate-400">User ID</label>
        <input autoComplete="username" value={id} onChange={e => setId(e.target.value)} placeholder="Email or Admin" required className="mb-4 w-full rounded-lg border border-slate-700 bg-[#080E17] px-3 py-3 text-sm text-white outline-none focus:border-cyan-500" />
        <label className="mb-2 block text-xs font-medium text-slate-400">Password</label>
        <input autoComplete="current-password" type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Enter your password" required className="w-full rounded-lg border border-slate-700 bg-[#080E17] px-3 py-3 text-sm text-white outline-none focus:border-cyan-500" />
        {error && <p role="alert" className="mt-3 rounded-lg border border-red-900 bg-red-950/40 px-3 py-2 text-xs text-red-300">{error}</p>}
        <button disabled={busy} className="mt-6 w-full rounded-lg bg-cyan-600 px-4 py-3 text-sm font-bold text-white transition hover:bg-cyan-500 disabled:cursor-wait disabled:opacity-60">
          {busy ? 'Signing in…' : 'Sign in to MarketLab'}
        </button>
        <p className="mt-4 text-center text-[11px] leading-relaxed text-slate-500">Authorized users only. Each account has a separate saved workspace on this browser.</p>
      </form>
    </div>
  </main>;
}
