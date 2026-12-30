'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight, Box, Globe2, Timer } from 'lucide-react';
import { ApiError, authApi, usersApi } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { Brand } from './SiteNav';
import type { LeagueTier } from '@plus2/shared';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';
const loopback = ['127.0.0.1', 'localhost', '[::1]'];
const inviteKey = 'plus2-return-invite';

function destination() {
  try {
    const stored = sessionStorage.getItem(inviteKey);
    sessionStorage.removeItem(inviteKey);
    if (stored) {
      const { code, expires } = JSON.parse(stored);
      if (/^[0-9A-Z]{6}$/.test(code) && expires > Date.now()) return '/challenge?code=' + code;
    }
  } catch { /* Sign-in works even if storage is disabled. */ }
  return '/dashboard';
}

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const router = useRouter();
  const { setAuth } = useAuthStore();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [local, setLocal] = useState(false);
  const [invite, setInvite] = useState('');
  const [providers, setProviders] = useState<{google: boolean; wca: boolean} | null>();
  const [reload, setReload] = useState(0);
  const started = useRef(false);
  const active = useRef(false);
  const register = mode === 'register';

  useEffect(() => {
    let valid = true;
    authApi.providers().then(result => { if (valid) setProviders(result); }).catch(e => {
      if (!valid) return;
      // Existing deployments predate the availability endpoint.
      setProviders(e instanceof ApiError && e.status === 404 ? {google: true, wca: true} : null);
    });
    return () => { valid = false; };
  }, [reload]);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (process.env.NODE_ENV === 'development' && loopback.includes(location.hostname) &&
        loopback.includes(new URL(API_BASE, location.href).hostname)) setLocal(true);
    const params = new URLSearchParams(location.search);
    const code = params.get('challenge')?.toUpperCase();
    if (code && /^[0-9A-Z]{6}$/.test(code)) {
      setInvite(code);
      try { sessionStorage.setItem(inviteKey, JSON.stringify({ code, expires: Date.now() + 600000 })); } catch {}
    }
    const access = params.get('accessToken');
    const refresh = params.get('refreshToken');
    if (access || refresh) {
      params.delete('accessToken');
      params.delete('refreshToken');
      const qs = params.toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
    }
    if (access && refresh) {
      setPending(true);
      const session = useAuthStore.getState().sessionId;
      usersApi.getMe(access).then(p => {
        if (!active.current || session !== useAuthStore.getState().sessionId) return;
        setAuth({ id: p.id, email: p.email || '', username: p.username, mmr: p.mmr,
          isAdmin: p.isAdmin, league: p.league as LeagueTier, createdAt: p.createdAt }, access, refresh);
        router.replace(destination());
      }).catch(() => { setPending(false); setError('Sign-in failed. Please try again.'); });
    } else if (params.has('error') || access || refresh) {
      setError('Sign-in failed. Please try again.');
    }
  }, [router, setAuth]);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!local || pending) return;
    const data = new FormData(event.currentTarget);
    const email = String(data.get('email')).trim();
    const password = String(data.get('password'));
    const session = useAuthStore.getState().sessionId;
    setPending(true);
    setError('');
    try {
      const result = register ? await authApi.register(email, String(data.get('username')).trim(), password)
        : await authApi.login(email, password);
      if (!active.current || session !== useAuthStore.getState().sessionId) return;
      setAuth({ ...result.user, league: result.user.league as LeagueTier }, result.accessToken, result.refreshToken);
      router.replace(destination());
    } catch (err) {
      setPending(false);
      setError(err instanceof ApiError ? err.message : 'Couldn’t connect to the local API.');
    }
  };

  return <main className="wrap center-screen">
    <section className="card focus-card auth-card">
      <Brand />
      <h1>{invite ? 'Join your friend' : register ? 'Create an account' : 'Sign in to race'}</h1>
      <p className="status-note">{invite ? 'Your invitation will be waiting after sign-in.' :
        'Save your results, play friends and climb the leaderboard.'}</p>
      {error && <p className="alert-line mt-4" role="alert">{error}</p>}
      {pending ? <p role="status" className="muted mt-4">Signing in…</p> : <div className="stack mt-6">
        {providers === undefined ? <p role="status" className="muted">Checking sign-in options…</p> :
          providers === null ? <div className="status-note" role="alert">
            <p>Couldn’t load sign-in options.</p>
            <button className="text-link" onClick={() => { setProviders(undefined); setReload(r => r + 1); }}>Try again</button>
          </div> : <>
            {providers.google && <a href={API_BASE + '/auth/google'} className="btn btn-primary btn-lg">
              <Globe2 size={18} /> Continue with Google</a>}
            {providers.wca && <a href={API_BASE + '/auth/wca'} className="btn btn-secondary btn-lg">
              <Box size={18} /> Continue with WCA</a>}
            {!providers.google && !providers.wca && !local && <p className="status-note" role="alert">
              Sign-in is unavailable right now. You can still practice without an account.
            </p>}
          </>}
        {local && <form onSubmit={submit} className="local-auth stack">
          <span className="overline muted">Local development</span>
          {register && <label>Username<input name="username" className="input" required autoComplete="username"
            minLength={3} maxLength={32} pattern="[A-Za-z0-9_]{3,32}" title="Use 3 to 32 letters, numbers or underscores." /></label>}
          <label>Email<input name="email" type="email" className="input" required autoComplete="email" /></label>
          <label>Password<input name="password" type="password" className="input" required minLength={register ? 8 : 1}
            maxLength={128} autoComplete={register ? 'new-password' : 'current-password'} /></label>
          <button className="btn btn-primary">{register ? 'Create local account' : 'Sign in locally'} <ArrowRight size={16} /></button>
          <Link className="text-link" href={(register ? '/login' : '/register') + (invite ? '?challenge=' + invite : '')}>
            {register ? 'Sign in locally' : 'Create a local account'}</Link>
        </form>}
      </div>}
      <Link href="/zen?lesson=1" className="text-link mt-5"><Timer size={17} /> Try the controls as a guest</Link>
    </section>
  </main>;
}

