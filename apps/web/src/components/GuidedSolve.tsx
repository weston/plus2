'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { ArrowRight, Check, RotateCcw, Undo2 } from 'lucide-react';
import { TwistyCube, type TwistyCubeHandle } from './TwistyCube';
import { shortKey } from './PlayControls';
import { useKeybindings } from '@/hooks/useKeybindings';
import { useCubePrefs } from '@/stores/cubePrefs';

const steps = [
  { move: 'R', label: 'Right', hint: 'Turn the right face clockwise.' },
  { move: 'U', label: 'Top', hint: 'Turn the top face clockwise.' },
  { move: 'F', label: 'Front', hint: 'Turn the front face clockwise.' },
];

export function GuidedSolve({ onPractice }: { onPractice: () => void }) {
  const prefs = useCubePrefs();
  const cube = useRef<TwistyCubeHandle>(null);
  const [moves,setMoves] = useState<string[]>([]);
  const [ready,setReady] = useState(false);
  const [done,setDone] = useState(false);
  const [wrong,setWrong] = useState(false);
  const [version,setVersion] = useState(0);
  const active = steps[moves.length];
  const play = (token: string) => {
    if (!ready || !active || done || !cube.current?.isReady()) return;
    if (active.move !== token) { setWrong(true); return; }
    setWrong(false);
    cube.current.applyMove(token);
    setMoves(prev => [...prev, token]);
  };
  const { bindings } = useKeybindings({ enabled: !done && ready, onMove: play });
  const restart = () => {
    setWrong(false); setDone(false); setReady(false); setMoves([]); setVersion(n => n + 1);
  };

  return <section className="practice-start board-surface">
    <div className="practice-prompt">
      <span className="overline accent">{done ? 'Solved' : 'Three-turn warm-up'}</span>
      <h2>{done ? 'That’s a solve.' : 'Try three turns.'}</h2>
      {done ? <>
        <p>All six faces match. Now race a bot on short scrambles, or try a full cube at your own pace.</p>
        <Link href="/zen/race" className="btn btn-primary btn-lg">Race the bot <ArrowRight size={18} /></Link>
        <button className="btn btn-secondary" onClick={onPractice}>Free practice</button>
        <button className="text-link" onClick={restart}><RotateCcw size={16} /> Do it again</button>
      </> : <>
        <p>Tap the highlighted turn or press its key. Clockwise means as you look directly at that face.</p>
        <div className="row guided-steps">
          {steps.map((step,i) => <button key={step.move} aria-label={'Turn ' + step.move}
            className={i < moves.length ? 'passed' : i === moves.length ? 'highlight' : ''}
            onClick={() => play(step.move)} disabled={!ready || i !== moves.length}>
            <strong>{i < moves.length ? <Check size={23} /> : step.move}</strong>
            <span>{step.label}</span><kbd>{shortKey(bindings, step.move)}</kbd>
          </button>)}
        </div>
        <p role="status">{wrong ? 'Try ' + active?.move + ' next.' : active?.hint ?? 'Finishing…'}</p>
        <button className="text-link" onClick={restart}><Undo2 size={15} /> Start over</button>
      </>}
    </div>
    <TwistyCube key={version} ref={cube} puzzleSize="3x3" scramble="F' U' R'" moves={moves} faceColors={prefs.colors}
      logoUrl={prefs.logo} animationSpeed={prefs.speed} className="clean-cube practice-cube"
      onReadyChange={setReady} onSolved={() => setDone(true)} />
  </section>;
}
