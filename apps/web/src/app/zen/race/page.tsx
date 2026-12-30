'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowLeft, ArrowRight, Bot, Flag, RotateCcw, Trophy, X } from 'lucide-react';
import { generateScramble, WINS_NEEDED } from '@plus2/shared';
import { SolveBoard, formatMs, type SolveResult } from '@/components/PlayControls';
import { Scoreline } from '@/components/RaceUI';
import { PracticeReview } from '@/components/ReplayControls';
import { TwistyCube } from '@/components/TwistyCube';
import { useAuthStore } from '@/stores/auth';
import { useCubePrefs } from '@/stores/cubePrefs';

type Round = { scramble: string; start: number };

function newRound(): Round {
  return {scramble: generateScramble('3x3').split(' ').slice(0, 4).join(' '), start: Date.now()};
}

// This entire match is local, including the rival. No account, matchmaking,
// rating updates, or stored recordings are involved.
export default function PracticeRacePage() {
  const player = useAuthStore(s => s.user);
  const {colors, logo} = useCubePrefs();
  const [ready, setReady] = useState(false);
  const [target, setTarget] = useState(6000);
  const [hints, setHints] = useState(true);
  const [round, setRound] = useState<Round | null>(null);
  const [results, setResults] = useState<SolveResult[]>([]);
  const [review, setReview] = useState(false);
  const [playing, setPlaying] = useState(false);
  const last = results[results.length - 1];
  const wins = results.filter(r => r.time != null && r.time < target).length;
  const losses = results.filter(r => r.time == null || r.time > target).length;
  const complete = Math.max(wins, losses) >= WINS_NEEDED;
  const back = player ? '/dashboard' : '/zen';
  const backText = player ? 'Back to Play' : 'Free practice';

  const next = () => {
    if (complete) setResults([]);
    setRound(newRound());
    setPlaying(true);
  };
  const setup = () => {
    setPlaying(false);
    setReview(false);
    setReady(false);
    setResults([]);
    setRound(null);
  };

  if (!round) return <main className="wrap center-screen">
    <section className="card focus-card bot-setup">
      <span className="overline row justify-center accent"><Bot size={17} /> Unrated · 3×3</span>
      <h1>Race the bot</h1>
      <TwistyCube puzzleSize="3x3" faceColors={colors} logoUrl={logo} scramble="R U' F2 B"
        className="bot-preview clean-cube" onReadyChange={setReady} draggable />
      <p className="status-note">Undo a four-turn scramble faster than the bot. Win {WINS_NEEDED} rounds to take the race.</p>
      <fieldset>
        <legend>Bot finish time</legend>
        <div className="segmented">
          {[10000, 6000, 3000].map(ms => <button key={ms} aria-pressed={target === ms} onClick={() => setTarget(ms)}>
            {ms / 1000} seconds
          </button>)}
        </div>
      </fieldset>
      <label className="row justify-center"><input type="checkbox" checked={hints}
        onChange={e => setHints(e.target.checked)} /> Highlight the next turn</label>
      <div className="actions">
        <button className="btn btn-primary btn-lg" disabled={!ready} onClick={next}>
          Start practice race <ArrowRight size={18} />
        </button>
        <Link className="text-link" href={back}><ArrowLeft size={16} /> {backText}</Link>
      </div>
    </section>
  </main>;

  const score = <Scoreline name="You" rival="Bot" score={wins} otherScore={losses}
    subtitle={complete ? 'Rounds won' : 'First to ' + WINS_NEEDED} />;

  if (playing) return <main className="wrap race-page">
    <div className="race-head spread">
      <div><strong>Practice race</strong><small>Unrated · 3×3</small></div>
      <span className="digits">Round {results.length + 1}</span>
      <button className="text-link" onClick={setup}><X size={16}/> End race</button>
    </div>
    {score}
    <SolveBoard size="3x3" scramble={round.scramble} inspectionAt={round.start} bot={{target, hints}}
      onFinish={attempt => {
        setResults(previous => [...previous, attempt]);
        setPlaying(false);
      }} />
  </main>;

  const won = complete ? wins > losses : last.time != null && last.time < target;
  return <main className="wrap center-screen">
    <section className="card focus-card race-result">
      <div className="focus-symbol mb-5">{won ? <Trophy /> : <Flag />}</div>
      <span className="overline muted">Practice race · Unrated</span>
      <h1>{complete ? won ? 'You beat the bot!' : 'The bot wins' :
        last.time === target ? 'Round drawn' : won ? 'Round won' : 'Round lost'}</h1>
      {score}
      <div className="summary-times">
        <span><small>Your last solve</small>{formatMs(last.time)}</span>
        <span><small>Bot</small>{formatMs(target)}</span>
      </div>
      {last.time == null && <p className="status-note">The bot finished first. Try a slower pace or turn on hints.</p>}
      <div className="actions">
        <button className="btn btn-primary btn-lg" onClick={next}>
          {complete ? 'Race again' : 'Next round'} <ArrowRight size={18} />
        </button>
        {complete && <Link className="btn btn-secondary" href={player ? '/dashboard?play=1' : '/login'}>
          {player ? 'Find a ranked race' : 'Sign in to race other players'}
        </Link>}
        {!!last.moves.length && <button className="text-link" onClick={() => setReview(true)}>Review last solve</button>}
        <button className="text-link" onClick={setup}><RotateCcw size={15} /> Change pace or hints</button>
        <Link className="text-link" href={back}><ArrowLeft size={15} /> {backText}</Link>
      </div>
      {review && <PracticeReview attempt={{...last, scramble: round.scramble}} onClose={() => setReview(false)} />}
    </section>
  </main>;
}
