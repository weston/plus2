'use client';

import { useEffect, useRef, useCallback, useState } from 'react';
import { watchRecording, type RecordingConnection } from './recordingConnection';
import { io, Socket } from 'socket.io-client';
import { refreshGlobalRating } from '@/lib/api';
import { useAuthStore } from '@/stores/auth';
import type { PuzzleSize, LeagueTier, MoveRecord } from '@plus2/shared';

const SOCKET_URL = process.env.NEXT_PUBLIC_SOCKET_URL || 'http://localhost:3001';

type GhostRacePhase =
  | 'idle'
  | 'starting'
  | 'inspecting'
  | 'solving'
  | 'round_complete'
  | 'race_complete';

export interface GhostRaceState extends RecordingConnection {
  phase: GhostRacePhase;
  raceId: string | null;
  puzzleSize: PuzzleSize;
  currentRound: number;
  totalRounds: number;
  scramble: string;
  inspectionStartsAt: number;
  solveStartsAt: number;
  // Ghost info
  ghostUserId: string | null;
  ghostSessionId: string | null;
  ghostUsername: string;
  ghostMmr: number;
  isOldGhost: boolean;
  ghostMoves: MoveRecord[];
  ghostTime: number | null;
  ghostInspectionStartAt: number; // Original inspection start timestamp for timing
  ghostSolveStartAt: number; // When ghost started solving (for calculating move timing)
  // Extended ghost info
  ghostCountry: string | null;
  ghostGamesPlayed: number;
  ghostGamesWon: number;
  ghostCubeColors: Record<string, string> | null;
  ghostCubeLogo: string | null;
  // Round results
  lastUserTime: number | null;
  lastGhostTime: number | null;
  lastUserWonRound: boolean | null;
  // Final results
  userWins: number;
  ghostWins: number;
  userWon: boolean | null;
  mmrDelta: number;
  newMmr: number;
  newLeague: LeagueTier | null;
  outcome: 'win' | 'draw' | 'loss' | null;
  abandoned: boolean;
  saveFailed: boolean;
  // No unseen ghosts near the player's rating: the ranked hierarchy says
  // record your own ao5 instead (the page routes there).
  noGhosts: boolean;
}

const initialState: GhostRaceState = {
  phase: 'idle',
  raceId: null,
  puzzleSize: '3x3',
  currentRound: 0,
  totalRounds: 5,
  scramble: '',
  inspectionStartsAt: 0,
  solveStartsAt: 0,
  ghostUserId: null,
  ghostSessionId: null,
  ghostUsername: '',
  ghostMmr: 0,
  isOldGhost: false,
  ghostMoves: [],
  ghostTime: null,
  ghostInspectionStartAt: 0,
  ghostSolveStartAt: 0,
  // Extended ghost info
  ghostCountry: null,
  ghostGamesPlayed: 0,
  ghostGamesWon: 0,
  ghostCubeColors: null,
  ghostCubeLogo: null,
  lastUserTime: null,
  lastGhostTime: null,
  lastUserWonRound: null,
  userWins: 0,
  ghostWins: 0,
  userWon: null,
  outcome: null,
  abandoned: false,
  saveFailed: false,
  mmrDelta: 0,
  newMmr: 0,
  newLeague: null,
  error: null,
  noGhosts: false,
  connected: false,
  connectionLost: false,
};

