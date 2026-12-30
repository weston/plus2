'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SiteNav } from '@/components/SiteNav';
import { useAuthStore } from '@/stores/auth';
import { DEFAULT_CUBE_COLORS, editCubePreferences, useCubePrefs } from '@/stores/cubePrefs';
import { TwistyCube } from '@/components/TwistyCube';
import { authApi, keybindingsApi, usersApi } from '@/lib/api';
import { ALL_MOVES } from '@plus2/shared';
import { CountryFlag, COUNTRIES } from '@/components/CountryFlag';

type SettingsTab = 'controls' | 'appearance' | 'account';

interface KeybindingProfile {
  id: string;
  name: string;
  isActive: boolean;
  bindings: Record<string, string>;
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api';

export default function SettingsPage() {
  const session = useAuthStore(s => s.sessionId);
  return <Settings key={session} />;
}

function Settings() {
  const router = useRouter();
  const { user, accessToken, logout, _hasHydrated } = useAuthStore();
  const [activeTab, setActiveTab] = useState<SettingsTab>('controls');

  // Keybindings state
  const [profileError, setProfileError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [activeProfile, setActiveProfile] = useState<KeybindingProfile | null>(null);
  const [editingMove, setEditingMove] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [message, setMessage] = useState('');

  const { owner, load, save, retry, edit, colors: cubeColors, logo: cubeLogo, speed: animationSpeed } = useCubePrefs();
  const prefsLoaded = owner === user?.id && load === 'ready';
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoError, setLogoError] = useState('');
  const [countrySaving, setCountrySaving] = useState(false);
  const [providers, setProviders] = useState<{google: boolean; wca: boolean}>();
  useEffect(editCubePreferences, [owner]);

  // Account state
  const [country, setCountry] = useState<string>('');
  const [connections, setConnections] = useState<{ google: boolean; wca: boolean; wcaId: string | null } | null>(null);
  const [linkMessage, setLinkMessage] = useState('');

  // Load linked providers + handle the link-callback query (?linked / ?error).
  useEffect(() => {
    if (!accessToken) return;
    usersApi.getConnections(accessToken).then(setConnections).catch(() => {});
    authApi.providers().then(setProviders).catch(() => {});
    const params = new URLSearchParams(window.location.search);
    if (params.get('linked')) {
      setLinkMessage(`${params.get('linked') === 'wca' ? 'WCA' : 'Google'} account linked!`);
      setActiveTab('account');
      window.history.replaceState({}, '', '/settings');
    } else if (params.get('error') === 'link_conflict') {
      setLinkMessage('That account is already linked to a different user.');
      setActiveTab('account');
      window.history.replaceState({}, '', '/settings');
    }
  }, [accessToken]);

  const handleLink = async (provider: 'google' | 'wca') => {
    if (!accessToken) return;
    try {
      const { token } = await authApi.getLinkToken(accessToken);
      window.location.href = `${API_BASE}/auth/${provider}?state=${encodeURIComponent(token)}`;
    } catch {
      setLinkMessage('Could not start linking. Please try again.');
    }
  };

  // Redirect if not logged in (wait for hydration first)
  useEffect(() => {
    if (_hasHydrated && (!user || !accessToken)) {
      router.push('/login');
    }
  }, [user, accessToken, router, _hasHydrated]);

  useEffect(() => {
    if (!accessToken) return;
    let active = true;
    setProfileError(false);
    keybindingsApi.getProfiles(accessToken).then(data => {
      if (!active) return;
      const selected = data.find(p => p.isActive);
      if (selected) setActiveProfile(previous => previous || selected);
      else setProfileError(true);
    }).catch(() => { if (active) setProfileError(true); });
    usersApi.getMe(accessToken).then(profile => {
      if (!active) return;
      setCountry(profile.country || '');
      if (profile.email) useAuthStore.getState().updateUser({ email: profile.email });
    }).catch(() => {});
    return () => { active = false; };
  }, [accessToken, refresh]);

  const handleKeyCapture = useCallback((e: KeyboardEvent) => {
    if (!editingMove || !activeProfile) return;

    e.preventDefault();
    // Ignore bare modifier presses; capture the key case-sensitively (an
    // uppercase key binds the wide-move variant, matching DEFAULT_KEYBINDINGS).
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) return;
    if (e.key === 'Escape') { setEditingMove(null); setMessage(''); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || e.key === ' ' || e.key === 'Tab') return;
    const key = e.key;

    // bindings is key -> move. If this key already maps to a DIFFERENT move,
    // it's a conflict — reassigning would steal it.
    const existingMove = activeProfile.bindings[key];
    if (existingMove && existingMove !== editingMove) {
      setMessage(`Key "${key}" is already bound to ${existingMove}`);
      return;
    }

    // Reassign: drop the edited move's previous key(s), then bind the new key.
    const newBindings: Record<string, string> = {};
    for (const [k, m] of Object.entries(activeProfile.bindings)) {
      if (m === editingMove) continue;
      newBindings[k] = m;
    }
    newBindings[key] = editingMove;

    setActiveProfile({ ...activeProfile, bindings: newBindings });
    setEditingMove(null);
    setMessage('');
  }, [editingMove, activeProfile]);

