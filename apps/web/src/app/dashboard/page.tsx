'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { ArrowUpRight, Box, ChevronRight, CircleDot, Ghost, History, LoaderCircle,
  Play, Radio, Timer, Trophy, Users, X } from 'lucide-react';
import { RANKED_HUMAN_WAIT_MS, WINS_NEEDED, type LeagueTier } from '@plus2/shared';
import { useAuthStore } from '@/stores/auth';
import { useGameStore } from '@/stores/game';
import { useSocket } from '@/hooks/useSocket';
import { LeagueBadge } from '@/components/LeagueBadge';
import { usersApi, matchesApi, type UserProfile } from '@/lib/api';
import { SiteNav } from '@/components/SiteNav';
import { RaceArt } from '@/components/RaceArt';
import { usePlayer } from '@/components/RaceUI';
import { formatMs } from '@/components/PlayControls';
import { PlayerChat } from '@/components/PlayerChat';

const waitSeconds = RANKED_HUMAN_WAIT_MS / 1000;

function SearchClock({ started }: { started: number | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 200);
    return () => clearInterval(interval);
  }, []);
  const elapsed = started ? Math.max(0, now - started) : 0;
  const remaining = Math.max(0, Math.ceil((RANKED_HUMAN_WAIT_MS - elapsed) / 1000));
  return <div className="search-clock">
    <div className="search-track"><div style={{width: Math.min(100, elapsed * 100 / RANKED_HUMAN_WAIT_MS) + '%'}} /></div>
    <p className="digits">{!started ? 'Connecting to matchmaking…' : remaining
      ? 'Checking for a ghost in ' + remaining + 's' : 'Checking for an opponent…'}</p>
  </div>;
}

type Result = {
  id: string; type: 'Live' | 'Ghost'; name: string; result: 'Win' | 'Loss' | 'Draw';
  score: number; other: number; change: number | null; at: string; link: string;
};

function RecentRaces({ userId, profile, token }: { userId: string; profile: string; token: string }) {
  const [live, setLive] = useState<Result[] | null>();
  const [recorded, setRecorded] = useState<Result[] | null>();
  useEffect(() => {
    let active = true;
    usersApi.getUserMatches(userId).then(({ matches }) => {
      if (!active) return;
      setLive(matches.filter(m => m.status === 'completed' || m.status === 'forfeited').map(m => {
        const first = m.player1.id === userId;
        const before = first ? m.player1MmrBefore : m.player2MmrBefore;
        const after = first ? m.player1MmrAfter : m.player2MmrAfter;
        return { id: m.id, type: 'Live', name: first ? m.player2.username : m.player1.username,
          result: !m.winnerId ? 'Draw' : m.winnerId === userId ? 'Win' : 'Loss',
          score: first ? m.player1Score : m.player2Score, other: first ? m.player2Score : m.player1Score,
          change: before == null || after == null ? null : after - before, at: m.endedAt || m.createdAt,
          link: '/match/' + m.id + '/replay' };
      }));
    }).catch(() => { if (active) setLive(null); });
    matchesApi.getGhostRaces(token).then(({ races }) => {
      if (!active) return;
      setRecorded(races.map(r => ({
        id: r.id, type: 'Ghost', name: r.ghostUser.username, result: r.racerWon == null ? 'Draw' : r.racerWon ? 'Win' : 'Loss',
        score: r.racerScore, other: r.ghostScore, change: r.racerMmrAfter - r.racerMmrBefore, at: r.createdAt,
        link: '/profile/' + encodeURIComponent(r.ghostUser.username),
      })));
    }).catch(() => { if (active) setRecorded(null); });
    return () => { active = false; };
  }, [userId, token]);

  const races = [...(live || []), ...(recorded || [])].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 4);
  const loading = live === undefined || recorded === undefined;
  const error = live === null || recorded === null;
  return <section className="card recent">
    <div className="spread">
      <h2 className="row"><History size={20} /> Recent races</h2>
      <Link href={profile} className="text-link">Profile <ArrowUpRight size={15} /></Link>
    </div>
    {races.map(r => <Link href={r.link} key={r.id} className="recent-row">
      <div className={'result-letter ' + (r.result === 'Win' ? 'success' : r.result === 'Loss' ? 'danger' : 'muted')}
        aria-label={r.result}>{r.result[0]}</div>
      <div className="truncate"><strong>{r.name}</strong><small>{r.type} · {new Date(r.at).toLocaleDateString(undefined, {month:'short', day:'numeric'})}</small></div>
      <strong className="digits">{r.score} – {r.other}</strong>
      <span className={'digits ' + (!r.change ? 'muted' : r.change < 0 ? 'danger' : 'success')}>
        {r.change != null && (r.change > 0 ? '+' : '') + r.change + ' MMR'}</span>
      <ChevronRight size={15} className="muted" />
    </Link>)}
    {!races.length && !error && <div className="no-history">
      <Trophy size={28} />
      <strong>{loading ? 'Loading your races…' : 'Your first race starts here'}</strong>
      {!loading && <p>See your results and rating changes after you race.</p>}
    </div>}
    {error && <p className="status-note mt-4" role="status">Some race history is unavailable.</p>}
  </section>;
}

