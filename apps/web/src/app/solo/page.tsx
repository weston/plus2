'use client';

import { Suspense, useEffect, useRef } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowRight, CircleDot, Play, RotateCcw } from 'lucide-react';
import { useSoloSocket } from '@/hooks/useSoloSocket';
import { formatMs, ResultAction, SolveBoard } from '@/components/PlayControls';
import { RaceHeader, RaceNotice, Reconnecting, usePlayer } from '@/components/RaceUI';

export default function RecordingPage() {
  return <Suspense><Recording /></Suspense>;
}

function Recording() {
  const params = useSearchParams();
  const router = useRouter();
  const player = usePlayer();
  const solo = useSoloSocket();
  const auto = params.get('auto') === '1';
  const requested = useRef(false);
  const { phase, connected, currentRound, totalRounds, startSolo } = solo;
  useEffect(() => {
    if (!connected || !player || !auto || requested.current || phase !== 'idle' || solo.error) return;
    requested.current = true;
    startSolo('3x3');
  }, [auto, connected, phase, player, startSolo, solo.error]);

  if (!player) return null;
  if (solo.error) return <RaceNotice title="Recording unavailable" detail={solo.error}>
    <button className="btn btn-primary" onClick={() => connected ? startSolo('3x3') : window.location.reload()}>
      <RotateCcw size={17} /> Try again
    </button>
  </RaceNotice>;
  if (phase === 'session_complete') {
    const published = solo.solves.some(s => s.timeMs != null);
    return <RaceNotice title={published ? 'Recording complete' : 'Set complete'}
      icon={<CircleDot />} detail={published
        ? 'Other players can race these solves. Only their rating changes when they do.'
        : 'No timed solves this set. Record at least one finish to publish a ghost.'}>
      <div className="summary-times">
        {solo.solves.map(s => <span key={s.round}><small>#{s.round}</small>{formatMs(s.timeMs)}</span>)}
      </div>
      {solo.averageTime != null && <p className="status-note">Mean finish time <strong>{formatMs(solo.averageTime)}</strong></p>}
      <Link href="/dashboard?play=1" className="btn btn-primary btn-lg">Find a race <ArrowRight size={18} /></Link>
      <button className="btn btn-secondary" onClick={() => startSolo('3x3')}>Record another set</button>
    </RaceNotice>;
  }
  if (phase === 'starting' || (auto && phase === 'idle')) {
    return <RaceNotice busy title="Preparing your set" detail="Five unrated solves on new scrambles." />;
  }
  if (phase === 'idle') return <RaceNotice title="Record a ghost" icon={<CircleDot />}
    detail="Solve five scrambles at your pace. Others can race the recording. Recording and sharing never change your rating.">
    <button className="btn btn-primary btn-lg" disabled={!connected} onClick={() => startSolo('3x3')}>
      <Play size={18} /> {connected ? 'Start recording' : 'Connecting…'}
    </button>
    <Link href="/solo/race" className="btn btn-secondary">Race a ghost</Link>
  </RaceNotice>;

  return <main className="wrap race-page">
    <RaceHeader mode="Record a ghost" round={currentRound} total={totalRounds} ranked={false}
      onLeave={() => { solo.abandonSolo(); router.replace('/dashboard'); }} />
    {solo.connectionLost && <Reconnecting />}
    <div className="record-progress" aria-label={solo.solves.length + ' of ' + totalRounds + ' complete'}>
      {Array.from({ length: totalRounds }, (_, i) => {
        const attempt = solo.solves.find(s => s.round === i + 1);
        return <span key={i} className={attempt ? 'recorded' : i + 1 === currentRound ? 'current' : ''}>
          {attempt ? formatMs(attempt.timeMs) : '#' + (i + 1)}
        </span>;
      })}
    </div>
    {phase === 'round_complete' ? <section className="card focus-card mx-auto">
      <span className="overline muted">Solve {currentRound} of {totalRounds}</span>
      <h1 className="result-time">{formatMs(solo.lastSolveTime)}</h1>
      <p className="status-note">{solo.lastSolveTime == null ? 'Did not finish. This solve is excluded from the mean.' : 'Time recorded.'}</p>
      <div className="actions">{currentRound < totalRounds && connected ?
        <ResultAction onClick={solo.nextSolve} /> : <p role="status">{connected ? 'Saving your set…' : 'Reconnecting…'}</p>}</div>
    </section> : <SolveBoard key={solo.sessionId + '-' + currentRound} scramble={solo.scramble} size={solo.puzzleSize}
      inspectionAt={solo.inspectionStartsAt} serverStart={solo.solveStartsAt} onClockStart={solo.startClock}
      paused={!connected} onFinish={result => solo.sendComplete(result.moves, result.time == null, result.time ?? undefined)} />}
  </main>;
}
