'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { ArrowLeft, ArrowRight, Check, Copy, Hash, Link2, Send, UserRound, Users } from 'lucide-react';
import { useAuthStore } from '@/stores/auth';
import { useGameStore } from '@/stores/game';
import { useChallengeStore } from '@/stores/challenge';
import { useSocket } from '@/hooks/useSocket';
import { SiteNav } from '@/components/SiteNav';
import { RaceNotice } from '@/components/RaceUI';

const codeFormat = /^[A-Z0-9]{6}$/;
function ChallengeContent() {
  const router = useRouter();
  const params = useSearchParams();
  const code = (params.get('code') || '').trim().toUpperCase();
  const target = (params.get('to') || '').trim();
  const { user, accessToken, _hasHydrated } = useAuthStore();
  const matchId = useGameStore(s => s.matchId);
  const phase = useGameStore(s => s.phase);
  const { challenge, challengeError, createChallenge, cancelChallenge, joinChallenge } = useSocket();
  const declinedBy = useChallengeStore(s => s.declinedBy);
  const [inviting, setInviting] = useState(false);
  const [friend, setFriend] = useState(target);
  const [input, setInput] = useState(code.slice(0,6));
  const [copy, setCopy] = useState<'ready' | 'ok' | 'manual'>('ready');
  const direct = useRef('');
  const mounted = useRef(false);
  const open = useRef(false);
  const valid = codeFormat.test(input);
  const signedIn = _hasHydrated && !!user && !!accessToken;

  useEffect(() => {
    if (!signedIn || !target || code || challenge || direct.current === target) return;
    direct.current = target;
    open.current = true;
    setInviting(true);
    createChallenge('3x3', target);
  }, [signedIn, target, code, challenge, createChallenge]);

  useEffect(() => {
    if (matchId && phase !== 'match_complete') router.replace('/match');
  }, [matchId, phase, router]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (mounted.current) return;
        if (open.current && !useGameStore.getState().matchId) cancelChallenge();
        useChallengeStore.setState({ error: null, declinedBy: null });
      });
    };
  }, [cancelChallenge]);

  useEffect(() => {
    if (challenge || challengeError || declinedBy) setInviting(false);
    if (challengeError || declinedBy) open.current = false;
    if (!challenge?.expiresAt) return;
    const timer = setTimeout(() => {
      open.current = false;
      useChallengeStore.setState({ challenge: null, error: 'This invite expired. Create another to try again.' });
    }, Math.max(0, challenge.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [challenge, challengeError, declinedBy]);

  useEffect(() => {
    if (!inviting) return;
    const timeout = setTimeout(() => {
      if (open.current) cancelChallenge();
      useChallengeStore.getState().setError('Couldn’t connect. Check your connection and try again.');
    }, 12000);
    return () => clearTimeout(timeout);
  }, [inviting, cancelChallenge]);

  if (!_hasHydrated) return null;
  if (!signedIn) return <RaceNotice icon={<Users />} title="Join a friend" detail="Sign in to join this ranked 3×3 race.">
    <Link href={codeFormat.test(code) ? '/login?challenge=' + code : '/login'} className="btn btn-primary">Sign in <ArrowRight size={17} /></Link>
  </RaceNotice>;

  const send = (player?: string) => {
    open.current = true;
    setCopy('ready');
    setInviting(true);
    createChallenge('3x3', player);
  };
  const url = challenge ? window.location.origin + '/challenge?code=' + challenge.code : '';
  return <>
    <SiteNav />
    <main className="wrap page friend-page">
      <Link className="text-link" href="/dashboard"><ArrowLeft size={16} /> Back to Play</Link>
      <div className="page-heading"><div>
        <h1>Play a friend</h1>
        <p>Ranked 3×3 · First to 3 round wins. Both players’ ratings count.</p>
      </div></div>
      {challenge ? <section className="card focus-card mx-auto">
        <span className="focus-symbol"><Users /></span>
        <h2>{challenge.targetUsername ? 'Waiting for ' + challenge.targetUsername : 'Your invite is ready'}</h2>
        {!challenge.targetUsername && <>
          <p className="status-note">Send your friend the link or this six-character code.</p>
          <div className="friend-code">{challenge.code}</div>
          <button className="btn btn-primary" onClick={async () => {
            try { await navigator.clipboard.writeText(url); setCopy('ok'); }
            catch { setCopy('manual'); }
          }}>{copy === 'ok' ? <><Check size={17} /> Copied</> : <><Copy size={17} /> Copy invite link</>}</button>
          {copy === 'manual' && <input className="input mt-3" readOnly aria-label="Invite link" onFocus={e => e.target.select()} value={url} />}
        </>}
        <p className="status-note mt-5">Keep this page open. The race starts when your friend accepts. Invites last 10 minutes.</p>
        <button className="text-link mt-3" onClick={() => { open.current = false; cancelChallenge(); }}>Cancel invite</button>
      </section> : <>
        {(challengeError || declinedBy) && <div role="alert" className="alert-line">
          {challengeError || declinedBy + ' declined your invitation.'}
        </div>}
        <div className={'friend-grid' + (code ? ' joining' : '')}>
          <section className="card">
            <div className="option-symbol"><Link2 /></div>
            <h2>Invite a friend</h2>
            <p className="status-note">Share a private link or a code.</p>
            <button className="btn btn-primary" disabled={inviting} onClick={() => send()}>Create invite <ArrowRight size={17} /></button>
          </section>
          <form className="card" onSubmit={e => {
            e.preventDefault();
            if (!valid || inviting) return;
            setInviting(true);
            joinChallenge(input);
          }}>
            <div className="option-symbol"><Hash /></div>
            <h2>Join a race</h2>
            <label htmlFor="invite">Have a code? Enter it here.</label>
            <div className="row">
              <input id="invite" value={input} onChange={e => setInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,6))}
                className="input" autoCapitalize="characters" autoComplete="off" placeholder="ABC123" />
              <button className={code ? 'btn btn-primary' : 'btn btn-secondary'} disabled={!valid || inviting}>Join race</button>
            </div>
          </form>
          <form className="card direct" onSubmit={e => {
            e.preventDefault();
            if (friend.trim() && !inviting) send(friend.trim());
          }}>
            <div className="option-symbol"><UserRound /></div>
            <div><h2>Challenge by username</h2>
              <label htmlFor="friend">Send a request to a player who’s online.</label></div>
            <div className="row">
              <input id="friend" className="input" placeholder="Username" value={friend}
                autoCapitalize="none" onChange={e => setFriend(e.target.value)} maxLength={50} />
              <button disabled={!friend.trim() || inviting} className="btn btn-secondary"><Send size={15} /> Send</button>
            </div>
          </form>
        </div>
        {inviting && <p role="status" className="status-note mt-4">Connecting…</p>}
      </>}
    </main>
  </>;
}

export default function ChallengePage() {
  return <Suspense><ChallengeContent /></Suspense>;
}