  // Reverse lookup: which key currently maps to this move (bindings is key->move).
  const keyForMove = (move: string): string | null => {
    if (!activeProfile) return null;
    return Object.entries(activeProfile.bindings).filter(([, m]) => m === move)
      .map(([key]) => key).join(' · ') || null;
  };

  useEffect(() => {
    if (editingMove) {
      window.addEventListener('keydown', handleKeyCapture);
      return () => window.removeEventListener('keydown', handleKeyCapture);
    }
  }, [editingMove, handleKeyCapture]);

  const saveBindings = async () => {
    if (!activeProfile || !accessToken) return;

    setIsSaving(true);
    try {
      await keybindingsApi.updateProfile(accessToken, activeProfile.id, {
        bindings: activeProfile.bindings,
      });
      setMessage('Keybindings saved!');
      setTimeout(() => setMessage(''), 3000);
    } catch (err) {
      setMessage('Failed to save keybindings');
    } finally {
      setIsSaving(false);
    }
  };

  const resetBindingsToDefaults = async () => {
    if (!activeProfile || !accessToken) return;

    try {
      const updated = await keybindingsApi.reset(accessToken, activeProfile.id);
      setActiveProfile(updated as KeybindingProfile);
      setMessage('Reset to defaults');
      setTimeout(() => setMessage(''), 3000);
    } catch (err) {
      setMessage('Failed to reset');
    }
  };

  const handleColorChange = (face: string, color: string) => edit({ cubeColors: { ...cubeColors, [face]: color } });
  const handleAnimationSpeedChange = (speed: number) => edit({ animationSpeed: speed });
  const resetColorsToDefaults = () => edit({ cubeColors: DEFAULT_CUBE_COLORS });

  const handleLogoUpload = async (file: File | undefined | null) => {
    if (!file || !accessToken || !prefsLoaded || save !== 'idle') return;
    const session = useAuthStore.getState().sessionId;
    setLogoError('');
    setLogoUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const img = new Image();
        const objUrl = URL.createObjectURL(file);
        img.onload = () => {
          URL.revokeObjectURL(objUrl);
          const SIZE = 256;
          const canvas = document.createElement('canvas');
          canvas.width = SIZE;
          canvas.height = SIZE;
          const ctx = canvas.getContext('2d')!;
          const scale = Math.min(SIZE / img.width, SIZE / img.height);
          const w = img.width * scale;
          const h = img.height * scale;
          ctx.drawImage(img, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
          resolve(canvas.toDataURL('image/png'));
        };
        img.onerror = () => {
          URL.revokeObjectURL(objUrl);
          reject(new Error('Could not read that image'));
        };
        img.src = objUrl;
      });

