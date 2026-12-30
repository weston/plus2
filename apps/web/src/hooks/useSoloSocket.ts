'use client';

import { useEffect, useRef, useCallback, useState } from 'react';
import { watchRecording, type RecordingConnection } from './recordingConnection';
import { gameSocketAuth } from '@/lib/api';
import { io, Socket } from 'socket.io-client';
import { useAuthStore } from '@/stores/auth';
import type { PuzzleSize } from '@plus2/shared';

const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:3001';

type SoloPhase =
  | 'idle'
  | 'starting'
  | 'inspecting'
  | 'solving'
  | 'round_complete'
  | 'session_complete';

export interface SolveResult {
  round: number;
  timeMs: number | null;
  moveCount: number;
}

export interface SoloState extends RecordingConnection {
  phase: SoloPhase;
  sessionId: string | null;
  puzzleSize: PuzzleSize;
  currentRound: number;
  totalRounds: number;
  scramble: string;
  inspectionStartsAt: number;
  solveStartsAt: number;
  lastSolveTime: number | null;
  solves: SolveResult[];
  averageTime: number | null;
}

const initialState: SoloState = {
  phase: 'idle',
  sessionId: null,
  puzzleSize: '3x3',
  currentRound: 0,
  totalRounds: 5,
  scramble: '',
  inspectionStartsAt: 0,
  solveStartsAt: 0,
  lastSolveTime: null,
  solves: [],
  averageTime: null,
  error: null,
  connected: false,
  connectionLost: false,
};

export function useSoloSocket() {
  const socketRef = useRef<Socket | null>(null);
  // Key the connect effect on whether we're authed at all — NOT on the token
  // string. A mid-session token refresh keeps us authed, so the live socket
  // must survive it; tearing it down would make the server record an abandon.
  const accountId = useAuthStore((s) => s.accessToken ? s.user?.id : null);

  const [state, setState] = useState<SoloState>(initialState);

  const current = useRef(state);
  current.current = state;
  useEffect(() => {
    if (!accountId) return;
    setState(initialState);

    const socket = io(`${SOCKET_URL}/game`, {
      // Read the current token on every (re)connect so a refresh mid-session
      // reconnects with the fresh token, not the stale creation-time one.
      auth: gameSocketAuth,
      transports: ['websocket'],
    });

    socketRef.current = socket;

    const disconnect = watchRecording(socket, 'solo', () => ({
      id: current.current.sessionId, round: current.current.currentRound, phase: current.current.phase,
    }), changes => setState(prev => ({ ...prev, ...changes })));

    socket.on('solo_started', (data: {
      sessionId: string;
      puzzleSize: PuzzleSize;
      totalRounds: number;
    }) => {
      setState((prev) => ({
        ...prev,
        phase: 'starting',
        sessionId: data.sessionId,
        puzzleSize: data.puzzleSize,
        totalRounds: data.totalRounds,
        solves: [],
        averageTime: null,
      }));
    });

    socket.on('solo_round_start', (data: {
      inspectionStartsAt: number;
      round: number;
      totalRounds: number;
      scramble: string;
    }) => {
      // Use local client time for timer display (server calculates final time)
      setState((prev) => ({
        ...prev,
        phase: 'inspecting',
        currentRound: data.round,
        totalRounds: data.totalRounds,
        scramble: data.scramble,
        inspectionStartsAt: Math.abs(data.inspectionStartsAt - Date.now()) < 2000 ? data.inspectionStartsAt : Date.now(),
        solveStartsAt: 0,
        lastSolveTime: null,
      }));
    });

    socket.on('solo_inspection_end', (data: { round?: number; solveStartsAt: number }) => {
      // Use local client time for timer display (server calculates final time).
      // Only valid while inspecting — a stray/orphaned inspection_end (e.g.
      // from a round completed early) must not flip a results screen or the
      // next round into "solving" with a phantom running timer.
      setState((prev) => {
        if (prev.phase !== 'inspecting' || (data.round != null && data.round !== prev.currentRound)) return prev;
        return {
          ...prev,
          phase: 'solving',
          solveStartsAt: Math.abs(data.solveStartsAt - Date.now()) < 30000 ? data.solveStartsAt : Date.now(),
        };
      });
    });

    socket.on('solo_solve_result', (data: {
      round: number;
      timeMs: number | null;
      completedRounds: number;
      totalRounds: number;
    }) => {
      setState((prev) => ({
        ...prev,
        phase: 'round_complete',
        lastSolveTime: data.timeMs,
        solves: [...prev.solves.filter(s => s.round !== data.round), {round: data.round, timeMs: data.timeMs, moveCount: 0}],
      }));
    });

    socket.on('solo_dnf', () => {});

    socket.on('solo_end', (data: {
      solves: Array<{ round: number; timeMs: number | null; moveCount: number }>;
      averageTime: number | null;
    }) => {
      setState((prev) => ({
        ...prev,
        phase: 'session_complete',
        solves: data.solves,
        averageTime: data.averageTime,
      }));
    });

    socket.on('solo_abandoned', () => {
      setState({ ...initialState, connected: socket.connected });
    });

    return () => {
      disconnect();
      socketRef.current = null;
    };
  }, [accountId]);

  useEffect(() => {
    if (state.phase !== 'starting' || state.error || state.connectionLost) return;
    const timer = setTimeout(() => {
      setState(prev => ({ ...prev, error: 'Setup took too long. Try again or return to Play.' }));
    }, 12000);
    return () => clearTimeout(timer);
  }, [state.phase, state.error, state.connectionLost]);

  const startSolo = useCallback((size: PuzzleSize) => {
    if (!socketRef.current?.connected) {
      socketRef.current?.connect();
      return;
    }
    setState({ ...initialState, connected: true, phase: 'starting', puzzleSize: size });
    socketRef.current.emit('solo_start', { puzzleSize: size, identifiedRounds: true });
  }, []);

  const startClock = useCallback(() => {
    const { sessionId, currentRound: round } = current.current;
    if (socketRef.current?.connected) socketRef.current.emit('solo_clock_start', { sessionId, round });
  }, []);

  const sendComplete = useCallback((moves: Array<{ seq: number; move: string; tMs: number }>, isDnf = false, timeMs?: number) => {
    const { sessionId, currentRound: round } = current.current;
    if (socketRef.current?.connected) socketRef.current.emit('solo_complete', { sessionId, round, moves, isDnf, timeMs });
  }, []);

  const nextSolve = useCallback(() => {
    const { sessionId, currentRound: round } = current.current;
    if (socketRef.current?.connected) socketRef.current.emit('solo_next', { sessionId, round });
  }, []);

  const abandonSolo = useCallback(() => {
    if (socketRef.current?.connected) socketRef.current.emit('solo_abandon', {});
  }, []);

  const reset = useCallback(() => {
    setState({ ...initialState, connected: !!socketRef.current?.connected });
  }, []);

  return {
    ...state,
    startSolo,
    startClock,
    nextSolve,
    sendComplete,
    abandonSolo,
    reset,
  };
}
