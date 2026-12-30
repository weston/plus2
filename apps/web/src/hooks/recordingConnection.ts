import type { Socket } from 'socket.io-client';

export type RecordingConnection = {
  connected: boolean;
  connectionLost: boolean;
  error: string | null;
};

type Session = {
  id: string | null;
  phase: string;
  round: number;
};

// Keep moves local while offline. Only resume the authenticated session after
// the server confirms the original recording is still active.
export function watchRecording(
  socket: Socket,
  mode: 'race' | 'solo',
  session: () => Session,
  update: (changes: Partial<RecordingConnection>) => void,
) {
  let reconnecting = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const clear = () => clearTimeout(watchdog);
  const active = () => {
    const { id, phase } = session();
    return id && !['idle', 'race_complete', 'session_complete'].includes(phase);
  };
  const online = () => {
    reconnecting = false;
    clear();
    update({ connected: true, connectionLost: false, error: null });
  };
  socket.on('connect', () => {
    if (reconnecting && active()) {
      socket.emit('recording_resume', { mode, ...session() });
    } else online();
  });
  socket.on('recording_resumed', online);
  socket.on(mode === 'race' ? 'ghost_race_end' : 'solo_end', online);
  socket.on('connect_error', () => {
    if (!reconnecting) update({ connected: false, error: 'Could not connect to Plus2. Check your connection and try again.' });
  });
  socket.on('disconnect', reason => {
    if (reason === 'io client disconnect') return;
    reconnecting = !!active();
    update({ connected: false, connectionLost: reconnecting });
    if (reconnecting) {
      clear();
      watchdog = setTimeout(() => {
        reconnecting = false;
        update({ connectionLost: false, error: 'The session ended while you were offline. Check your profile for results.' });
      }, 21000);
    }
    if (reason === 'io server disconnect') update({ error: 'Your session ended. Sign in again to play.' });
  });
  socket.on('error', (data: { message: string }) => {
    clear();
    reconnecting = false;
    update({ connectionLost: false, error: data.message });
  });
  return () => {
    clear();
    socket.removeAllListeners();
    socket.disconnect();
  };
}
