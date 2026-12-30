'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { ArrowRight, Trophy } from 'lucide-react';
import type { PuzzleSize, LeagueTier } from '@plus2/shared';
import { matchesApi, type MatchDetail, type MatchSolve } from '@/lib/api';
import { useResource, SectionError } from '@/hooks/useResource';
import { useAuthStore } from '@/stores/auth';
import { SiteNav } from '@/components/SiteNav';
import { LeagueBadge } from '@/components/LeagueBadge';
import { TwistyCube } from '@/components/TwistyCube';
import { formatMs } from '@/components/PlayControls';
import { ReplayControls, useReplay } from '@/components/ReplayControls';

type Move = MatchSolve['p1Moves'][number] & { tMs?: number };

// Both players share one playhead. Current entries carry epoch clientTs.
// Older replays may only have solve-relative offsets, or no clock at all.
function mergeMoves(round: MatchSolve) {
  const firstTime = (moves: Move[]) => moves.find(m => m.clientTs > 1e10)?.clientTs ?? Infinity;
  const origin = Math.min(firstTime(round.p1Moves),firstTime(round.p2Moves));
  function track(moves: Move[], player: 1 | 2) {
    const start = firstTime(moves);
    const offset = Number.isFinite(start) ? start - origin : 0;
    let last = 0;
    return moves.map((m,i) => {
      const ms = m.clientTs > 1e10 ? m.clientTs - origin :
        offset + (m.tMs ?? m.clientTs ?? i * 500);
      // Inspection rotations and legacy timestamps can otherwise sort a
      // player's cube out of order. Preserve the order in the recording.
      last = Math.max(last, Number.isFinite(ms) ? ms : 0);
      return { player, ms: last, move: m.move };
    });
  }
  return [...track(round.p1Moves,1), ...track(round.p2Moves,2)].sort((a,b) => a.ms - b.ms);
}

function result(ms: number | null, status: string) {
  if (ms != null) return formatMs(ms);
  return status === 'dnf' ? 'DNF' : '—';
}

function RoundReplay({ match, round }: { match: MatchDetail; round: MatchSolve }) {
  const events = useMemo(() => mergeMoves(round), [round]);
  const replay = useReplay(events.map(event => event.ms));
  const prefix = events.slice(0,replay.index);
  return <section className="card replay-main">
    <div className="paired-cubes">
      {([1,2] as const).map(n => {
        const player = match[`player${n}`];
        const moves = prefix.filter(event => event.player === n).map(event => event.move);
        const list = round[`p${n}Moves`];
        return <div key={n}>
          <div className="replay-name">
            <Link href={'/profile/' + encodeURIComponent(player.username)}>{player.username}</Link>
            <LeagueBadge size="sm" league={player.league as LeagueTier} />
          </div>
          <TwistyCube puzzleSize={match.puzzleSize as PuzzleSize} scramble={round.scramble}
            faceColors={player.cubeColors} logoUrl={player.cubeLogo} moves={moves}
            animationSpeed={6} draggable className="replay-cube clean-cube" />
          <div className="replay-player-footer">
            <strong className={round[`p${n}IsWinner`] ? 'success' : ''}>
              {result(round[`p${n}TimeMs`],round[`p${n}Status`])}
            </strong>
            <span className="muted digits">{moves.length} / {list.length} moves</span>
          </div>
          <div className="move-log" aria-label={player.username + ' moves'}>
            {list.map((m,i) => <span key={i} className={i < moves.length ? 'done' : ''} aria-current={i + 1 === moves.length}>{m.move} </span>)}
          </div>
        </div>;
      })}
    </div>
    <ReplayControls state={replay} />
    <p className="replay-scramble"><span className="overline">Scramble </span>{round.scramble}</p>
  </section>;
}

function MatchReplay({ match }: { match: MatchDetail }) {
  const [selected, setSelected] = useState(0);
  const user = useAuthStore(s => s.user);
  const round = match.solves[selected];
  const winner = [match.player1,match.player2].find(p => p.id === match.winnerId);
  const label = match.status === 'forfeited' ? 'Forfeit' : match.status === 'completed' ? 'Final' :
    match.status === 'in_progress' ? 'In progress' : 'Unfinished';
  return <>
    <div className="page-heading">
      <div><h1>Match replay</h1>
        <p>{match.puzzleSize} · {new Date(match.createdAt).toLocaleDateString()} · {label}</p>
      </div>
      <Link href={user ? '/dashboard' : '/zen'} className="text-link">{user ? 'Back to Play' : 'Try a solve'} <ArrowRight size={15} /></Link>
    </div>
    <div className="scoreline">
      <strong>{match.player1.username}</strong>
      <div>
        <span className="number">{match.player1Score} <small>–</small> {match.player2Score}</span>
        <span>Rounds won</span>
      </div>
      <strong>{match.player2.username}</strong>
    </div>
    {winner && <p className="row justify-center replay-winner"><Trophy size={17} />{winner.username} won{match.status === 'forfeited' ? ' by forfeit' : ''}</p>}
    {round ? <>
      <div className="round-options" aria-label="Select a round">
        {match.solves.map((r,i) => <button key={r.id} aria-pressed={selected === i} onClick={() => setSelected(i)}>
          Round {r.roundNumber}
          <span className="digits">
            <span className={r.p1IsWinner ? 'success' : ''}>{result(r.p1TimeMs,r.p1Status)}</span> · <span className={r.p2IsWinner ? 'success' : ''}>{result(r.p2TimeMs,r.p2Status)}</span>
          </span>
        </button>)}
      </div>
      <RoundReplay key={round.id} round={round} match={match} />
    </> : <p className="empty-note">This match ended before any rounds were recorded.</p>}
  </>;
}

export default function ReplayPage() {
  const { id } = useParams<{id: string}>();
  const match = useResource(id, () => matchesApi.getMatch(id));
  return <>
    <SiteNav />
    <main className="wrap page replay-page">
      {match.failed ? <SectionError label="this replay" retry={match.retry} /> : match.data ?
        <MatchReplay key={id} match={match.data} /> : <p role="status">Loading replay…</p>}
    </main>
  </>;
}
