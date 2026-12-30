'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Check, HelpCircle, RotateCcw, X } from 'lucide-react';
import { PracticeBot, undoTurns } from './PracticeBot';
import { useKeybindings } from '@/hooks/useKeybindings';
import { useCubePrefs } from '@/stores/cubePrefs';
import { resolveFinish, TwistyCube, type TwistyCubeHandle } from './TwistyCube';
import { INSPECTION_DURATION_MS, type PuzzleSize } from '@plus2/shared';

export function formatMs(ms: number | null) {
  if (ms == null) return 'DNF';
  const cs = Math.floor(Math.max(0, ms) / 10);
  const mins = Math.floor(cs / 6000);
  const seconds = String(Math.floor(cs / 100) % 60);
  return (mins ? mins + ':' + seconds.padStart(2, '0') : seconds) + '.' + String(cs % 100).padStart(2, '0');
}

const groups = {
  Faces: ['R', 'U', 'F', 'L', 'D', 'B'],
  Rotate: ['x', 'y', 'z', 'M', 'E', 'S'],
  Wide: ['Rw', 'Uw', 'Fw', 'Lw', 'Dw', 'Bw'],
};

export function shortKey(bindings: Record<string,string>, move: string) {
  const key = Object.keys(bindings).find(k => bindings[k] === move);
  if (!key) return '';
  return /^[A-Z]$/.test(key) ? '⇧' + key : key.toUpperCase();
}

