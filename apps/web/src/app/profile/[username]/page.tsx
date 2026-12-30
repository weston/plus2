'use client';

import { useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { usersApi } from '@/lib/api';
import { SiteNav } from '@/components/SiteNav';
import { SectionError, useResource } from '@/hooks/useResource';
import { ArrowRight, Film, Ghost, Settings2, Swords } from 'lucide-react';
import { LeagueBadge } from '@/components/LeagueBadge';
import { CountryFlag } from '@/components/CountryFlag';
import { useAuthStore } from '@/stores/auth';
import { computeBadges, computeChampionshipBadges, computeRecordBadge } from '@plus2/shared';
import type { LeagueTier } from '@plus2/shared';

const BADGE_RING: Record<string, string> = {
  bronze: 'ring-amber-700/50',
  silver: 'ring-gray-400/50',
  gold: 'ring-yellow-400/60',
  special: 'ring-purple-400/60',
};

interface MmrHistoryPoint {
  date: string;
  mmr: number;
  matchId: string;
}

interface MatchHistoryItem {
  id: string;
  type: 'pvp';
  puzzleSize: string;
  player1: { id: string; username: string };
  player2: { id: string; username: string };
  player1Score: number;
  player2Score: number;
  player1MmrBefore: number | null;
  player1MmrAfter: number | null;
  player2MmrBefore: number | null;
  player2MmrAfter: number | null;
  winnerId: string | null;
  status: string;
  createdAt: string;
  endedAt: string | null;
}

interface GhostRaceHistoryItem {
  id: string;
  type: 'ghost';
  role: 'racer' | 'ghost';
  puzzleSize: string;
  opponent: { id: string; username: string };
  myScore: number;
  opponentScore: number;
  won: boolean | null;
  outcome?: 'win' | 'draw' | 'loss';
  abandoned?: boolean;
  mmrBefore: number | null;
  mmrAfter: number | null;
  isOldGhost: boolean;
  createdAt: string;
}

type HistoryItem = MatchHistoryItem | GhostRaceHistoryItem;

function formatTime(ms: number | null): string {
  if (!ms) return '-';
  const seconds = ms / 1000;
  if (seconds >= 60) {
    const mins = Math.floor(seconds / 60);
    const secs = (seconds % 60).toFixed(2);
    return `${mins}:${secs.padStart(5, '0')}`;
  }
  return seconds.toFixed(2) + 's';
}

function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function MmrChart({ history }: { history: MmrHistoryPoint[] }) {
  if (history.length < 2) {
    return (
      <div className="h-40 flex items-center justify-center text-gray-500">
        Finish two ranked races to see rating changes.
      </div>
    );
  }

  const mmrValues = history.map(h => h.mmr);
  const minMmr = Math.min(...mmrValues) - 50;
  const maxMmr = Math.max(...mmrValues) + 50;
  const range = maxMmr - minMmr;

  const width = 100;
  const height = 40;
  const padding = 2;

  const points = history.map((h, i) => {
    const x = padding + (i / (history.length - 1)) * (width - padding * 2);
    const y = height - padding - ((h.mmr - minMmr) / range) * (height - padding * 2);
    return `${x},${y}`;
  }).join(' ');

  return (
    <div className="h-40">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-full" preserveAspectRatio="none">
        <polyline
          points={points}
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <div className="flex justify-between text-xs text-gray-500 mt-1">
        <span>{formatDate(history[0].date)} · {mmrValues[0]}</span>
        <span>{formatDate(history[history.length - 1].date)} · {mmrValues[mmrValues.length - 1]}</span>
      </div>
    </div>
  );
}

interface SolvePoint {
  date: string;
  timeMs: number;
  source: 'match' | 'solo';
}

// WCA-style trimmed rolling average: over the last n solves, drop the best and
// worst, mean the rest. Returns null until n solves exist.
function rollingAverage(times: number[], index: number, n: number): number | null {
  if (index + 1 < n) return null;
  const window = times.slice(index + 1 - n, index + 1);
  const sorted = [...window].sort((a, b) => a - b);
  const trimmed = sorted.slice(1, -1);
  return trimmed.reduce((s, t) => s + t, 0) / trimmed.length;
}

// Solve-time progress chart: singles as muted dots, rolling ao5/ao12 as lines,
// plotted against date. Colors validated (CVD + contrast) against the card
// surface (#14141c): ao5 #3987e5, ao12 #199e70, singles muted #898781.
function SolveTimesChart({ history }: { history: SolvePoint[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (history.length < 5) {
    return (
      <div className="h-40 flex items-center justify-center text-gray-500">
        Complete five solves to see your times.
      </div>
    );
  }

  const W = 640;
  const H = 240;
  const PAD = { top: 12, right: 56, bottom: 24, left: 44 };
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;

  const times = history.map((p) => p.timeMs);
  const ao5 = times.map((_, i) => rollingAverage(times, i, 5));
  const ao12 = times.map((_, i) => rollingAverage(times, i, 12));

  const ts = history.map((p) => new Date(p.date).getTime());
  // Index-based x with date ticks: solves arrive in session bursts, so a
  // date-scaled axis collapses everything into vertical stripes. Uniform
  // solve spacing (the cubing convention) keeps the trend readable while the
  // tick labels still anchor it in calendar time.
  const xFor = (i: number) => PAD.left + (i / Math.max(1, history.length - 1)) * plotW;

  const allVals = [...times, ...ao5, ...ao12].filter((v): v is number => v !== null);
  const minV = Math.min(...allVals) * 0.92;
  const maxV = Math.max(...allVals) * 1.05;
  const yFor = (v: number) => PAD.top + plotH - ((v - minV) / (maxV - minV || 1)) * plotH;

  // ~4 clean y ticks in seconds
  const tickCount = 4;
  const yTicks = Array.from({ length: tickCount }, (_, i) => minV + ((maxV - minV) * (i + 0.5)) / tickCount);
  // 3 x (date) ticks — drop consecutive duplicates so labels never collide
  const shortDateOf = (t: number) =>
    new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const xTickIdx = [0, Math.floor(history.length / 2), history.length - 1].filter(
    (idx, k, arr) => k === 0 || shortDateOf(ts[idx]) !== shortDateOf(ts[arr[k - 1]]),
  );

  const linePath = (vals: (number | null)[]) =>
    vals
      .map((v, i) => (v === null ? null : `${xFor(i).toFixed(1)},${yFor(v).toFixed(1)}`))
      .filter(Boolean)
      .join(' ');

  const fmtSec = (ms: number) => (ms / 1000).toFixed(1);
  const shortDate = shortDateOf;

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * W;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < history.length; i++) {
      const d = Math.abs(xFor(i) - mx);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    setHoverIdx(best);
  };

  const hover = hoverIdx !== null && hoverIdx < times.length
    ? {
        i: hoverIdx,
        x: xFor(hoverIdx),
        rows: [
          ['single', times[hoverIdx], '#898781'],
          ['ao5', ao5[hoverIdx], '#3987e5'],
          ['ao12', ao12[hoverIdx], '#199e70'],
        ].filter(([, v]) => v !== null) as Array<[string, number, string]>,
      }
    : null;
  const tooltipW = 108;
  const tooltipX = hover ? Math.min(Math.max(hover.x + 8, PAD.left), W - PAD.right - tooltipW) : 0;

  return (
    <div>
      {/* Legend: identity via glyph + text token, never text in series color */}
      <div className="flex gap-4 text-xs text-gray-400 mb-2">
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-2 h-2 rounded-full" style={{ background: '#898781' }} />
          single
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-4 h-0.5 rounded" style={{ background: '#3987e5' }} />
          ao5
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block w-4 h-0.5 rounded" style={{ background: '#199e70' }} />
          ao12
        </span>
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto"
        onPointerMove={handleMove}
        onPointerLeave={() => setHoverIdx(null)}
      >
        {/* hairline gridlines + y tick labels (seconds) */}
        {yTicks.map((v) => (
          <g key={v}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={yFor(v)}
              y2={yFor(v)}
              stroke="rgba(255,255,255,0.08)"
              strokeWidth="1"
            />
            <text
              x={PAD.left - 6}
              y={yFor(v) + 3}
              textAnchor="end"
              fontSize="10"
              fill="#898781"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {fmtSec(v)}s
            </text>
          </g>
        ))}

        {/* x tick labels (dates) */}
        {xTickIdx.map((i, k) => (
          <text
            key={k}
            x={xFor(i)}
            y={H - 8}
            textAnchor={k === 0 ? 'start' : k === xTickIdx.length - 1 ? 'end' : 'middle'}
            fontSize="10"
            fill="#898781"
          >
            {shortDate(ts[i])}
          </text>
        ))}

        {/* singles: muted context dots */}
        {history.map((p, i) => (
          <circle key={i} cx={xFor(i)} cy={yFor(p.timeMs)} r="2.4" fill="#898781" opacity="0.5" />
        ))}

        {/* rolling averages */}
        <polyline
          points={linePath(ao5)}
          fill="none"
          stroke="#3987e5"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        <polyline
          points={linePath(ao12)}
          fill="none"
          stroke="#199e70"
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        {/* direct end labels (ink, beside the colored mark) */}
        {(() => {
          const lastAo5 = [...ao5].reverse().findIndex((v) => v !== null);
          const lastAo12 = [...ao12].reverse().findIndex((v) => v !== null);
          const i5 = lastAo5 >= 0 ? ao5.length - 1 - lastAo5 : -1;
          const i12 = lastAo12 >= 0 ? ao12.length - 1 - lastAo12 : -1;
          let y5 = i5 >= 0 ? yFor(ao5[i5]!) + 3 : 0;
          let y12 = i12 >= 0 ? yFor(ao12[i12]!) + 3 : 0;
          // Nudge apart when the line ends converge so the labels don't overlap.
          if (i5 >= 0 && i12 >= 0 && Math.abs(y5 - y12) < 12) {
            const gap = 12 - Math.abs(y5 - y12);
            if (y5 <= y12) { y5 -= gap / 2; y12 += gap / 2; }
            else { y12 -= gap / 2; y5 += gap / 2; }
          }
          return (
            <>
              {i5 >= 0 && (
                <text x={W - PAD.right + 6} y={y5} fontSize="10" fill="#c3c2b7">
                  ao5
                </text>
              )}
              {i12 >= 0 && (
                <text x={W - PAD.right + 6} y={y12} fontSize="10" fill="#c3c2b7">
                  ao12
                </text>
              )}
            </>
          );
        })()}

        {/* hover: crosshair + tooltip */}
        {hover && (
          <g pointerEvents="none">
            <line
              x1={hover.x}
              x2={hover.x}
              y1={PAD.top}
              y2={H - PAD.bottom}
              stroke="rgba(255,255,255,0.18)"
              strokeWidth="1"
            />
            <circle cx={hover.x} cy={yFor(times[hover.i])} r="3.5" fill="#898781" stroke="#14141c" strokeWidth="2" />
            <rect
              x={tooltipX}
              y={PAD.top}
              width={tooltipW}
              height={16 + hover.rows.length * 14}
              rx="6"
              fill="#1f1f2b"
              stroke="rgba(255,255,255,0.12)"
            />
            <text x={tooltipX + 8} y={PAD.top + 13} fontSize="9" fill="#898781">
              {shortDate(ts[hover.i])}
            </text>
            {hover.rows.map(([label, v, color], r) => (
              <g key={label}>
                <circle cx={tooltipX + 11} cy={PAD.top + 24 + r * 14} r="3" fill={color} />
                <text
                  x={tooltipX + 19}
                  y={PAD.top + 27 + r * 14}
                  fontSize="10"
                  fill="#c3c2b7"
                  style={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {label} {fmtSec(v)}s
                </text>
              </g>
            ))}
          </g>
        )}
      </svg>
    </div>
  );
}

export default function ProfilePage() {
  const { username } = useParams<{ username: string }>();
  const { user, accessToken, sessionId } = useAuthStore();
  const main = useResource(username, () => usersApi.getProfileByUsername(username));
  const profile = main.data;
  const id = profile?.id ?? null;
  const rating = useResource(id, () => usersApi.getMmrHistory(id!));
  const solves = useResource(id, () => usersApi.getSolveHistory(id!));
  const live = useResource(id, () => usersApi.getUserMatches(id!));
  const ghosts = useResource(id, () => usersApi.getUserGhostRaces(id!));
  const recordings = useResource(id, () => usersApi.getGhostRecordingCount(id!));
  const achievements = useResource(profile?.wcaId || null, () => usersApi.getChampionshipAchievements(profile!.wcaId!));
  const other = !!user && !!id && id !== user.id;
  const available = useResource(other && accessToken ? [user.id, sessionId, id].join('/') : null,
    () => usersApi.getAvailableGhostsCount(accessToken!, id!));

  if (!profile) return <>
    <SiteNav />
    <main className="wrap page">
      {main.failed ? <SectionError label="this player’s profile" retry={main.retry} /> :
        <p role="status" className="muted">Loading profile…</p>}
    </main>
  </>;

  const stats = profile.stats.find(s => s.puzzleSize === '3x3');
  const championships = achievements.data ?? null;
  const historyItems: HistoryItem[] = [
    ...(live.data?.matches || []).map(m => ({ ...m, type: 'pvp' as const })),
    ...(ghosts.data?.races || []),
  ].sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

  return (
    <>
      <SiteNav />
      <main className="wrap page profile-page">
        <div className="profile-summary card">
          <div className="spread flex-wrap">
            <div>
              <div className="row"><CountryFlag country={profile.country} size="lg" />
                <h1>{profile.username}</h1></div>
              <div className="row mt-3">
                <LeagueBadge league={profile.league as LeagueTier} size="sm" />
                <strong className="digits">{profile.mmr} MMR</strong>
              </div>
            </div>
            <div className="row flex-wrap">
              {other ? <>
                <Link href={'/challenge?to=' + encodeURIComponent(profile.username)} className="btn btn-primary">
                  <Swords size={17} /> Challenge
                </Link>
                {!!available.data?.count && <Link href={'/solo/race?opponent=' + profile.id} className="btn btn-secondary">
                  <Ghost size={17} /> Race a ghost ({available.data.count})
                </Link>}
              </> : user ? <>
                <Link className="btn btn-secondary" href="/settings"><Settings2 size={17} /> Settings</Link>
                <Link className="btn btn-primary" href="/dashboard">Play <ArrowRight size={17} /></Link>
              </> : <Link href="/login" className="btn btn-primary">Sign in to race</Link>}
            </div>
          </div>
          {available.failed && <SectionError label="available ghosts" retry={available.retry} />}
          <dl className="profile-numbers">
            <div><dt>3×3 races</dt><dd>{stats?.gamesPlayed ?? 0}</dd></div>
            <div><dt>Wins</dt><dd>{stats?.gamesWon ?? 0}</dd></div>
            <div><dt>Win rate</dt><dd>{stats?.gamesPlayed ? (stats.gamesWon / stats.gamesPlayed * 100).toFixed(1) + '%' : '—'}</dd></div>
            <div><dt>Recordings</dt><dd>{recordings.data?.count ?? '—'}</dd></div>
          </dl>
          {recordings.failed && <SectionError label="recording count" retry={recordings.retry} />}
        </div>

        <div className="card">
          <div className="spread flex-wrap"><h2>3×3 solves</h2>
            {stats && <span className="tag">{stats.mmr} MMR · {stats.league}</span>}</div>
          <dl className="profile-numbers">
            <div><dt>Completed</dt><dd>{stats?.solvesCompleted ?? 0}</dd></div>
            <div><dt>Round wins</dt><dd>{stats?.solvesWon ?? 0}</dd></div>
            <div><dt>Best time</dt><dd>{formatTime(stats?.bestTimeMs ?? null)}</dd></div>
            <div><dt>Average</dt><dd>{formatTime(stats?.avgTimeMs ?? null)}</dd></div>
          </dl>
        </div>

        {/* In-app badges (league progression) */}
        {(() => {
          const badges = computeBadges({ league: profile.league as LeagueTier });
          if (badges.length === 0) return null;
          return (
            <div className="card">
              <h2 className="text-xl font-bold mb-4">Badges</h2>
              <div className="flex flex-wrap gap-3">
                {badges.map((b) => (
                  <div
                    key={b.id}
                    title={b.description}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg bg-gray-800 ring-1 ${BADGE_RING[b.tier] || 'ring-gray-600'}`}
                  >
                    <span className="text-xl leading-none">{b.icon}</span>
                    <span className="text-sm font-medium">{b.label}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}

        {/* WCA Profile — real-world competition results, kept visually distinct
            from the in-app stats (championship badges, records, podium counts). */}
        {profile.wcaId && (() => {
          const wcaBadges = [
            ...computeChampionshipBadges(championships),
            ...computeRecordBadge(championships?.recordTier),
          ];
          const medals = championships?.medals;
          const hasMedals = !!medals && medals.gold + medals.silver + medals.bronze > 0;
          return (
            <div className="card">
              <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
                <h2 className="text-xl font-bold">WCA Profile</h2>
                <a
                  href={`https://www.worldcubeassociation.org/persons/${profile.wcaId}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm font-mono text-sky-300 hover:text-sky-200"
                  title="View WCA profile"
                >
                  {profile.wcaId} ↗
                </a>
              </div>

              {wcaBadges.length > 0 && (
                <div className="flex flex-wrap gap-3 mb-5">
                  {wcaBadges.map((b) => (
                    <div
                      key={b.id}
                      title={b.description}
                      className={`flex items-center gap-2 px-3 py-2 rounded-lg bg-gray-800 ring-1 ${BADGE_RING[b.tier] || 'ring-gray-600'}`}
                    >
                      <span className="text-xl leading-none">{b.icon}</span>
                      <span className="text-sm font-medium">{b.label}</span>
                    </div>
                  ))}
                </div>
              )}

              {hasMedals && medals && (
                <div>
                  <h3 className="text-sm font-semibold text-gray-300 mb-3">Competition Podiums</h3>
                  <div className="flex flex-wrap gap-8">
                    {([
                      ['🥇', medals.gold, '1st place'],
                      ['🥈', medals.silver, '2nd place'],
                      ['🥉', medals.bronze, '3rd place'],
                    ] as const).map(([icon, count, label]) => (
                      <div key={label} className="flex items-center gap-3">
                        <span className="text-3xl leading-none">{icon}</span>
                        <div>
                          <div className="text-2xl font-bold">{count}</div>
                          <div className="text-xs text-gray-400">{label}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {achievements.failed && <SectionError label="competition results" retry={achievements.retry} />}
              {achievements.loading && <p role="status">Loading competition results…</p>}
              {achievements.data && wcaBadges.length === 0 && !hasMedals && (
                <p className="text-gray-400 text-sm">No championship podiums or records yet.</p>
              )}
            </div>
          );
        })()}

        <section className="card">
          <h2 className="mb-4">Rating history</h2>
          {rating.failed ? <SectionError label="rating history" retry={rating.retry} /> :
            rating.data ? <MmrChart history={rating.data} /> : <p className="muted" role="status">Loading ratings…</p>}
        </section>
        <section className="card">
          <h2 className="mb-4">Solve times</h2>
          {solves.failed ? <SectionError label="solve times" retry={solves.retry} /> :
            solves.data ? <SolveTimesChart history={solves.data} /> : <p className="muted" role="status">Loading times…</p>}
        </section>
        <section className="card">
          <h2 className="mb-4">Race history</h2>
          {live.failed && <SectionError label="live races" retry={live.retry} />}
          {ghosts.failed && <SectionError label="ghost races" retry={ghosts.retry} />}
          {(live.loading || ghosts.loading) && <p role="status" className="muted">Loading races…</p>}
          {live.data && ghosts.data && !historyItems.length && <p className="muted">No races yet.</p>}
          {historyItems.map(item => <RaceRow key={item.type + item.id} item={item} playerId={profile.id} />)}
        </section>
      </main>
    </>
  );
}

function RaceRow({ item, playerId }: {item: HistoryItem; playerId: string}) {
  const ghost = item.type === 'ghost';
  const first = !ghost && item.player1.id === playerId;
  const opponent = ghost ? item.opponent : first ? item.player2 : item.player1;
  const mine = ghost ? item.myScore : first ? item.player1Score : item.player2Score;
  const theirs = ghost ? item.opponentScore : first ? item.player2Score : item.player1Score;
  const before = ghost ? item.mmrBefore : first ? item.player1MmrBefore : item.player2MmrBefore;
  const after = ghost ? item.mmrAfter : first ? item.player1MmrAfter : item.player2MmrAfter;
  const settled = ghost || (['completed','forfeited'].includes(item.status) && !!item.winnerId);
  const draw = ghost && !item.abandoned && (item.outcome === 'draw' || mine === theirs);
  const won = ghost ? item.won : item.winnerId === playerId;
  const label = !settled ? item.status === 'abandoned' ? 'Closed' : item.status === 'in_progress' ? 'Playing' : 'Pending'
    : draw ? 'Draw' : won ? 'Win' : 'Loss';
  const change = settled && before != null && after != null ? after - before : null;
  const mode = ghost ? item.role === 'ghost' ? 'As a ghost' : 'Vs ghost' : 'Live';
  const forfeit = ghost ? item.abandoned : item.status === 'forfeited';
  const date = formatDate(ghost ? item.createdAt : item.endedAt || item.createdAt);
  return <div className="race-row digits">
    <strong className={!settled || draw ? 'muted' : won ? 'success' : 'danger'}>{label}</strong>
    <div>
      <Link href={'/profile/' + encodeURIComponent(opponent.username)}>{opponent.username}</Link>
      <small>{mode} · {item.puzzleSize}{forfeit && ' · Forfeit'}{ghost && item.isOldGhost && ' · Older recording'}</small>
    </div>
    <span>{mine} – {theirs}</span>
    <div>
      <span className={change == null || change === 0 ? 'muted' : change > 0 ? 'success' : 'danger'}>
        {change == null ? '—' : (change > 0 ? '+' : '') + change + ' MMR'}</span>
      <small>{date}</small>
    </div>
    {!ghost && settled && <Link className="icon-btn" href={'/match/' + item.id + '/replay'}
      title="View replay" aria-label={'View replay against ' + opponent.username}><Film size={17} /></Link>}
  </div>;
}
