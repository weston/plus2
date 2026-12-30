'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Film, RotateCcw, WifiOff } from 'lucide-react';
import { useSocket } from '@/hooks/useSocket';
import { useGameStore } from '@/stores/game';
import { Clock, formatMs, SolveBoard } from '@/components/PlayControls';
import { RaceHeader, RaceNotice, RaceResult, Reconnecting, Scoreline, usePlayer } from '@/components/RaceUI';
import { PlayerChat } from '@/components/PlayerChat';
import { TwistyCube } from '@/components/TwistyCube';
import { ReportButton } from '@/components/ReportButton';
import { LeagueBadge } from '@/components/LeagueBadge';
import { CountryFlag } from '@/components/CountryFlag';
import { WINS_NEEDED } from '@plus2/shared';

function Rival() {
  const { opponent, opponentDone, opponentTime, opponentMoves, opponentAway, opponentSolveStartServerMs,
    serverOffsetMs, puzzleSize, scramble } = useGameStore();
  if (!opponent) return null;
  return <div className="rival">
    <strong>{opponent.username}</strong>
    <TwistyCube puzzleSize={puzzleSize} scramble={scramble} moves={opponentMoves}
      faceColors={opponent.cubeColors} logoUrl={opponent.cubeLogo} />
    <span className="muted digits text-sm">{opponentDone ? formatMs(opponentTime) : opponentAway ? 'Offline' :
      opponentSolveStartServerMs ? <Clock start={opponentSolveStartServerMs - serverOffsetMs} /> : 'Inspecting'}</span>
  </div>;
}

function RoundSummary() {
  const { currentRound, roundWinner, myTime, opponentTime, opponent } = useGameStore();
  const [seconds, setSeconds] = useState(3);
  useEffect(() => {
    const timer = setInterval(() => setSeconds(s => Math.max(0, s - 1)), 1000);
    return () => clearInterval(timer);
  }, []);
  return <section className="card focus-card mx-auto" role="status">
    <span className="overline muted">Round {currentRound}</span>
    <h1>{roundWinner === 'you' ? 'Round won' : roundWinner === 'opponent' ? 'Round lost' : 'Round drawn'}</h1>
    <div className="summary-times">
      <span><small>You</small>{formatMs(myTime)}</span>
      <span><small>{opponent?.username}</small>{formatMs(opponentTime)}</span>
    </div>
    <p className="status-note">{seconds ? 'Next round in ' + seconds + 's' : 'Starting the next round…'}</p>
  </section>;
}

