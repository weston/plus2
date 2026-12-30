'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { SiteNav } from '@/components/SiteNav';
import { PracticeReview } from '@/components/ReplayControls';
import type { SolveResult } from '@/components/PlayControls';

// Old practice versions opened this address in a second tab. New reviews
// stay inside the session and never need a cross-tab storage handoff.
export default function ReviewPage() {
  const [attempt, setAttempt] = useState<(SolveResult & {scramble: string}) | null>();
  useEffect(() => {
    try {
      const data = JSON.parse(localStorage.getItem('plus2-review') || 'null');
      if (data && typeof data.scramble === 'string' && Array.isArray(data.moves) &&
          data.moves.every((m: unknown) => typeof m === 'string')) {
        setAttempt({
          scramble: data.scramble, time: data.timeMs ?? null, turns: data.moves.length,
          moves: data.moves.map((move: string,i: number) => ({seq: i + 1,move,tMs: i * 320})),
        });
        return;
      }
    } catch {}
    setAttempt(null);
  }, []);
  return <>
    <SiteNav />
    <main className="wrap center-screen">
      {attempt ? <PracticeReview attempt={attempt} /> : attempt === null && <section className="card focus-card">
        <h1>Practice replays</h1>
        <p className="status-note">Finish a practice solve, then choose Review to replay your turns.</p>
        <Link href="/zen" className="btn btn-primary mt-5">Practice <ArrowRight size={16} /></Link>
      </section>}
    </main>
  </>;
}
