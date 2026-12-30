'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { MessagesSquare, Send } from 'lucide-react';
import { useSocket } from '@/hooks/useSocket';
import { useChatStore } from '@/stores/chatroom';
import { useAuthStore } from '@/stores/auth';
import { CountryFlag } from './CountryFlag';

export function PlayerChat({ match = false }: { match?: boolean }) {
  const { joinChat, leaveChat, sendChat } = useSocket();
  const joined = useChatStore(s => match || s.joined);
  const canSend = useChatStore(s => match || s.canSend);
  const messages = useChatStore(s => match ? s.matchMessages : s.messages);
  const userId = useAuthStore(s => s.user?.id);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (match) return;
    joinChat();
    return leaveChat;
  }, [match, joinChat, leaveChat]);

  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [messages]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !canSend || !joined || sending) return;
    setSending(true);
    setError(null);
    const failure = await sendChat(text, match);
    setSending(false);
    if (failure) setError(failure);
    else setDraft(current => current === draft ? '' : current);
  };

  return <section className={match ? 'card player-chat race-chat' : 'card player-chat'}>
    <h2 className="row"><MessagesSquare size={19} />{match ? 'Match chat' : 'Community chat'}</h2>
    <div ref={list} className="chat-scroll" role="log" aria-label={match ? 'Match messages' : 'Community messages'}>
      {!joined ? <p className="muted">Connecting…</p> :
        !messages.length && <p className="muted">{match ? 'Wish your opponent good luck.' : 'No messages yet.'}</p>}
      {messages.map((m, i) => (
        <p key={m.id || i}>
          {!match && <small>{new Date(m.ts).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})}</small>}
          {m.country && <CountryFlag country={m.country} size="sm" />}
          <strong className={m.userId === userId ? 'accent' : ''}>{match ? m.username :
            <Link href={'/profile/' + encodeURIComponent(m.username)}>{m.username}</Link>}</strong> {m.text}
        </p>
      ))}
    </div>
    {canSend ? <form onSubmit={submit} className="row">
      <input aria-label="Message" value={draft} onChange={e => setDraft(e.target.value)} maxLength={280}
        placeholder={match ? 'Message your opponent…' : 'Message the community…'} className="input" />
      <button type="submit" disabled={sending || !draft.trim() || !joined} className="btn btn-secondary" aria-label="Send">
        <Send size={17} />
      </button>
    </form> : joined && <p className="muted"><Link href="/settings" className="text-link">Link your WCA account</Link> to send messages.</p>}
    {error && <p role="alert" className="accent">{error}</p>}
  </section>;
}
