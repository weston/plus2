'use client';

import Link from 'next/link';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ArrowRight, BookOpen, Check, Eye, EyeOff, Play, RotateCcw, Shuffle, Trash2, X } from 'lucide-react';
import { generateScramble } from '@plus2/shared';
import { SiteNav } from '@/components/SiteNav';
import { FinishIcon, formatMs, ResultAction, SolveBoard, type SolveResult } from '@/components/PlayControls';
import { TwistyCube } from '@/components/TwistyCube';
import { useCubePrefs } from '@/stores/cubePrefs';
import { useAuthStore } from '@/stores/auth';
import { GuidedSolve } from '@/components/GuidedSolve';

type Attempt = SolveResult & { id: number; scramble: string };

function average(attempts: Attempt[], n: number) {
  if (attempts.length < n) return '—';
  const middle = attempts.slice(-n).map(t => t.time ?? Infinity).sort((a,b) => a-b).slice(1,-1);
  const value = middle.reduce((s,t) => s + t, 0) / (n - 2);
  return Number.isFinite(value) ? formatMs(Math.round(value)) : 'DNF';
}

export default function ZenPage() {
  return <Suspense><Practice /></Suspense>;
}

function Practice() {
  const query = useSearchParams();
  const player = useAuthStore(s => s.user);
  const { colors, logo, speed } = useCubePrefs();
  const [lesson, setLesson] = useState(query.get('lesson') === '1');
  const [timer, setTimer] = useState(true);
  const [scramble, setScramble] = useState('');
  const [started, setStarted] = useState(0);
  const [times, setTimes] = useState<Attempt[]>([]);
  const [resultId, setResultId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const last = times.find(t => t.id === resultId);
  const sequence = useRef(0);
  const [ready, setReady] = useState(false);
  const valid = times.flatMap(t => t.time == null ? [] : [t.time]);

  useEffect(() => {
    setScramble(generateScramble('3x3'));
    try { setTimer(localStorage.getItem('plus2-zen-timer') !== 'off'); } catch {}
  }, []);

  const shuffle = () => {
    setError('');
    setStarted(0);
    setResultId(null);
    setScramble(generateScramble('3x3'));
  };

  function begin() {
    if (!scramble || started || (!last && !ready)) return;
    if (last) shuffle();
    setStarted(Date.now());
  }

  function complete(result: SolveResult) {
    const id = ++sequence.current;
    setTimes(rows => [...rows, { ...result, id, scramble }]);
    setResultId(id);
    setStarted(0);
  }

  function review(row: Attempt) {
    try {
      localStorage.setItem('plus2-review', JSON.stringify({
        puzzleSize: '3x3', scramble: row.scramble, moves: row.moves.map(m => m.move),
        timeMs: row.time, title: 'Practice solve',
      }));
      window.open('/review', '_blank', 'noopener');
    } catch { setError('Your browser needs local storage to open a replay.'); }
  }

  useEffect(() => {
    function press(event: KeyboardEvent) {
      if (lesson || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (event.code === 'Escape' && started) { event.preventDefault(); setStarted(0); }
      if (!started && event.code === 'Space') {
        if (event.target instanceof HTMLButtonElement && event.target.matches(':focus-visible')) return;
        event.preventDefault();
        begin();
      }
    }
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  });

  return <>
    <SiteNav />
    <main className={started ? "wrap page practice playing" : "wrap page practice"}>
      <div className="page-heading">
        <div className="row">
          <h1>Practice</h1><span className="tag muted">3×3 · Unrated</span>
        </div>
        <div className="row">
          {started ? <button className="text-link" onClick={() => setStarted(0)}><X size={16} /> Cancel solve</button>
            : <div className="segmented">
              <button onClick={() => setLesson(false)} aria-pressed={!lesson}>Free practice</button>
              <button onClick={() => setLesson(true)} aria-pressed={lesson}>Learn controls</button>
            </div>}
          {!lesson && <button className="icon-btn" title={timer ? 'Hide timer' : 'Show timer'} aria-label={timer ? 'Hide timer' : 'Show timer'}
            onClick={() => {
              try { localStorage.setItem('plus2-zen-timer', timer ? 'off' : 'on'); } catch {}
              setTimer(!timer);
            }}>{timer ? <Eye size={19} /> : <EyeOff size={19} />}</button>}
        </div>
      </div>
      {lesson ? <GuidedSolve onPractice={() => setLesson(false)} /> : <>
        {!!started ? <SolveBoard key={started} size="3x3" scramble={scramble} inspectionAt={started}
          timer={timer} onFinish={complete} /> : last ? (
          <section className="practice-result card">
            <div className="stack items-center">
              <FinishIcon good={last.time != null} />
              <div>
                <span className="muted overline">{last.time == null ? 'Did not finish' : 'Solve complete'}</span>
                <h2 className="result-time">{formatMs(last.time)}</h2>
                <p className="status-note">{last.turns} turns{last.time && last.time > 0 ? ' · ' + (1000*last.turns/last.time).toFixed(1) + ' turns per second' : ''}</p>
              </div>
              <div className="row flex-wrap justify-center">
                <ResultAction onClick={begin} />
                <button className="btn btn-secondary" onClick={() => review(last)}>Review</button>
              </div>
              <div className="row">
                {last.time != null && <button className="text-link"
                  onClick={() => setTimes(rows => rows.map(row => row.id === last.id ? {...row,time:null} : row))}>Mark DNF</button>}
                <button className="text-link" onClick={() => {
                  setTimes(rows => rows.filter(row => row.id !== last.id));
                  shuffle();
                }}><Trash2 size={14} />Delete</button>
              </div>
              {error && <p role="alert" className="danger">{error}</p>}
            </div>
            <div>
              <TwistyCube puzzleSize="3x3" scramble={last.scramble} moves={last.moves.map(m => m.move)}
                faceColors={colors} logoUrl={logo} className="clean-cube practice-cube" draggable />
              <p className="scramble-text">{last.scramble}</p>
            </div>
          </section>
        ) : (
          <section className="practice-start board-surface">
            <div className="practice-prompt">
              <span className="overline accent">Free practice</span>
              <h2>Ready to solve?</h2>
              <p>Inspect the scramble for up to 15 seconds. Your first face turn starts the timer. Solve the cube to stop it.</p>
              <button className="btn btn-primary btn-lg" onClick={begin} disabled={!ready || !scramble}>
                <Play size={18} fill="currentColor" /> Start solve <kbd className="desktop-only">Space</kbd>
              </button>
              <button className="text-link" onClick={() => setLesson(true)}><BookOpen size={16} /> Learn in three turns</button>
            </div>
            <div>
              <TwistyCube puzzleSize="3x3" faceColors={colors} logoUrl={logo} onReadyChange={setReady}
                animationSpeed={speed} className="clean-cube practice-cube" draggable />
              <div className="row">
                <span className="scramble-text">{scramble}</span>
                <button onClick={shuffle} className="icon-btn" aria-label="New scramble" title="New scramble"><Shuffle size={18} /></button>
              </div>
            </div>
          </section>
        )}
        <section className="session-stats">
          <div><span>Solves</span><strong>{times.length}</strong></div>
          <div><span>Best</span><strong className="success">{valid.length ? formatMs(Math.min(...valid)) : '—'}</strong></div>
          <div><span title="Trimmed average of five">Ao5</span><strong>{average(times,5)}</strong></div>
          <div><span title="Trimmed average of twelve">Ao12</span><strong>{average(times,12)}</strong></div>
        </section>
        {!started && <div className="spread flex-wrap">
          <p className="status-note">Times stay in this practice session.</p>
          <Link className="text-link accent" href={player ? '/dashboard' : '/login'}>{player ? 'Go to Play' : 'Sign in to race'} <ArrowRight size={15} /></Link>
        </div>}
        {!!times.length && !started && <>
          <div className="spread mt-5">
            <h2>Session times</h2>
            <button className="text-link" onClick={() => {
              if (!confirm('Clear all practice times in this session?')) return;
              setTimes([]); shuffle();
            }}><RotateCcw size={15} /> Clear all</button>
          </div>
          <div className="times-list">
            {[...times].reverse().map((t,i) => (
              <div key={t.id} className="spread">
                <div className="row"><span className="muted">#{times.length - i}</span>
                  <strong className="digits">{formatMs(t.time)}</strong>
                  {t.time != null && t.time === Math.min(...valid) && <Check size={15} className="success" />}
                </div>
                <span className="muted">{t.turns} turns</span>
                <button className="text-link" onClick={() => review(t)}>Replay <ArrowRight size={14} /></button>
              </div>
            ))}
          </div>
        </>}
      </>}
    </main>
  </>;
}
