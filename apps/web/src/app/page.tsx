'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ArrowUpRight, Check, ChevronRight, Keyboard, Pause, Play, RotateCcw, Smartphone, Swords, Timer, Trophy } from 'lucide-react';
import { RANKED_HUMAN_WAIT_MS, WINS_NEEDED } from '@plus2/shared';
import { leaderboardApi } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import { TwistyCube } from '@/components/TwistyCube';
import { Brand, SiteNav } from '@/components/SiteNav';
import { formatMs } from '@/components/PlayControls';
import { useResource } from '@/hooks/useResource';

type Showcase = NonNullable<Awaited<ReturnType<typeof leaderboardApi.getShowcase>>>;

// A finite reversible sequence when there are no published solves yet.
const demo = {
  scramble: "R U F' D L2 B R' U2",
  moves: ['U2', 'R', "B'", 'L2', "D'", 'F', "U'", "R'"].map((move, i) => ({move, tMs: 680 * i})),
};

function ShowcaseCube() {
  const [recording, setRecording] = useState<Showcase | null>(null);
  const [round, setRound] = useState(0);
  const [index, setIndex] = useState(0);
  const [ready, setReady] = useState(false);
  const [paused, setPaused] = useState(true);
  const [hidden, setHidden] = useState(false);
  const sequence = recording ?? demo;
  const finished = index === sequence.moves.length;

  useEffect(() => {
    setPaused(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const check = () => setHidden(document.hidden);
    check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);

  useEffect(() => {
    let current = true;
    void leaderboardApi.getShowcase().then(solve => {
      if (current && solve && solve.moves?.length >= 4) {
        setIndex(0);
        setRecording(solve);
      }
    }).catch(() => {});
    return () => { current = false; };
  }, [round]);

  useEffect(() => {
    if (!ready || hidden || paused) return;
    if (finished) {
      const timer = setTimeout(() => {
        setIndex(0);
        if (recording) setRound(n => n + 1);
      }, 3300);
      return () => clearTimeout(timer);
    }
    const delay = index ? sequence.moves[index].tMs - sequence.moves[index-1].tMs : 1050;
    const timer = setTimeout(() => setIndex(index + 1), Math.max(35, Math.min(delay, 1800)));
    return () => clearTimeout(timer);
  }, [sequence, recording, index, paused, ready, hidden, finished]);

  return <figure className="showcase">
    <div className="hero-visual">
      <svg viewBox="0 0 560 440" className="orbit" fill="none" aria-hidden="true">
        <g transform="rotate(-24 280 220)">
          <ellipse cx="280" cy="220" rx="275" ry="137" stroke="currentColor" opacity=".24" />
          <ellipse cx="280" cy="220" rx="292" ry="155" stroke="currentColor" strokeDasharray="3 9" opacity=".35" />
          <path d="M8 200q4-23 31-49m491 126q-12 17-41 30" stroke="currentColor" strokeLinecap="round" strokeWidth="4" />
          <circle cx="520" cy="153" r="5" fill="currentColor" />
          <circle cx="44" cy="289" r="5" fill="#8296fc" />
        </g>
        <path fill="currentColor" d="M128 53q1 16 16 17-15 1-16 17-1-16-16-17 15-1 16-17Zm290 302q2 19 19 21-17 2-19 21-2-19-19-21 17-2 19-21Z" />
        <path stroke="#abb4ff" strokeWidth="3" d="M439 68v16m-8-8h16M136 348v17m-8-8h16" />
      </svg>
      <TwistyCube key={sequence.scramble} puzzleSize="3x3" scramble={sequence.scramble}
        moves={sequence.moves.slice(0,index).map(m => m.move)} onReadyChange={setReady} draggable
        className="hero-cube" animationSpeed={recording ? 5 : 2} />
    </div>
    <figcaption>
      <button className="icon-btn" aria-label={paused ? 'Play demonstration' : 'Pause demonstration'}
        onClick={() => setPaused(p => !p)}>{paused ? <Play size={17} fill="currentColor" /> : <Pause size={17} />}</button>
      <div className="showcase-info">
        {recording ? <><span className="truncate">{recording.username} · Replay</span>
          <strong className="digits">{formatMs(recording.timeMs)}s</strong></> :
          <><span>3×3 demo</span><strong className="row">{finished ? <><Check size={14} /> Solved</> :
            index ? 'Turn ' + sequence.moves[index-1]?.move : 'Inspect'}</strong></>}
        <div className="showcase-track"><div style={{ width: (100 * index / sequence.moves.length) + '%' }} /></div>
      </div>
      <button className="icon-btn" aria-label="Restart demonstration" onClick={() => { setIndex(0); setPaused(false); }}>
        <RotateCcw size={17} />
      </button>
    </figcaption>
  </figure>;
}

const steps = [
  { Icon: Swords, title: 'Find a rival', description: 'Challenge a friend or search for a player near your rating.' },
  { Icon: Timer, title: 'Win the solve', description: 'Inspect for up to 15 seconds. Turn a face to start. The faster solve takes the round.' },
  { Icon: Trophy, title: 'Take the match', description: 'Win ' + WINS_NEEDED + ' rounds, see your rating change, then rematch or find a new rival.' },
];

export default function HomePage() {
  const { _hasHydrated, user } = useAuthStore();
  const player = _hasHydrated && user;
  const count = useResource('players', () => leaderboardApi.getGlobal(1,1)).data?.total;
  return <>
    <SiteNav />
    <main className="wrap home">
      <section className="home-hero">
        <div className="hero-copy">
          <div className="row overline accent"><span className="fast-mark" /> Virtual speedcubing</div>
          <h1>One scramble.<br /><span>Two cubers.</span></h1>
          <p>Race a live opponent on a virtual 3×3. The faster solve wins the round. First to three takes the match.</p>
          <div className="row hero-actions">
            <Link className="btn btn-primary btn-lg" href={player ? '/dashboard' : '/zen?lesson=1'}>
              {player ? 'Go to Play' : 'Try three turns'} <ArrowRight size={19} />
            </Link>
            <Link className="btn btn-secondary btn-lg" href={player ? '/zen' : '/login'}>
              {player ? 'Practice' : 'Sign in to race'}
            </Link>
          </div>
          <div className="row hero-note"><Keyboard size={17} /><Smartphone size={15} />
            <span>Keyboard or touch · No physical cube needed</span>
          </div>
        </div>
        <ShowcaseCube />
      </section>
      <section className="how-to-play">
        <div className="spread">
          <h2>How to race</h2>
          <Link className="text-link" href="/zen?lesson=1">Learn the controls <ChevronRight size={15} /></Link>
        </div>
        <ol className="race-steps">
          {steps.map(({ Icon, title, description }, i) => <li key={title}>
            <div className="spread"><Icon size={26} strokeWidth={1.8} /><span className="overline">0{i+1}</span></div>
            <h3>{title}</h3>
            <p>{description}</p>
          </li>)}
        </ol>
        <p className="home-note">No live player after {RANKED_HUMAN_WAIT_MS / 1000} seconds? We’ll look for a recorded opponent.
          In a ghost race, play every scramble. Whoever wins more rounds wins the race.</p>
      </section>
      <div className="spread home-ranks">
        <div className="row"><Trophy size={22} /><strong>{count ? count.toLocaleString() + (count === 1 ? ' ranked cuber' : ' ranked cubers') : 'Ranked races'}</strong></div>
        <Link href="/leaderboard" className="text-link">Leaderboard <ArrowUpRight size={16} /></Link>
      </div>
    </main>
    <footer className="wrap site-foot spread"><Brand /><div className="row">
      <Link href="/zen">Practice</Link><Link href={player ? '/dashboard' : '/login'}>{player ? 'Play' : 'Sign in'}</Link>
    </div></footer>
  </>;
}