function Rating({ data, profile }: { data: UserProfile | undefined | null; profile: string }) {
  const stats = data?.stats.find(s => s.puzzleSize === '3x3');
  return <section className="card play-rating">
    <div className="spread">
      <span className="overline muted">Your 3×3 rating</span>
      <Link className="icon-btn" href={profile} aria-label="View my profile"><ArrowUpRight size={19} /></Link>
    </div>
    <div className="row">
      <strong className="number">{stats?.mmr ?? data?.mmr ?? '—'}</strong>
      {data && <LeagueBadge league={(stats?.league ?? data.league) as LeagueTier} size="sm" />}
    </div>
    <dl>
      <div><dt>Races</dt><dd>{data ? stats?.gamesPlayed ?? 0 : '—'}</dd></div>
      <div><dt>Win rate</dt><dd>{stats?.gamesPlayed ? Math.round(stats.gamesWon / stats.gamesPlayed * 100) + '%' : '—'}</dd></div>
      <div><dt>Best solve</dt><dd>{stats?.bestTimeMs ? formatMs(stats.bestTimeMs) : '—'}</dd></div>
    </dl>
    {data === null ? <p className="status-note">Couldn’t load your stats.</p> :
      <Link href="/leaderboard" className="text-link"><Trophy size={16} /> View leaderboard <ChevronRight size={14} /></Link>}
  </section>;
}

const options = [
  { href: '/challenge', Icon: Users, title: 'Play a friend', detail: 'Send a link or join by code' },
  { href: '/zen', Icon: Timer, title: 'Practice', detail: 'Warm up without risking MMR' },
  { href: '/solo', Icon: Ghost, title: 'Record a ghost', detail: 'Save five solves for others to race' },
];

