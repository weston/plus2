'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useChallengeStore } from '@/stores/challenge';
import { useGameStore } from '@/stores/game';
import { useAuthStore } from '@/stores/auth';
import { useSocket } from '@/hooks/useSocket';
import { LeagueBadge } from './LeagueBadge';
import { CountryFlag } from './CountryFlag';

export function IncomingChallengeBanner() {
  const router = useRouter();
  const user = useAuthStore(s => s.user);
  const incoming = useChallengeStore(s => s.incoming);
  const matchId = useGameStore(s => s.matchId);
  const { joinChallenge, declineChallenge, challengeError } = useSocket();
  const [accepted, setAccepted] = useState<string | null>(null);
  useEffect(() => {
    if (accepted && matchId && useGameStore.getState().phase !== 'match_complete') {
      setAccepted(null);
      router.replace('/match');
    }
    if (!incoming || incoming.code !== accepted) setAccepted(null);
  }, [accepted, matchId, incoming, router]);

  useEffect(() => {
    if (!incoming?.expiresAt) return;
    const timer = setTimeout(() => {
      if (useChallengeStore.getState().incoming?.code === incoming.code) useChallengeStore.getState().setIncoming(null);
    }, Math.max(0, incoming.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [incoming]);

  if (!incoming || !user) return null;
  const { from, code } = incoming;
  return <aside className="card friend-alert" aria-label="Incoming invitation">
    <div className="row">
      {from.country && <CountryFlag country={from.country} size="sm" />}
      <strong className="truncate">{from.username}</strong>
      <LeagueBadge league={from.league} size="sm" />
      <span className="muted text-sm whitespace-nowrap">{from.mmr} MMR</span>
    </div>
    <p className="status-note" role="status">Invited you to a ranked 3×3 race.</p>
    {accepted && challengeError && <p className="danger text-sm mb-2" role="alert">{challengeError}</p>}
    <div className="row">
      <button disabled={!!accepted && !challengeError} className="btn btn-primary flex-1"
        onClick={() => { setAccepted(code); joinChallenge(code); }}>Accept</button>
      <button className="btn btn-secondary flex-1" onClick={() => declineChallenge(code)}>Decline</button>
    </div>
  </aside>;
}

