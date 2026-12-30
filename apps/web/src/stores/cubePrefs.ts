'use client';

import { create } from 'zustand';
import { useEffect } from 'react';
import { ApiError, usersApi, type UserPreferences } from '@/lib/api';
import { useAuthStore } from './auth';

export const DEFAULT_CUBE_COLORS: Record<string, string> = {
  U: '#FFFFFF', D: '#FFFF00', F: '#00FF00', B: '#0000FF', R: '#FF0000', L: '#FFA500',
};

type LoadState = 'loading' | 'ready' | 'error';
type SaveState = 'idle' | 'pending' | 'saving' | 'error';
interface CubePrefsState {
  owner: string | null;
  colors: Record<string, string>;
  logo: string | null;
  speed: number;
  load: LoadState;
  save: SaveState;
  edit: (patch: UserPreferences) => void;
  retry: () => void;
  uploaded: (url: string) => void;
}

function read(prefs: UserPreferences) {
  return {
    colors: { ...DEFAULT_CUBE_COLORS, ...prefs.cubeColors },
    speed: prefs.animationSpeed ?? 3,
    logo: prefs.cubeLogo ?? null,
  };
}
const key = (owner: string) => 'plus2-cube-prefs:' + owner;

// Only cache confirmed values. The old shared key has no trustworthy owner.
function cached(owner: string | null) {
  if (owner) {
    try { return JSON.parse(localStorage.getItem(key(owner)) || '{}') || {}; } catch {}
  }
  return {};
}

export const useCubePrefs = create<CubePrefsState>(() => ({
  ...read({}), owner: null, load: 'loading', save: 'idle',
  edit: patch => current?.edit(patch),
  retry: () => current?.retry(),
  uploaded: url => current?.uploaded(url),
}));

// All pending work belongs to one sign-in. Changing accounts invalidates
// in-flight responses even when the player signs back into the same account.
function session(owner: string, generation: number) {
  const { getState, setState } = useCubePrefs;
  let active = true;
  let confirmed: UserPreferences = cached(owner);
  let queued: UserPreferences | null = null;
  let inFlight = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let attempts = 0;
  let editing = false;
  const token = () => {
    const auth = useAuthStore.getState();
    return active && auth.user?.id === owner && auth.sessionId === generation ? auth.accessToken : null;
  };
  const apply = (prefs: UserPreferences) => {
    confirmed = prefs;
    try { localStorage.setItem(key(owner), JSON.stringify(confirmed)); } catch {}
    setState(read({ ...confirmed, ...queued }));
  };
  const load = async () => {
    const access = token();
    if (!access) return;
    setState({ load: 'loading' });
    try {
      const prefs = await usersApi.getPreferences(access);
      if (!token()) return;
      apply(prefs);
      setState({ load: 'ready' });
    } catch {
      if (token()) setState({ load: 'error' });
    }
  };
  const schedule = (delay: number) => {
    clearTimeout(timer);
    setState({ save: 'pending' });
    timer = setTimeout(flush, delay);
  };
  const flush = async () => {
    clearTimeout(timer);
    const access = token();
    if (!access || inFlight || !queued) return;
    const body = queued;
    queued = null;
    inFlight = true;
    setState({ save: 'saving' });
    try {
      const value = await usersApi.updatePreferences(access, body);
      if (!token()) return;
      attempts = 0;
      apply(value);
      if (queued) schedule(editing ? 400 : 0);
      else setState({ save: 'idle' });
    } catch (error) {
      if (!token()) return;
      const newer = queued !== null;
      queued = { ...body, ...((queued ?? {}) as UserPreferences) };
      const temporary = !(error instanceof ApiError) || error.status >= 500 || [408, 429].includes(error.status);
      if (newer && editing) schedule(400);
      else if (temporary && editing && attempts < 2) schedule(800 * 2 ** attempts++);
      else setState({ save: 'error' });
    } finally {
      inFlight = false;
    }
  };
  setState({ ...read(confirmed), owner, load: 'loading', save: 'idle' });
  void load();
  return {
    edit(patch: UserPreferences) {
      if (!token() || getState().load !== 'ready') return;
      attempts = 0;
      queued = { ...queued, ...patch };
      const { colors, speed, logo } = getState();
      setState(read({ cubeColors: colors, animationSpeed: speed, cubeLogo: logo, ...patch }));
      schedule(400);
    },
    uploaded(url: string) {
      if (token()) apply({ ...confirmed, cubeLogo: url });
    },
    retry() {
      if (getState().load === 'error') return void load();
      attempts = 0;
      void flush();
    },
    enter() { editing = true; },
    leave() {
      editing = false;
      clearTimeout(timer);
      if (!queued || !token()) return;
      if (attempts === 0 && getState().save !== 'error') void flush();
      else setState({ save: 'error' });
    },
    stop() {
      active = false;
      clearTimeout(timer);
    },
  };
}

let current: ReturnType<typeof session> | undefined;

export function CubePreferenceSync() {
  useEffect(watchCubePreferences, []);
  return null;
}

function watchCubePreferences() {
  let previous = '';
  const select = () => {
    const { user, sessionId, _hasHydrated, accessToken } = useAuthStore.getState();
    if (!_hasHydrated) return;
    const owner = accessToken && user ? user.id : null;
    const id = sessionId + '/' + owner;
    if (id === previous) return;
    previous = id;
    current?.stop();
    current = owner ? session(owner, sessionId) : undefined;
    if (!current) useCubePrefs.setState({ ...read({}), owner, load: 'ready', save: 'idle' });
  };
  select();
  const unsubscribe = useAuthStore.subscribe(select);
  return () => {
    unsubscribe();
    current?.stop();
    current = undefined;
  };
}

export function editCubePreferences() {
  const context = current;
  context?.enter();
  const flush = () => context?.leave();
  const resume = () => context?.enter();
  window.addEventListener('pagehide', flush);
  window.addEventListener('pageshow', resume);
  return () => {
    window.removeEventListener('pagehide', flush);
    window.removeEventListener('pageshow', resume);
    flush();
  };
}

