'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, SkipBack, SkipForward, X } from 'lucide-react';
import { TwistyCube } from './TwistyCube';
import { formatMs, type SolveResult } from './PlayControls';
import { useCubePrefs } from '@/stores/cubePrefs';
import type { PuzzleSize } from '@plus2/shared';

export function useReplay(timeline: number[]) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const elapsed = useRef(0);
  const current = useRef({ index, timeline });
  current.current = { index, timeline };
  const total = timeline.length;
  const seek = (target: number) => {
    const next = Math.max(0, Math.min(total, target));
    setPlaying(false);
    setIndex(next);
    elapsed.current = next ? timeline[next - 1] : 0;
  };
  const toggle = () => {
    if (!total) return;
    if (index >= total) seek(0);
    setPlaying(!playing);
  };

  useEffect(() => {
    if (!playing) return;
    let cursor = current.current.index;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      elapsed.current += (now - last) * speed;
      last = now;
      const previous = cursor;
      while (cursor < total && current.current.timeline[cursor] <= elapsed.current) cursor++;
      if (previous !== cursor) setIndex(cursor);
      if (cursor >= total) setPlaying(false);
    }, 25);
    return () => clearInterval(timer);
  }, [playing, speed, total]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented ||
          (e.target instanceof HTMLElement && e.target.closest('input, select, textarea, [contenteditable="true"]'))) return;
      if (e.key === 'ArrowLeft') seek(index - 1);
      else if (e.key === 'ArrowRight') seek(index + 1);
      else if (e.code === 'Space' && !e.repeat && !(e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible'))) toggle();
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  return { index, total, speed, setSpeed, playing, seek, toggle };
}

export function ReplayControls({ state }: { state: ReturnType<typeof useReplay> }) {
  const { index, total, playing, speed, setSpeed, seek, toggle } = state;
  if (!total) return <p className="status-note text-center mt-4">No turns recorded for this solve.</p>;
  return <div className="replay-controls">
    <div className="row">
      <input type="range" aria-label="Replay move" max={total} min="0" step="1" value={index}
        onChange={e => seek(Number(e.target.value))} />
      <span className="muted digits text-xs">{index} / {total}</span>
    </div>
    <div className="spread">
      <div className="row">
        <button className="icon-btn" aria-label="Start" disabled={!index} onClick={() => seek(0)}><SkipBack size={18} /></button>
        <button className="icon-btn" aria-label="Step back" disabled={!index} onClick={() => seek(index-1)}><ChevronLeft size={21} /></button>
        <button className="btn btn-primary" onClick={toggle}>
          {playing ? <><Pause size={16} />Pause</> : <><Play size={16} fill="currentColor" />Play</>}
        </button>
        <button className="icon-btn" aria-label="Step forward" disabled={index===total} onClick={() => seek(index+1)}><ChevronRight size={21} /></button>
        <button className="icon-btn" aria-label="End" disabled={index===total} onClick={() => seek(total)}><SkipForward size={18} /></button>
      </div>
      <div className="segmented" aria-label="Playback speed">
        {[.25,.5,1,2].map(rate => <button key={rate} aria-pressed={speed === rate} onClick={() => setSpeed(rate)}>{rate}×</button>)}
      </div>
    </div>
  </div>;
}

export function PracticeReview({ attempt, onClose }: {
  attempt: SolveResult & { scramble: string; size?: PuzzleSize }; onClose?: () => void;
}) {
  const { moves, scramble, time } = attempt;
  const timeline = moves.map(m => Math.max(0, m.tMs - moves[0].tMs));
  const state = useReplay(timeline);
  const { colors, logo } = useCubePrefs();
  const prompt = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = prompt.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  const contents = <>
    <div className="spread">
      <h2>Practice replay</h2>
      {onClose ? <button className="icon-btn" aria-label="Close replay" onClick={onClose}><X size={21} /></button> :
        null}
    </div>
    <TwistyCube puzzleSize={attempt.size || '3x3'} scramble={scramble} faceColors={colors} logoUrl={logo} draggable
      moves={moves.slice(0,state.index).map(m => m.move)} animationSpeed={6} className="review-cube clean-cube" />
    <div className="spread">
      <span className="muted digits text-sm">{state.index ? 'Move ' + moves[state.index - 1].move : 'Scrambled'}</span>
      <strong className="digits">{formatMs(time)}</strong>
    </div>
    <ReplayControls state={state} />
    <p className="replay-scramble">{scramble}</p>
  </>;
  return onClose ? <dialog ref={prompt} aria-label="Practice replay" className="confirm-dialog review-panel"
    onCancel={e => {e.preventDefault();onClose();}}>{contents}</dialog> :
    <section className="card review-panel">{contents}</section>;
}