      if (useAuthStore.getState().sessionId !== session) return;
      const { url } = await usersApi.uploadLogo(accessToken, dataUrl);
      if (useAuthStore.getState().sessionId !== session) return;
      useCubePrefs.getState().uploaded(url);
      setMessage('Logo uploaded!');
      setTimeout(() => setMessage(''), 3000);
    } catch (e) {
      setLogoError(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setLogoUploading(false);
    }
  };

  const handleLogoRemove = () => edit({ cubeLogo: null });

  const handleCountryChange = async (newCountry: string) => {
    if (!accessToken) return;
    const previous = country;
    setCountrySaving(true);
    setCountry(newCountry);
    try {
      await usersApi.updateCountry(accessToken, newCountry || null);
      setMessage('Country updated!');
      setTimeout(() => setMessage(''), 3000);
    } catch {
      setCountry(previous);
      setMessage('Failed to update country');
    } finally {
      setCountrySaving(false);
    }
  };

  const handleLogout = () => {
    logout();
    router.replace('/login');
  };

  if (!user) return null;

  // Group moves by type
  const faceRMoves = ALL_MOVES.filter((m) => m.startsWith('R') && !m.includes('w'));
  const faceLMoves = ALL_MOVES.filter((m) => m.startsWith('L') && !m.includes('w'));
  const faceUMoves = ALL_MOVES.filter((m) => m.startsWith('U') && !m.includes('w'));
  const faceDMoves = ALL_MOVES.filter((m) => m.startsWith('D') && !m.includes('w'));
  const faceFMoves = ALL_MOVES.filter((m) => m.startsWith('F') && !m.includes('w'));
  const faceBMoves = ALL_MOVES.filter((m) => m.startsWith('B') && !m.includes('w'));
  const wideMoves = ALL_MOVES.filter(m => m.includes('w'));
  const legacyWideMoves = ALL_MOVES.filter(m => /^[rludfb]/.test(m) && Object.values(activeProfile?.bindings ?? {}).includes(m));
  const sliceMoves = ALL_MOVES.filter((m) => ['M', 'E', 'S'].some((s) => m.startsWith(s)));
  const rotations = ALL_MOVES.filter((m) => ['x', 'y', 'z'].some((s) => m.startsWith(s)));

  const renderMoveGroup = (title: string, moves: readonly string[]) => (
    <div className="mb-6">
      <h4 className="text-sm font-semibold text-gray-400 mb-2">{title}</h4>
      <div className="grid grid-cols-3 gap-2">
        {moves.map((move) => (
          <button type="button" aria-label={move + " key " + (keyForMove(move) ?? "unassigned")}
            key={move}
            onClick={() => setEditingMove(move)}
            className={`flex items-center justify-between p-2 rounded cursor-pointer transition-all ${
              editingMove === move
                ? 'bg-blue-600 ring-2 ring-blue-400'
                : 'bg-gray-800 hover:bg-gray-700'
            }`}
          >
            <span className="font-mono">{move}</span>
            <span className="key-badge">
              {editingMove === move
                ? '...'
                : keyForMove(move) || '-'}
            </span>
          </button>
        ))}
      </div>
    </div>
  );

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'controls', label: 'Controls' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'account', label: 'Account' },
  ];

  return (
    <>
      <SiteNav />
      <main className="wrap page settings-page">
        <div className="page-heading"><h1>Settings</h1></div>
        <div className="segmented settings-nav mb-6">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => { setActiveTab(tab.id); setEditingMove(null); setMessage(''); }}
              aria-pressed={activeTab === tab.id}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {message && (
          <div role="status" className={`mb-4 p-3 rounded ${
            message.includes('Failed') ? 'bg-red-900/50' : 'bg-green-900/50'
          }`}>
            {message}
          </div>
        )}

        {/* Controls Tab */}
        {activeTab === 'controls' && !activeProfile && <section className="card">
          {profileError ? <div role="alert">Couldn’t load your controls. <button className="text-link" onClick={() => setRefresh(r => r + 1)}>Try again</button></div> :
            <p role="status">Loading your controls…</p>}
        </section>}
        {activeTab === 'controls' && activeProfile && (
          <div className="card">
            <div className="spread flex-wrap mb-6">
              <h2 className="text-xl font-semibold">Keybindings</h2>
              <div className="flex gap-2">
                <button
                  disabled={isSaving} onClick={resetBindingsToDefaults}
                  className="btn btn-secondary text-sm"
                >
                  Reset to Defaults
                </button>
                <button
                  onClick={saveBindings}
                  disabled={isSaving}
                  className="btn btn-primary text-sm"
                >
                  {isSaving ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </div>

            <p className="text-gray-400 mb-6">
              Select a move, then press its new key. Press Escape to cancel.
            </p>

            <div className="grid md:grid-cols-2 gap-6">
              <div>
                {renderMoveGroup('Right Face (R)', faceRMoves)}
                {renderMoveGroup('Left Face (L)', faceLMoves)}
                {renderMoveGroup('Up Face (U)', faceUMoves)}
              </div>
              <div>
                {renderMoveGroup('Down Face (D)', faceDMoves)}
                {renderMoveGroup('Front Face (F)', faceFMoves)}
                {renderMoveGroup('Back Face (B)', faceBMoves)}
              </div>
            </div>

            <div className="border-t border-gray-700 pt-6 mt-6">
              <div className="grid md:grid-cols-2 gap-6">
                {renderMoveGroup('Slice Moves', sliceMoves)}
                {renderMoveGroup('Rotations', rotations)}
                {renderMoveGroup('Wide turns', wideMoves)}
                {legacyWideMoves.length > 0 && renderMoveGroup('Wide turn aliases', legacyWideMoves)}
              </div>
            </div>
          </div>
        )}

        {/* Appearance Tab */}
        {activeTab === 'appearance' && (
          <div className="card">
            <div className="spread flex-wrap mb-6">
              <h2 className="text-xl font-semibold">Cube Colors</h2>
              <button
                disabled={!prefsLoaded} onClick={resetColorsToDefaults}
                className="btn btn-secondary text-sm"
              >
                Reset to Defaults
              </button>
            </div>

            <p className="text-gray-400 mb-6">
              Customize the colors of each face of the cube.
              {load === 'loading' && <span role="status"> Loading your settings…</span>}
            </p>

            {/* Everything below edits preferences — locked until the saved
                copy has hydrated, so an early edit can't overwrite settings
                that simply hadn't loaded yet. */}
            {load === 'error' && <div className="alert-line" role="alert">Couldn’t load your cube settings. <button className="text-link" onClick={retry}>Try again</button></div>}
            <fieldset disabled={!prefsLoaded || logoUploading} className="min-w-0 disabled:opacity-60" aria-busy={!prefsLoaded}>
            {/* Live preview */}
            <div className="mb-6">
              <TwistyCube puzzleSize="3x3" scramble="" faceColors={cubeColors} logoUrl={cubeLogo} animationSpeed={animationSpeed} draggable className="h-72 md:h-96" />
              <p className="text-center text-xs text-gray-500 mt-2">Drag the cube to look around</p>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
              {Object.entries(cubeColors).map(([face, color]) => (
                <div key={face} className="bg-gray-800 p-4 rounded-lg">
                  <div className="flex items-center justify-between mb-2">
                    <span className="font-semibold">
                      {face === 'U' && 'Top (U)'}
                      {face === 'D' && 'Bottom (D)'}
                      {face === 'F' && 'Front (F)'}
                      {face === 'B' && 'Back (B)'}
                      {face === 'R' && 'Right (R)'}
                      {face === 'L' && 'Left (L)'}
                    </span>
                    <div
                      className="w-8 h-8 rounded border-2 border-gray-600"
                      style={{ backgroundColor: color }}
                    />
                  </div>
                  <input
                    type="color"
                    aria-label={face + " face color"}
                    value={color}
                    onChange={(e) => handleColorChange(face, e.target.value)}
                    className="w-full h-10 rounded cursor-pointer bg-transparent"
                  />
                </div>
              ))}
            </div>

            {/* Cube Logo */}
            <div className="mt-8 pt-6 border-t border-gray-700">
              <h2 className="text-xl font-semibold mb-2">Cube Logo</h2>
              <p className="text-gray-400 mb-4">
                Your logo appears on your cube’s top center sticker. Opponents can see it too.
              </p>
              <div className="flex items-center gap-4">
                {cubeLogo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={cubeLogo} alt="Cube logo" className="w-16 h-16 rounded border border-gray-600 object-contain bg-white" />
                ) : (
                  <div className="w-16 h-16 rounded border border-dashed border-gray-600 flex items-center justify-center text-gray-600 text-xs">
                    None
                  </div>
                )}
                <label className={`btn btn-secondary px-4 py-2 cursor-pointer ${logoUploading || save !== 'idle' ? 'opacity-50 pointer-events-none' : ''}`}>
                  {logoUploading ? 'Uploading…' : cubeLogo ? 'Replace Logo' : 'Upload Logo'}
                  <input
                    type="file"
                    disabled={save !== "idle"}
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      handleLogoUpload(e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                </label>
                {cubeLogo && (
                  <button onClick={handleLogoRemove} className="text-red-400 hover:text-red-300 text-sm">
                    Remove
                  </button>
                )}
              </div>
              {logoError && <p className="text-red-400 text-sm mt-2">{logoError}</p>}
              <p className="text-gray-600 text-xs mt-2">Hosted on Imgur. Square images work best.</p>
            </div>

            {/* Animation Speed */}
            <div className="mt-8 pt-6 border-t border-gray-700">
              <h2 className="text-xl font-semibold mb-4">Animation Speed</h2>
              <p className="text-gray-400 mb-4">
                Control how fast cube turns animate — applies everywhere you solve.
              </p>
              <div className="bg-gray-800 p-4 rounded-lg">
                <input
                  type="range"
                  aria-label="Animation speed"
                  min="0"
                  max="10"
                  step="0.5"
                  value={animationSpeed}
                  onChange={(e) => handleAnimationSpeedChange(parseFloat(e.target.value))}
                  className="w-full accent-blue-500"
                />
                <div className="flex justify-between text-sm text-gray-400 mt-2">
                  <span>Slow</span>
                  <span className="text-white font-medium">
                    {animationSpeed <= 0 ? 'Slowest' : animationSpeed >= 10 ? 'Fastest' : `${animationSpeed}x`}
                  </span>
                  <span>Fast</span>
                </div>
              </div>
            </div>

            </fieldset>
            {save === 'error' && <div role="alert" className="alert-line spread mt-4">
              <span>Changes aren’t saved. Check your settings or try again.</span>
              <button className="btn btn-secondary shrink-0" onClick={retry}>Retry save</button>
            </div>}
            {(save === 'pending' || save === 'saving') && <p role="status" className="status-note mt-4">Saving…</p>}
          </div>
        )}

        {/* Account Tab */}
        {activeTab === 'account' && (
          <div className="space-y-6">
            <div className="card">
              <h2 className="text-xl font-semibold mb-6">Account Information</h2>

              <div className="space-y-4">
                <div className="flex justify-between items-center py-3 border-b border-gray-700">
                  <span className="text-gray-400">Username</span>
                  <span className="font-semibold">{user.username}</span>
                </div>
                <div className="flex justify-between items-center py-3 border-b border-gray-700">
                  <span className="text-gray-400">Email</span>
                  <span className="truncate ml-3">{user.email || "Unavailable"}</span>
                </div>
                <div className="flex justify-between items-center py-3 border-b border-gray-700">
                  <span className="text-gray-400">Current League</span>
                  <span className="font-semibold capitalize">{user.league}</span>
                </div>
                <div className="flex justify-between items-center py-3">
                  <span className="text-gray-400">MMR</span>
                  <span className="font-semibold">{user.mmr}</span>
                </div>
              </div>
            </div>

            <div className="card">
              <h2 className="text-xl font-semibold mb-2">Connected Accounts</h2>
              <p className="text-gray-400 mb-4">
                Link Google and WCA so you can sign in with either &mdash; they&apos;ll be the same account.
              </p>
              {linkMessage && <div className="mb-4 text-sm text-blue-400">{linkMessage}</div>}
              <div className="space-y-3">
                <div className="flex justify-between items-center py-2 border-b border-gray-700">
                  <span className="flex items-center gap-2 font-medium">Google</span>
                  {connections?.google ? (
                    <span className="text-green-400 text-sm">&#10003; Linked</span>
                  ) : (
                    providers?.google ? <button onClick={() => handleLink('google')} className="btn btn-secondary">Link</button> : <span className="muted text-sm">Unavailable</span>
                  )}
                </div>
                <div className="flex justify-between items-center py-2">
                  <span className="flex items-center gap-2 font-medium">
                    WCA{connections?.wcaId && <span className="text-xs text-gray-500">({connections.wcaId})</span>}
                  </span>
                  {connections?.wca ? (
                    <span className="text-green-400 text-sm">&#10003; Linked</span>
                  ) : (
                    providers?.wca ? <button onClick={() => handleLink('wca')} className="btn btn-secondary">Link</button> : <span className="muted text-sm">Unavailable</span>
                  )}
                </div>
              </div>
            </div>

            <div className="card">
              <h2 className="text-xl font-semibold mb-6">Country</h2>
              <p className="text-gray-400 mb-4">
                Select your country to display a flag on your profile and in matches.
              </p>
              <div className="flex items-center gap-4">
                <CountryFlag country={country} size="lg" />
                <select
                  aria-label="Country"
                  disabled={countrySaving} value={country}
                  onChange={(e) => handleCountryChange(e.target.value)}
                  className="flex-1 min-w-0 px-4 py-2 bg-gray-800 border border-gray-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                >
                  <option value="">No flag</option>
                  {COUNTRIES.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="card">
              <h2 className="text-xl font-semibold mb-4">This device</h2>

              <button
                onClick={handleLogout}
                className="btn btn-secondary"
              >
                Sign out
              </button>
            </div>
          </div>
        )}
      </main>
    </>
  );
}
