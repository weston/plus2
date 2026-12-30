'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { SiteNav } from '@/components/SiteNav';
import { useResource, SectionError } from '@/hooks/useResource';
import { useAuthStore } from '@/stores/auth';
import { usersApi, reportsApi, type AdminReport } from '@/lib/api';

const STATUS_LABEL: Record<AdminReport['status'], { label: string; cls: string }> = {
  pending: { label: 'Pending', cls: 'bg-yellow-500/20 text-yellow-400 border-yellow-600' },
  confirmed_cheating: { label: 'Cheating', cls: 'bg-red-500/20 text-red-400 border-red-600' },
  clean: { label: 'Clean', cls: 'bg-green-500/20 text-green-400 border-green-600' },
  dismissed: { label: 'Dismissed', cls: 'bg-gray-500/20 text-gray-400 border-gray-600' },
};

export default function AdminReportsPage() {
  const router = useRouter();
  const { user, accessToken, _hasHydrated, sessionId } = useAuthStore();
  const session = _hasHydrated && user && accessToken ? user.id + '/' + sessionId : null;
  const identity = useResource(session, () => usersApi.getMe(accessToken!));
  const list = useResource(identity.data?.isAdmin ? session : null, () => reportsApi.adminList(accessToken!));
  const reports = list.data?.reports || [];
  const [failure, setFailure] = useState(false);
  const [tab, setTab] = useState<'pending' | 'all'>('pending');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (_hasHydrated && (!user || !accessToken)) router.push('/login');
  }, [user, accessToken, router, _hasHydrated]);

  useEffect(() => {
    if (identity.data && !identity.data.isAdmin) router.replace('/dashboard');
  }, [identity.data, router]);

  const review = async (id: string, status: string) => {
    if (!accessToken || busy) return;
    setBusy(id);
    setFailure(false);
    try {
      await reportsApi.review(accessToken, id, status);
      list.retry();
    } catch {
      setFailure(true);
    } finally {
      setBusy(null);
    }
  };

  const visible = tab === 'pending' ? reports.filter((r) => r.status === 'pending') : reports;

  // Group by reported player, most-reported first — "review by player".
  const grouped = useMemo(() => {
    const map = new Map<string, { username: string; mmr: number; items: AdminReport[] }>();
    for (const r of visible) {
      const g = map.get(r.reportedUserId) || { username: r.reportedUsername, mmr: r.reportedMmr, items: [] };
      g.items.push(r);
      map.set(r.reportedUserId, g);
    }
    return [...map.entries()].sort((a, b) => b[1].items.length - a[1].items.length);
  }, [visible]);

  if (identity.failed || list.failed) return <>
    <SiteNav /><main className="wrap page">
      <SectionError label={identity.failed ? 'your permissions' : 'reports'} retry={identity.failed ? identity.retry : list.retry} />
    </main>
  </>;
  if (!list.data) return <>
    <SiteNav /><main className="wrap page"><p role="status" className="muted">{list.loading ? 'Loading reports…' : 'Checking access…'}</p></main>
  </>;

  return (
    <>
      <SiteNav />
      <main className="wrap page reports">
        <div className="page-heading"><h1>Cheating reports</h1></div>
        {failure && <div className="alert-line" role="alert">Couldn’t update the report. Try again.</div>}
        <div className="segmented mb-6">
          {(['pending', 'all'] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              aria-pressed={tab === t} className="capitalize"
            >
              {t}
              {t === 'pending' && (
                <span className="ml-1.5">{reports.filter((r) => r.status === 'pending').length}</span>
              )}
            </button>
          ))}
        </div>

        {grouped.length === 0 && (
          <div className="card text-center text-gray-400">
            {tab === 'pending' ? 'No pending reports.' : 'No reports yet.'}
          </div>
        )}

        <div className="space-y-6">
          {grouped.map(([userId, g]) => (
            <div key={userId} className="card">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-3">
                  <Link href={`/profile/${g.username}`} className="text-lg font-bold hover:underline">
                    {g.username}
                  </Link>
                  <span className="text-gray-400 text-sm">{g.mmr} MMR</span>
                  <span className="text-xs bg-red-500/20 text-red-400 border border-red-600 rounded-full px-2 py-0.5">
                    {g.items.length} report{g.items.length === 1 ? '' : 's'}
                  </span>
                </div>
                <Link href={`/profile/${g.username}`} className="text-sm text-blue-400 hover:underline">
                  View profile & solves
                </Link>
              </div>

              <div className="space-y-3">
                {g.items.map((r) => (
                  <div key={r.id} className="bg-gray-800/60 rounded-lg p-3">
                    <div className="flex flex-wrap items-center gap-2 text-sm mb-1.5">
                      <span className={`text-xs border rounded-full px-2 py-0.5 ${STATUS_LABEL[r.status].cls}`}>
                        {STATUS_LABEL[r.status].label}
                      </span>
                      <span className="text-gray-400">
                        reported by <span className="text-gray-200">{r.reporterUsername}</span>
                      </span>
                      <span className="text-gray-600">·</span>
                      <span className="text-gray-500">{new Date(r.createdAt).toLocaleString()}</span>
                      <span className="text-gray-600">·</span>
                      {r.contextType === 'match' && r.matchId ? (
                        <Link href={`/match/${r.matchId}/replay`} className="text-blue-400 hover:underline">
                          Watch match replay
                        </Link>
                      ) : (
                        <span className="text-gray-400">Ghost session {r.ghostSessionId?.slice(0, 8)}…</span>
                      )}
                    </div>
                    {r.reason && <p className="text-sm text-gray-300 mb-2">&ldquo;{r.reason}&rdquo;</p>}
                    {r.status === 'pending' && (
                      <div className="flex flex-wrap gap-2">
                        <button
                          disabled={busy !== null}
                          onClick={() => review(r.id, 'confirmed_cheating')}
                          className="btn bg-red-600 hover:bg-red-700 text-white px-3 py-1 text-xs disabled:opacity-50"
                        >
                          Confirm cheating
                        </button>
                        <button
                          disabled={busy !== null}
                          onClick={() => review(r.id, 'clean')}
                          className="btn bg-green-700 hover:bg-green-600 text-white px-3 py-1 text-xs disabled:opacity-50"
                        >
                          Clean
                        </button>
                        <button
                          disabled={busy !== null}
                          onClick={() => review(r.id, 'dismissed')}
                          className="btn btn-secondary px-3 py-1 text-xs disabled:opacity-50"
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </main>
    </>
  );
}