export function TurnPad({ onMove, bindings, disabled, compact = false, hint }: {
  onMove: (move: string) => void;
  bindings: Record<string, string>;
  disabled?: boolean;
  compact?: boolean;
  hint?: string;
}) {
  const [mode, setMode] = useState<keyof typeof groups>('Faces');
  const [help, setHelp] = useState(false);
  useEffect(() => {
    if (!hint) return;
    const face = hint.replace(/['2]$/, '');
    setMode(groups.Rotate.includes(face) ? 'Rotate' : groups.Wide.includes(face) ? 'Wide' : 'Faces');
  }, [hint]);
  return (
    <div className={compact ? 'turn-pad compact' : 'turn-pad'}>
      <div className="spread pad-head">
        <div className="segmented" aria-label="Type of turn">
          {(Object.keys(groups) as Array<keyof typeof groups>).map(group =>
            <button key={group} aria-pressed={mode === group} onClick={() => setMode(group)}>
              {group === 'Rotate' ? 'Rotate & slice' : group}
            </button>)}
        </div>
        <button className="icon-btn" aria-expanded={help} aria-label="Explain turns" onClick={() => setHelp(v => !v)}>
          {help ? <X size={17} /> : <HelpCircle size={17} />}
        </button>
      </div>
      {help && <p className="pad-help">
        R, U, F, L, D, B turn the right, upper, front, left, down and back faces clockwise as you look at that face.
        A prime (′) reverses a turn. A 2 turns it twice. Rotate the whole cube with x, y or z.
        Small letters below each move show your keyboard shortcuts.
      </p>}
      <div className="turn-keys" aria-label="Turn the cube">
        {['', "'", '2'].flatMap(suffix => groups[mode].map(face => {
          const token = face + suffix;
          const key = shortKey(bindings, token);
          return (
            <button key={token} type="button" className="turn-key" aria-label={'Turn ' + token}
              aria-current={hint === token ? 'step' : undefined}
              disabled={disabled} title={key ? token + ' · ' + key : token}
              onClick={() => onMove(token)}>
              <span>{face}{suffix === "'" ? '′' : suffix}</span>{key && <kbd>{key}</kbd>}
            </button>
          );
        }))}
      </div>
    </div>
  );
}

export function Clock({ start, inspection = false }: { start: number; inspection?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      setNow(Date.now());
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [start]);
  const remaining = Math.ceil((INSPECTION_DURATION_MS - Math.max(0, now - start)) / 1000);
  return <span className={inspection && remaining <= 3 ? 'danger' : ''}>
    {inspection ? Math.max(0,remaining) + 's' : formatMs(now - start)}
  </span>;
}

export type Turn = { seq: number; move: string; tMs: number };
export type SolveResult = { time: number | null; moves: Turn[]; turns: number };

export function SolveBoard({ size, scramble, inspectionAt, serverStart, onClockStart, onTurn, onFinish,
  paused, timer = true, opponent, status, initialMoves = [], bot }: {
  size: PuzzleSize;
  scramble: string;
  inspectionAt: number;
  serverStart?: number;
  onClockStart?: () => void;
  onTurn?: (seq: number, move: string) => void;
  onFinish: (result: SolveResult) => void;
  paused?: boolean;
  timer?: boolean;
  opponent?: ReactNode;
  status?: ReactNode;
  initialMoves?: string[];
  bot?: { target: number; hints: boolean };
}) {
  const { colors, logo, speed } = useCubePrefs();
  const cube = useRef<TwistyCubeHandle>(null);
  const [restored] = useState(() => initialMoves.map((move, i) => ({ seq: i + 1, move, tMs: 0 })));
  const log = useRef<Turn[]>(restored);
  const started = useRef(0);
  const ending = useRef(false);
  const [ready, setReady] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [start, setStart] = useState(0);
  const [moves, setMoves] = useState<string[]>(initialMoves);
  const [confirmDnf, setConfirmDnf] = useState(false);
  const canTurn = ready && !paused && !finishing;
  const hint = bot?.hints ? undoTurns(scramble, moves)[0] : undefined;
  const deadline = bot && start ? start + bot.target : 0;

  useEffect(() => {
    const begin = (time: number) => {
      if (started.current || ending.current) return;
      started.current = time;
      setStart(time);
    };
    const expiry = inspectionAt + INSPECTION_DURATION_MS;
    if (serverStart) begin(serverStart);
    const timeout = setTimeout(() => begin(expiry), Math.max(0, expiry - Date.now()));
    return () => clearTimeout(timeout);
  }, [inspectionAt, serverStart]);

  const move = (token: string) => {
    if (!canTurn || ending.current || !cube.current?.isReady()) return;
    setConfirmDnf(false);
    const at = Date.now();
    if (deadline && at > deadline) return;
    if (!started.current && !/^[xyz]/.test(token)) {
      started.current = Math.min(at, inspectionAt + INSPECTION_DURATION_MS);
      setStart(started.current);
      onClockStart?.();
    }
    const seq = log.current.length + 1;
    log.current.push({ seq, move: token, tMs: Math.max(0, at - inspectionAt) });
    onTurn?.(seq, token);
    cube.current.applyMove(token);
    setMoves(old => [...old, token]);
  };
  const { bindings, isLoaded } = useKeybindings({ enabled: canTurn, onMove: move });
  const finish = async (forceDnf = false) => {
    const target = cube.current;
    if (!target || (!started.current && !forceDnf) || ending.current || paused || !target.isReady()) return;
    ending.current = true;
    setFinishing(true);
    const { solved, count, finishedAt } = forceDnf
      ? { solved: false, count: null, finishedAt: Date.now() } : await resolveFinish(target);
    if (cube.current !== target) return;
    const turns = count == null ? log.current : log.current.slice(0, count);
    const time = solved ? Math.max(1, finishedAt - started.current) : null;
    setMoves(turns.map(t => t.move));
    onFinish({ time, moves: turns, turns: turns.filter(t => !/^[xyz]/.test(t.move)).length });
  };
  // Only local bot rounds have a time limit. Check any pending final animation
  // using its input timestamp, just as for an explicit Space press.
  const finishRef = useRef(finish);
  finishRef.current = finish;
  useEffect(() => {
    if (!deadline || !canTurn) return;
    const timeout = setTimeout(() => void finishRef.current(), Math.max(0, deadline - Date.now()));
    return () => clearTimeout(timeout);
  }, [deadline, canTurn]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || document.querySelector('dialog[open]') || event.repeat || event.ctrlKey || event.metaKey || event.altKey ||
          (event.target instanceof HTMLElement && event.target.closest('input, textarea, select, [contenteditable="true"]'))) return;
      if (event.target instanceof HTMLButtonElement && event.target.matches(':focus-visible')) return;
      event.preventDefault();
      void finish();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  return (
    <div className="board-layout">
      <section className="board-surface">
        <div className="clock-bar">
          <span className="overline muted">{finishing ? 'Checking' : start ? 'Solving' : 'Inspection'}</span>
          <strong className="clock-face">{!timer && start ? '•••' : <Clock start={start || inspectionAt} inspection={!start} />}</strong>
          <span className="digits muted">{moves.filter(m => !/^[xyz]/.test(m)).length} turns</span>
        </div>
        <div className={opponent || bot ? 'round-cubes with-rival' : 'round-cubes'}>
          <TwistyCube ref={cube} puzzleSize={size} scramble={scramble} moves={moves} faceColors={colors}
            animationSpeed={speed} logoUrl={logo} className="player-cube" onReadyChange={setReady}
            onSolved={() => void finish()} />
          {bot ? <PracticeBot scramble={scramble} start={start} target={bot.target} /> : opponent}
        </div>
        <div className="solve-tip">
          {status || (finishing ? 'Checking your result…' : hint ?
            <span>{start ? 'Next turn' : 'Start with the highlighted turn'} <strong className="accent">{hint}</strong></span> : start ? 'The clock stops when you solve the cube.' :
            'Turn a face to start, or wait for the countdown to end.')}
        </div>
      </section>
      <div className="board-panel">
        <TurnPad hint={hint} onMove={move} bindings={bindings} disabled={!canTurn || !isLoaded} />
        <div className="scramble-strip">
          <span className="overline muted">Scramble</span>
          <p className="scramble-text">{scramble}</p>
        </div>
        {confirmDnf ? <div className="row justify-center">
          <button className="btn btn-danger" onClick={() => void finish(true)}>Mark DNF</button>
          <button className="btn btn-secondary" onClick={() => setConfirmDnf(false)}>Keep solving</button>
        </div> : <div className="spread">
          <span className="muted text-xs desktop-only"><kbd>Space</kbd> Check solve</span>
          <button className="text-link" disabled={!canTurn} onClick={() => setConfirmDnf(true)}>Give up this solve</button>
        </div>}
      </div>
    </div>
  );
}

export function ResultAction({ label = 'Next solve', onClick }: { label?: string; onClick: () => void }) {
  return <button className="btn btn-primary btn-lg" onClick={onClick}>{label} <ArrowRight size={19} /></button>;
}

export function FinishIcon({ good }: { good: boolean }) {
  return <span className="focus-symbol">{good ? <Check /> : <RotateCcw />}</span>;
}