export function useGhostRaceSocket() {
  const socketRef = useRef<Socket | null>(null);
  // Key the connect effect on whether we're authed at all — NOT on the token
  // string. A mid-session token refresh keeps us authed, so the live socket
  // must survive it; tearing it down would make the server record an abandon
  // (a ranked ghost-race loss).
  const accountId = useAuthStore((s) => s.accessToken ? s.user?.id : null);

  const [state, setState] = useState<GhostRaceState>(initialState);

  const current = useRef(state);
  current.current = state;
  useEffect(() => {
    if (!accountId) return;
    setState(initialState);

    const socket = io(`${SOCKET_URL}/game`, {
      // Read the current token on every (re)connect so a refresh mid-session
      // reconnects with the fresh token, not the stale creation-time one.
      auth: (cb) => cb({ token: useAuthStore.getState().accessToken }),
      transports: ['websocket'],
    });

    socketRef.current = socket;

    const disconnect = watchRecording(socket, 'race', () => ({
      id: current.current.raceId, round: current.current.currentRound, phase: current.current.phase,
    }), changes => setState(prev => ({ ...prev, ...changes })));

    socket.on('error', (data: { code: string }) => {
      if (data.code === 'RESULT_PENDING') setState(prev => ({ ...prev, saveFailed: true }));
    });

    socket.on('ghost_race_started', (data: {
      raceId: string;
      puzzleSize: PuzzleSize;
      totalRounds: number;
      ghostUserId?: string;
      ghostSessionId?: string;
      ghostUsername: string;
      ghostMmr: number;
      isOldGhost: boolean;
      ghostCountry?: string | null;
      ghostGamesPlayed?: number;
      ghostGamesWon?: number;
      ghostCubeColors?: Record<string, string> | null;
      ghostCubeLogo?: string | null;
    }) => {
      setState((prev) => ({
        ...prev,
        phase: 'starting',
        raceId: data.raceId,
        puzzleSize: data.puzzleSize,
        totalRounds: data.totalRounds,
        ghostUserId: data.ghostUserId ?? null,
        ghostSessionId: data.ghostSessionId ?? null,
        ghostUsername: data.ghostUsername,
        ghostMmr: data.ghostMmr,
        isOldGhost: data.isOldGhost,
        ghostCountry: data.ghostCountry || null,
        ghostGamesPlayed: data.ghostGamesPlayed || 0,
        ghostGamesWon: data.ghostGamesWon || 0,
        ghostCubeColors: data.ghostCubeColors ?? null,
        ghostCubeLogo: data.ghostCubeLogo ?? null,
        userWins: 0,
        ghostWins: 0,
        error: null,
      }));
    });

    socket.on('ghost_race_round_start', (data: {
      inspectionStartsAt: number;
      round: number;
      totalRounds: number;
      scramble: string;
      ghostMoves: MoveRecord[];
      ghostTime: number | null;
      ghostInspectionStartAt: number;
      ghostSolveStartAt: number;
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
        ghostMoves: data.ghostMoves || [],
        ghostTime: data.ghostTime,
        ghostInspectionStartAt: data.ghostInspectionStartAt || 0,
        ghostSolveStartAt: data.ghostSolveStartAt || 0,
        lastUserTime: null,
        lastGhostTime: null,
        lastUserWonRound: null,
      }));
    });

    socket.on('ghost_race_inspection_end', (data: { round?: number; solveStartsAt: number }) => {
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

    socket.on('ghost_race_solve_result', (data: {
      round: number;
      userTime: number | null;
      ghostTime: number | null;
      userWonRound: boolean;
      completedRounds: number;
      totalRounds: number;
    }) => {
      setState((prev) => ({
        ...prev,
        phase: 'round_complete',
        lastUserTime: data.userTime,
        lastGhostTime: data.ghostTime,
        lastUserWonRound: data.userTime === data.ghostTime ? null : data.userWonRound,
        userWins: prev.userWins + (data.userWonRound ? 1 : 0),
        // The ghost only scores on a genuine loss for the user. On a tie
        // (userTime === ghostTime) the server gives NEITHER side a point, so
        // exclude equal times — otherwise we'd wrongly credit the ghost.
        ghostWins:
          prev.ghostWins +
          (!data.userWonRound && data.ghostTime !== null && data.userTime !== data.ghostTime ? 1 : 0),
      }));
    });

    socket.on('ghost_race_dnf', () => {});

    socket.on('ghost_race_end', (data: {
      userWins: number;
      ghostWins: number;
      userWon: boolean;
      outcome?: 'win' | 'draw' | 'loss';
      mmrDelta: number;
      newMmr: number;
      newLeague: LeagueTier;
      ghostUsername: string;
      isOldGhost: boolean;
      abandoned?: boolean;
    }) => {
      setState((prev) => ({
        ...prev,
        phase: 'race_complete',
        userWins: data.userWins,
        ghostWins: data.ghostWins,
        userWon: data.userWon,
        outcome: data.outcome ?? (data.abandoned ? 'loss' : data.userWins === data.ghostWins ? 'draw' : data.userWon ? 'win' : 'loss'),
        abandoned: !!data.abandoned,
        error: null,
        saveFailed: false,
        mmrDelta: data.mmrDelta,
        newMmr: data.newMmr,
        newLeague: data.newLeague,
      }));
      void refreshGlobalRating();
    });

    // End of the ranked hierarchy: no human, no unseen ghost — the player
    // should record 5 solves (which become their ghost) instead.
    socket.on('ghost_race_unavailable', (data: { message: string }) => {
      setState((prev) => ({
        ...prev,
        phase: 'idle',
        noGhosts: true,
        error: data.message,
      }));
    });

    // Legacy handler - server now sends ghost_race_end with abandoned: true instead
    socket.on('ghost_race_abandoned', () => {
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

  const startRace = useCallback((size: PuzzleSize, opponentId?: string) => {
    if (!socketRef.current?.connected) {
      socketRef.current?.connect();
      return;
    }
    setState({ ...initialState, connected: true, phase: 'starting', puzzleSize: size });
    socketRef.current.emit('ghost_race_start', { puzzleSize: size, opponentId, identifiedRounds: true });
  }, []);

  const sendMove = useCallback((seq: number, move: string) => {
    const { raceId, currentRound: round } = current.current;
    if (socketRef.current?.connected) socketRef.current.emit('ghost_race_move', { seq, move, clientTs: Date.now(), raceId, round });
  }, []);

  const sendComplete = useCallback((isDnf: boolean, solvedMoveCount?: number) => {
    const { raceId, currentRound: round } = current.current;
    if (socketRef.current?.connected) socketRef.current.emit('ghost_race_complete', { raceId, round, isDnf, solvedMoveCount });
  }, []);

  const abandonRace = useCallback(() => {
    if (socketRef.current?.connected) socketRef.current.emit('ghost_race_abandon', {});
  }, []);

  const skipToNextRound = useCallback(() => {
    const { raceId, currentRound: round } = current.current;
    if (socketRef.current?.connected) socketRef.current.emit('ghost_race_skip', { raceId, round });
  }, []);

  const retryResult = useCallback(() => {
    if (socketRef.current?.connected) socketRef.current.emit('ghost_retry_result');
  }, []);

  const reset = useCallback(() => {
    setState({ ...initialState, connected: !!socketRef.current?.connected });
  }, []);

  return {
    ...state,
    startRace,
    retryResult,
    sendMove,
    sendComplete,
    abandonRace,
    skipToNextRound,
    reset,
  };
}
