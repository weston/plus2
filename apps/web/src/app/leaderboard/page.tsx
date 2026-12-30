'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronLeft, ChevronRight, Trophy } from 'lucide-react';
import { leaderboardApi } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { useResource, SectionError } from '@/hooks/useResource';
import { LeagueBadge } from '@/components/LeagueBadge';
import { CountryFlag } from '@/components/CountryFlag';
import { SiteNav } from '@/components/SiteNav';
import { formatMs } from '@/components/PlayControls';
import type { LeagueTier } from '@plus2/shared';

export default function LeaderboardPage() {
  const [puzzle, setPuzzle] = useState<'global' | '3x3'>('global');
  const [page, setPage] = useState(1);
  const user = useAuthStore(s => s.user);
  const board = useResource(puzzle + '/' + page, () => puzzle === 'global'
    ? leaderboardApi.getGlobal(page) : leaderboardApi.getByPuzzle(puzzle, page));
  const { data } = board;
  const pages = data ? Math.ceil(data.total / data.pageSize) : 1;
  const go = (next: number) => {
    setPage(next);
    window.scrollTo(0, 0);
  };

  return <>
    <SiteNav />
    <main className="wrap page rankings">
      <div className="page-heading">
        <div>
          <h1>Leaderboard</h1>
          <p>{puzzle === 'global' ? 'Each player’s highest rating across puzzles they’ve raced.' :
            'Players ranked by their 3×3 race rating.'}</p>
        </div>
        <Link className="btn btn-primary" href={user ? '/dashboard' : '/login'}>Play ranked <ArrowRight size={17} /></Link>
      </div>
      <div className="spread mb-5">
        <div className="segmented" aria-label="Rankings">
          {(['global','3x3'] as const).map(size => <button key={size} aria-pressed={puzzle === size}
            aria-label={size === 'global' ? 'Global' : '3x3'} onClick={() => { setPuzzle(size); setPage(1); }}>
            {size === 'global' ? 'Global' : '3×3'}
          </button>)}
        </div>
        {data && <span className="muted digits text-sm">{data.total.toLocaleString()} {data.total === 1 ? 'player' : 'players'}</span>}
      </div>
      <div className="card rank-list" aria-busy={board.loading}>
        {board.loading && <div className="empty-note" role="status">Loading rankings…</div>}
        {board.failed && <SectionError label="the leaderboard" retry={board.retry} />}
        {data && (data.entries.length === 0 ? <div className="empty-note">
          <Trophy size={26} className="mx-auto mb-3" />
          <h2>No players yet</h2>
          <p className="mt-3">Finish a ranked race to appear here.</p>
        </div> : <table className="digits" aria-label={puzzle === 'global' ? 'Global rankings' : '3×3 rankings'}>
          <thead><tr>
            {['Rank', 'Player', 'League', 'MMR', 'Games', 'Win rate', 'Best time'].map(h => <th key={h} scope="col">{h}</th>)}
          </tr></thead>
          <tbody>{data.entries.map(entry => <tr key={entry.userId} className={entry.userId === user?.id ? 'current-player' : ''}>
            <td className="place" data-rank={entry.rank}>#{entry.rank}</td>
            <td className="rank-player">
              <Link href={'/profile/' + encodeURIComponent(entry.username)} className="row">
                {entry.country && <CountryFlag country={entry.country} size="sm" />}
                <span>{entry.username}</span>
              </Link>
            </td>
            <td className="rank-tier"><LeagueBadge league={entry.league as LeagueTier} size="sm" /></td>
            <td className="rank-mmr">{entry.mmr}<span> MMR</span></td>
            <td><small>Games</small>{entry.gamesPlayed}</td>
            <td><small>Win rate</small>{(entry.winRate * 100).toFixed(1)}%</td>
            <td><small>Best time</small>{entry.bestTimeMs == null ? '—' : formatMs(entry.bestTimeMs) + 's'}</td>
          </tr>)}</tbody>
        </table>)}
      </div>
      {pages > 1 && <nav className="pagination row" aria-label="Leaderboard pages">
        <button onClick={() => go(page - 1)} disabled={page === 1} className="btn btn-secondary" aria-label="Previous">
          <ChevronLeft size={18} /><span className="desktop-only">Previous</span>
        </button>
        <span className="muted text-sm">Page {page} of {pages}</span>
        <button onClick={() => go(page + 1)} disabled={page >= pages} className="btn btn-secondary" aria-label="Next">
          <span className="desktop-only">Next</span><ChevronRight size={18} />
        </button>
      </nav>}
    </main>
  </>;
}

