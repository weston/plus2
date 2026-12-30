'use client';

import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowRight, Ghost, RotateCcw, Search } from 'lucide-react';
import { INSPECTION_DURATION_MS } from '@plus2/shared';
import { useGhostRaceSocket, type GhostRaceState } from '@/hooks/useGhostRaceSocket';
import { RaceHeader, RaceNotice, RaceResult, Reconnecting, Scoreline, usePlayer } from '@/components/RaceUI';
import { formatMs, ResultAction, SolveBoard } from '@/components/PlayControls';
import { TwistyCube } from '@/components/TwistyCube';
import { ReportButton } from '@/components/ReportButton';

export default function GhostRacePage() {
  return <Suspense><GhostRace /></Suspense>;
}

function Replay({ race }: { race: GhostRaceState }) {
  const { ghostMoves, ghostInspectionStartAt, inspectionStartsAt } = race;
  const timeline = useMemo(() => {
    const absolute = ghostMoves.find(m => m.clientTs > 1e10)?.clientTs;
    const origin = ghostInspectionStartAt ? new Date(ghostInspectionStartAt).getTime() : 0;
    return ghostMoves.map((m, i) => {
      // Current snapshots are inspection-relative. Older recordings used
      // client wall time, relative client time or server wall time.
      const fallback = INSPECTION_DURATION_MS + i * 200;
      const at = m.tMs ?? (m.clientTs <= 1e10 ? m.clientTs :
        absolute && m.clientTs ? INSPECTION_DURATION_MS + m.clientTs - absolute :
          m.serverTs && origin ? m.serverTs - origin : fallback);
      return { move: m.move, at: Number.isFinite(at) ? Math.max(0, at) : fallback };
    });
  }, [ghostMoves, ghostInspectionStartAt]);
  const [moves, setMoves] = useState<string[]>([]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let index = 0;
    const tick = () => {
      const elapsed = Date.now() - inspectionStartsAt;
      const previous = index;
      while (index < timeline.length && timeline[index].at <= elapsed) index++;
      if (index !== previous) setMoves(timeline.slice(0, index).map(t => t.move));
      if (index < timeline.length) timer = setTimeout(tick, Math.max(5, timeline[index].at - elapsed));
    };
    tick();
    return () => clearTimeout(timer);
  }, [timeline, inspectionStartsAt]);
  return <div className="rival">
    <strong>{race.ghostUsername}</strong>
    <TwistyCube puzzleSize={race.puzzleSize} scramble={race.scramble} moves={moves}
      faceColors={race.ghostCubeColors} logoUrl={race.ghostCubeLogo} />
    <span className="muted text-xs">Ghost</span>
  </div>;
}

function GhostRace() {
  const query = useSearchParams();
  const opponent = query.get('opponent') || undefined;
  const auto = query.get('auto') === '1';
  const user = usePlayer();
  const race = useGhostRaceSocket();
  const requested = useRef(false);
  const { startRace, phase, connected, currentRound, totalRounds } = race;
  useEffect(() => {
    if (!user || !connected || phase !== 'idle' || requested.current || !auto || race.error) return;
    requested.current = true;
    startRace('3x3', opponent);
  }, [auto, opponent, user, connected, phase, startRace, race.error]);

  if (!user) return null;
  if (race.saveFailed) return <RaceNotice title="Saving your result" detail={race.error ?? undefined}>
    <button className="btn btn-primary" onClick={race.retryResult}>Retry save</button>
  </RaceNotice>;
  if (race.noGhosts) return <RaceNotice icon={<Search />} title="No opponent available"
    detail="No live player or unseen recording is available near your rating. Search again, or record five unrated solves for someone else to race.">
    <Link href="/dashboard?play=1" className="btn btn-primary btn-lg">Search again <ArrowRight size={18} /></Link>
    <Link href="/solo?auto=1" className="btn btn-secondary">Record five solves</Link>
    <Link href="/zen" className="btn btn-secondary">Practice instead</Link>
  </RaceNotice>;
  if (race.error) return <RaceNotice title="Race unavailable" detail={race.error}>
    <button className="btn btn-primary" onClick={() => connected ? startRace('3x3', opponent) : window.location.reload()}>
      <RotateCcw size={17} /> Try again
    </button>
    <Link className="btn btn-secondary" href="/dashboard?play=1">Find another opponent</Link>
  </RaceNotice>;
  if (phase === 'starting' || (auto && phase === 'idle')) {
    return <RaceNotice busy title={race.raceId ? 'Racing ' + race.ghostUsername : 'Looking for a ghost'}
      detail={race.raceId ? totalRounds + ' rounds · Most wins takes the race.' : 'Checking for a recording on scrambles you haven’t seen.'} />;
  }
  if (phase === 'idle') return <RaceNotice icon={<Ghost />} title="Race a ghost"
    detail="Play against another cuber’s recorded solves. Race every round on the same scrambles. The most round wins takes the race. Only your rating changes.">
    <button disabled={!connected} className="btn btn-primary btn-lg" onClick={() => startRace('3x3', opponent)}>
      {connected ? 'Find a ghost' : 'Connecting…'} <ArrowRight size={18} />
    </button>
    <Link className="btn btn-secondary" href="/solo">Record a ghost</Link>
  </RaceNotice>;
  if (phase === 'race_complete') {
    return <RaceResult outcome={race.outcome ?? 'draw'} rival={race.ghostUsername}
      score={race.userWins} otherScore={race.ghostWins} mode="Ranked ghost race"
      delta={race.mmrDelta} mmr={race.newMmr} league={race.newLeague} forfeit={race.abandoned}>
      {race.ghostUserId && race.ghostSessionId &&
        <ReportButton reportedUserId={race.ghostUserId} reportedUsername={race.ghostUsername}
          contextType="ghost" ghostSessionId={race.ghostSessionId} />}
    </RaceResult>;
  }

  const key = race.raceId + '-' + currentRound;
  return <main className="wrap race-page">
    <RaceHeader mode="Ghost race" round={currentRound} total={totalRounds} onLeave={race.abandonRace} />
    {race.connectionLost && <Reconnecting />}
    <Scoreline name="You" rival={race.ghostUsername} score={race.userWins} otherScore={race.ghostWins}
      subtitle="Most round wins" />
    {phase === 'round_complete' ? <section className="card focus-card mx-auto">
      <span className="overline muted">Round {currentRound} of {totalRounds}</span>
      <h1>{race.lastUserWonRound == null ? 'Round drawn' : race.lastUserWonRound ? 'Round won' : 'Round lost'}</h1>
      <div className="summary-times">
        <span><small>You</small>{formatMs(race.lastUserTime)}</span>
        <span><small>Ghost</small>{formatMs(race.lastGhostTime)}</span>
      </div>
      <div className="actions">
        {currentRound < totalRounds && connected ? <ResultAction label="Next round" onClick={race.skipToNextRound} />
          : <p role="status">{connected ? 'Saving your result…' : 'Reconnecting…'}</p>}
      </div>
      {!!race.ghostMoves.length && <details className="ghost-watch">
        <summary>Watch the recording</summary><Replay key={key} race={race} />
      </details>}
    </section> : <SolveBoard key={key} size={race.puzzleSize} scramble={race.scramble}
      onTurn={race.sendMove} inspectionAt={race.inspectionStartsAt} serverStart={race.solveStartsAt}
      onFinish={result => race.sendComplete(result.time == null, result.moves.length)}
      paused={!connected} opponent={<Replay key={key} race={race} />} />}
  </main>;
}