export default function DashboardPage() {
  const user = usePlayer();
  const token = useAuthStore(s => s.accessToken);
  const id = user?.id;
  const router = useRouter();
  const { joinQueue, leaveQueue } = useSocket();
  const { phase, searchId, searchStarted, lobbyError, matchId, disconnected } = useGameStore();
  const [data, setData] = useState<UserProfile | null>();
  const mounted = useRef(false);
  const searching = phase === 'queuing';
  const ghost = phase === 'finding_ghost';

  useEffect(() => {
    if (!id || !token) return;
    let active = true;
    usersApi.getMe(token).then(result => {
      if (!active || result.id !== id || useAuthStore.getState().user?.id !== id) return;
      setData(result);
      useAuthStore.getState().updateUser({ email: result.email || useAuthStore.getState().user?.email || '', isAdmin: !!result.isAdmin, mmr: result.mmr, league: result.league as LeagueTier });
    }).catch(() => { if (active) setData(null); });
    return () => { active = false; };
  }, [token, id]);

  useEffect(() => {
    if (!id) return;
    mounted.current = true;
    const params = new URLSearchParams(window.location.search);
    if (params.get('play') === '1') {
      window.history.replaceState(null, '', '/dashboard');
      joinQueue('3x3');
    }
    return () => {
      mounted.current = false;
      queueMicrotask(() => { if (!mounted.current) leaveQueue(); });
    };
  }, [id, joinQueue, leaveQueue]);

  useEffect(() => {
    if (matchId && phase !== 'match_complete') router.replace('/match');
    if (ghost) {
      useGameStore.getState().reset();
      router.replace('/solo/race?auto=1');
    }
  }, [matchId, phase, ghost, router]);

  // A server that never acknowledges the request or returns a result must
  // not leave the player in a permanent search. Only cancel this exact search.
  useEffect(() => {
    if (!searching || !searchId) return;
    const timeout = setTimeout(() => {
      const current = useGameStore.getState();
      if (current.phase !== 'queuing' || current.searchId !== searchId || current.searchStarted !== searchStarted) return;
      leaveQueue();
      useGameStore.setState({ lobbyError: 'Matchmaking timed out. Check your connection and try again.' });
    }, searchStarted ? RANKED_HUMAN_WAIT_MS + 6000 : 12000);
    return () => clearTimeout(timeout);
  }, [searchId, searching, searchStarted, leaveQueue]);

  if (!user || !token) return null;
  const profile = '/profile/' + encodeURIComponent(user.username);
  return <>
    <SiteNav />
    <main className="wrap page play-page">
      <div className="page-heading">
        <h1>Play</h1>
        <Link href="/zen?lesson=1" className="text-link"><Box size={17} /> Learn the controls <ChevronRight size={14} /></Link>
      </div>
      <div className="play-grid">
        <section className="card race-feature">
          <RaceArt />
          <div className="race-copy">
            <span className="overline row accent"><CircleDot size={15} /> 3×3 · Ranked</span>
            <h2 aria-live="polite">{searching ? 'Finding a race…' : ghost ? 'Finding a ghost…' : <>Race <span className="whitespace-nowrap">head-to-head</span></>}</h2>
            {searching || ghost ? <>
              <SearchClock started={searchStarted} />
              <button className="btn btn-secondary btn-lg" onClick={leaveQueue} disabled={ghost}>
                <X size={18} /> Cancel search
              </button>
              <small>{disconnected ? 'Reconnecting…' : 'We’ll start as soon as there’s a match.'}</small>
            </> : <>
              <p>Same scramble. Fastest solve wins the round.<br />First to {WINS_NEEDED} wins the live race.</p>
              <button className="btn btn-primary btn-lg" onClick={() => joinQueue('3x3')} disabled={!!matchId && phase !== 'match_complete'}>
                {matchId && phase !== 'match_complete' ? <LoaderCircle className="animate-spin" size={17} /> : <Play size={17} fill="currentColor" />} Find a race
              </button>
              <small>After {waitSeconds}s we’ll look for a ghost. Beat its time on more scrambles to win.</small>
            </>}
          </div>
        </section>
        <Rating data={data?.id === id ? data : data === null ? null : undefined} profile={profile} />
      </div>
      {lobbyError && <div className="play-error row" role="alert">{lobbyError}
        {lobbyError.includes('active game') ? <Link href="/match" className="text-link">Rejoin <Radio size={16} /></Link>
          : <Link href="/zen/race" className="text-link">Race the bot <ChevronRight size={16} /></Link>}
      </div>}
      <div className="play-options">
        {options.map(({ href, Icon, title, detail }) => <Link className="card" key={href} href={href}>
          <span className="option-symbol"><Icon /></span>
          <div><h3>{title}</h3><p>{detail}</p></div><ChevronRight className="muted" size={18} />
        </Link>)}
      </div>
      <div className="play-social">
        <RecentRaces key={id} userId={user.id} token={token} profile={profile} />
        <PlayerChat />
      </div>
    </main>
  </>;
}