export default function MatchPage() {
  const user = usePlayer();
  const game = useGameStore();
  const { phase, opponent, matchId, currentRound, myScore, opponentScore, rematch } = game;
  const { sendMove, sendSolveComplete, sendRematch, cancelRematch, sendMatchRejoin, sendMatchLeave, sendResign } = useSocket();
  const mounted = useRef(false);
  const userId = user?.id;
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    if (!userId) return;
    mounted.current = true;
    const state = useGameStore.getState();
    if (!state.matchId) {
      useGameStore.setState({ unavailable: false });
      sendMatchRejoin();
    }
    const timer = setTimeout(() => setExpired(true), 10000);
    return () => {
      clearTimeout(timer);
      mounted.current = false;
      // A Strict Mode effect re-mount is not a player leaving the match.
      queueMicrotask(() => {
        if (mounted.current) return;
        const current = useGameStore.getState();
        if (current.phase === 'match_complete') cancelRematch();
        else if (current.matchId) sendMatchLeave();
        if (current.matchId || current.unavailable) current.reset();
      });
    };
  }, [userId, sendMatchRejoin, sendMatchLeave, cancelRematch]);

  if (game.unavailable || (expired && !opponent)) return <RaceNotice title="No active race here"
    detail={game.lobbyError || "This race may have ended or moved to another tab."}>
    <Link href="/dashboard?play=1" className="btn btn-primary">Find a race <ArrowRight size={17} /></Link>
  </RaceNotice>;
  if (!user || !opponent || !matchId) return <RaceNotice title="Checking for a race…" busy />;

  if (phase === 'match_complete') {
    const waiting = rematch === 'waiting';
    return <RaceResult outcome={game.matchWinner === 'you' ? 'win' : 'loss'} rival={opponent.username} mode="Live race"
      score={myScore} otherScore={opponentScore} delta={game.mmrDelta} mmr={game.newMmr} league={game.newLeague}
      forfeit={game.forfeited} actions={<>
        {rematch === 'closed' ? <p role="status" className="muted">{game.lobbyError || 'Rematch closed.'}</p> :
          waiting ? <>
            <p role="status">Waiting for {opponent.username}…</p>
            <button className="btn btn-secondary" onClick={cancelRematch}>Cancel rematch</button>
          </> : <button className="btn btn-primary btn-lg" onClick={sendRematch} disabled={game.disconnected}>
            <RotateCcw size={18} /> {rematch === 'invited' ? 'Accept rematch' : 'Rematch'}
          </button>}
        <Link href="/dashboard?play=1" className={rematch === 'closed' ? 'btn btn-primary' : 'btn btn-secondary'}>
          New opponent <ArrowRight size={17} />
        </Link>
      </>}>
      {!game.forfeited && <Link className="text-link" href={'/match/' + matchId + '/replay'}><Film size={17} /> Watch replay</Link>}
      <ReportButton reportedUserId={opponent.id} reportedUsername={opponent.username} contextType="match" matchId={matchId} />
    </RaceResult>;
  }

  const name = opponent.username;
  return <main className="wrap race-page">
    <RaceHeader mode="Live race" round={currentRound || 1} onLeave={sendResign} />
    {game.disconnected ? <Reconnecting /> : game.opponentAway && <div className="connection-warning" role="status">
      <WifiOff size={16} /> {name} disconnected. Waiting for them to return…
    </div>}
    <Scoreline score={myScore} otherScore={opponentScore} name="You" rival={name} subtitle={'First to ' + WINS_NEEDED} />
    {phase === 'matched' ? <section className="card focus-card mx-auto">
      <span className="overline muted">Opponent found</span>
      <h1>{name}</h1>
      <div className="row justify-center mt-3">
        {opponent.country && <CountryFlag country={opponent.country} />}
        <LeagueBadge league={opponent.league} size="sm" /> {opponent.mmr} MMR
      </div>
      <p className="status-note">Get ready for inspection…</p>
    </section> : phase === 'round_complete' ? <RoundSummary key={currentRound} /> :
      phase === 'waiting_opponent' ? <section className="card focus-card mx-auto">
        <span className="overline muted">Your time</span>
        <h1>{formatMs(game.myTime)}</h1>
        <p className="status-note" role="status">{game.opponentDone ? 'Scoring the round…' : 'Waiting for ' + name + '…'}</p>
        <Rival />
      </section> :
      <SolveBoard key={game.roundRevision} size={game.puzzleSize} scramble={game.scramble} initialMoves={game.myMoves}
        inspectionAt={game.inspectionStartsAt} serverStart={game.solveStartsAt}
        paused={game.disconnected} opponent={<Rival />}
        onClockStart={() => {
          const now = Date.now();
          game.setMySolveStart(now + game.serverOffsetMs, performance.now());
          game.startSolve(now);
        }}
        onTurn={(seq, move) => { game.addMyMove(move); sendMove(seq, move); }}
        onFinish={result => {
          const latest = useGameStore.getState();
          if (latest.solveId !== game.solveId || !['inspecting', 'solving'].includes(latest.phase)) return;
          game.trimMyMoves(result.moves.length);
          game.setSolveComplete(result.time);
          sendSolveComplete(result.time, result.moves.length);
        }} />}
    <PlayerChat match key={matchId} />
  </main>;
}

