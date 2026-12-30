'use client';

import { useEffect, useMemo, useState } from 'react';
import { TwistyCube } from './TwistyCube';

// Walk the scramble and the player's actual turns backwards. Combine
// adjacent turns of the same face, so a mistaken turn can always be undone.
export function undoTurns(scramble: string, moves: string[]) {
  const stack: { face: string; turns: number }[] = [];
  for (const token of [...scramble.split(' '), ...moves]) {
    const face = token.replace(/['2]$/, '');
    const turns = token.endsWith("'") ? 3 : token.endsWith('2') ? 2 : 1;
    const last = stack[stack.length - 1];
    if (last?.face !== face) stack.push({face, turns});
    else {
      last.turns = (last.turns + turns) % 4;
      if (!last.turns) stack.pop();
    }
  }
  return stack.reverse().map(({face, turns}) => face + ['', "'", '2', ''][turns]);
}

export function PracticeBot({ scramble, start, target }: {
  scramble: string; start: number; target: number;
}) {
  const solution = useMemo(() => undoTurns(scramble, []), [scramble]);
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!start) return;
    const timers = solution.map((_, i) => setTimeout(() => {
      setCount(i + 1);
    }, Math.max(0, start - Date.now() + (i + 1) * target / solution.length - 120)));
    return () => timers.forEach(clearTimeout);
  }, [solution, start, target]);

  return <div className="rival">
    <strong>Bot · {target / 1000}s</strong>
    <TwistyCube puzzleSize="3x3" scramble={scramble} moves={solution.slice(0, count)} animationSpeed={4} />
    <small className="muted digits">{start ? count + ' / ' + solution.length + ' turns' : 'Ready'}</small>
  </div>;
}
