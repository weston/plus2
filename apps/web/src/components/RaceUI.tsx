'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Flag, LoaderCircle, Trophy, Equal, WifiOff } from 'lucide-react';
import { useAuthStore } from '@/stores/auth';
import { Brand } from './SiteNav';
import { LeagueBadge } from './LeagueBadge';
import type { LeagueTier } from '@plus2/shared';

export function usePlayer() {
  const router = useRouter();
  const { user, _hasHydrated, accessToken } = useAuthStore();
  useEffect(() => {
    if (_hasHydrated && (!accessToken || !user)) router.replace('/login');
  }, [_hasHydrated, accessToken, user, router]);
  return _hasHydrated && accessToken ? user : null;
}

export function RaceHeader({ mode, round, total, onLeave, ranked = true }: {
  mode: string; round: number; total?: number; onLeave: () => void; ranked?: boolean;
}) {
  const prompt = useRef<HTMLDialogElement>(null);
  return <>
    <div className="race-head spread">
      <div className="row"><span className="mini-brand" aria-hidden>+2</span>
        <div><strong>{mode}</strong><small>{ranked ? 'Ranked' : 'Unrated'} · 3×3</small></div>
      </div>
      <span className="digits">Round {round}{total ? ' / ' + total : ''}</span>
      <button className="text-link" onClick={() => prompt.current?.showModal()}>
        <Flag size={16} />{ranked ? 'Resign' : 'End set'}
      </button>
    </div>
    <dialog ref={prompt} className="confirm-dialog" aria-labelledby="leave-heading">
      <h2 id="leave-heading">{ranked ? 'Resign this race?' : 'End this recording?'}</h2>
      <p className="status-note">{ranked
        ? 'Leaving counts as a loss and can lower your rating, even if you’re ahead.'
        : 'An unfinished set won’t be published. Your rating stays the same.'}</p>
      <div className="row">
        <button className="btn btn-secondary" onClick={() => prompt.current?.close()}>Keep playing</button>
        <button className="btn btn-danger" onClick={() => { prompt.current?.close(); onLeave(); }}>
          {ranked ? 'Resign race' : 'End recording'}
        </button>
      </div>
    </dialog>
  </>;
}

export function RaceNotice({ title, detail, children, busy, icon }: {
  title: string; detail?: string; children?: ReactNode; busy?: boolean; icon?: ReactNode;
}) {
  return <main className="wrap center-screen">
    <section className="card focus-card">
      <div className="mb-6"><Brand href="/dashboard" /></div>
      <div className="focus-symbol">{icon ?? (busy ? <LoaderCircle className="animate-spin" /> : <Flag />)}</div>
      <h1 role={busy ? 'status' : 'alert'}>{title}</h1>
      {detail && <p className="status-note">{detail}</p>}
      <div className="actions">
        {children}
        <Link href="/dashboard" className="text-link"><ArrowLeft size={15} /> Back to Play</Link>
      </div>
    </section>
  </main>;
}

export function Reconnecting() {
  return <div className="connection-warning" role="alert"><WifiOff size={18} />
    Reconnecting… Your timer is still running.
  </div>;
}

export function Scoreline({ name, rival, score, otherScore, subtitle }: {
  name: string; rival: string; score: number; otherScore: number; subtitle: string;
}) {
  return <div className="scoreline">
    <strong>{name}</strong>
    <div><span className="number">{score} <small>–</small> {otherScore}</span><span>{subtitle}</span></div>
    <strong>{rival}</strong>
  </div>;
}

export function RaceResult({ outcome, rival, mode, score, otherScore, delta, mmr, league, forfeit, actions, children }: {
  outcome: 'win' | 'loss' | 'draw'; rival: string; mode: string;
  score: number; otherScore: number; delta: number; mmr: number; league: LeagueTier | null;
  forfeit?: boolean; actions?: ReactNode; children?: ReactNode;
}) {
  const win = outcome === 'win';
  const title = forfeit ? win ? 'Opponent resigned' : 'You resigned'
    : outcome === 'draw' ? 'Race drawn' : win ? 'You won!' : 'You lost';
  return <main className="wrap center-screen">
    <section className="card focus-card race-result">
      <div className="focus-symbol">{win ? <Trophy /> : outcome === 'draw' ? <Equal /> : <Flag />}</div>
      <h1>{title}</h1>
      <p className="status-note">{mode} · 3×3</p>
      <Scoreline name="You" score={score} rival={rival} otherScore={otherScore} subtitle="Rounds won" />
      <div className="rating-row spread">
        <div className="row">{league && <LeagueBadge league={league} size="sm" />} <strong className="digits">{mmr} MMR</strong></div>
        <strong className={delta < 0 ? 'danger' : delta > 0 ? 'success' : 'muted'}>{delta > 0 ? '+' : ''}{delta}</strong>
      </div>
      <div className="actions">
        {actions ?? <Link href="/dashboard?play=1" className="btn btn-primary btn-lg">Race again <ArrowRight size={19} /></Link>}
        {children}
        <Link href="/dashboard" className="text-link"><ArrowLeft size={15} /> Back to Play</Link>
      </div>
    </section>
  </main>;
}
