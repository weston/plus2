import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  ConnectedSocket,
  MessageBody,
} from '@nestjs/websockets';
import { randomUUID } from 'node:crypto';
import { Server, Socket } from 'socket.io';
import { JwtService } from '@nestjs/jwt';
import { forwardRef, Inject, Optional } from '@nestjs/common';
import { MatchmakingService, QueueEntry, Challenge } from './matchmaking.service';
import { MatchesService } from '../matches/matches.service';
import { SoloService } from '../solo/solo.service';
import { ChatService, CHAT_MAX_LENGTH } from '../chat/chat.service';
import { UsersService } from '../users/users.service';
import { PuzzleSize, PUZZLE_SIZES, INSPECTION_DURATION_MS, RANKED_HUMAN_WAIT_MS } from '@plus2/shared';

interface AuthenticatedSocket extends Socket {
  userId?: string;
  username?: string;
  matchId?: string;
  playerNumber?: 1 | 2;
  soloSessionId?: string;
  ghostRaceId?: string;
  startingSession?: boolean;
  identifiedRounds?: boolean;
  leftPage?: boolean;
  searchId?: string;
  lastMatchId?: string;
  lastOpponentId?: string;
  lastPuzzle?: PuzzleSize;
  rematchId?: string;
  challengeAttempt?: symbol;
}

interface ResumableRound {
  disconnectTimer?: NodeJS.Timeout;
  roundMessage?: { round: number; inspectionStartsAt: number; [key: string]: unknown };
  resultMessage?: { round: number; [key: string]: unknown };
}

// Unique ID for each solve in a match (matchId:round)
type SolveId = string;

@WebSocketGateway({
  cors: {
    origin: '*',
    credentials: true,
  },
  namespace: '/game',
  transports: ['websocket', 'polling'],
})
export class MatchmakingGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  // Rotation moves don't start the solve timer
  private readonly ROTATION_MOVES = ['x', "x'", 'x2', 'y', "y'", 'y2', 'z', "z'", 'z2'];

  // 10 minute solve timeout
  private readonly SOLVE_TIMEOUT_MS = 10 * 60 * 1000;

  // Map matchId -> match state (stores userIds, not socket refs which can become stale)
  private activeMatches: Map<
    string,
    {
      player1Id: string;
      player2Id: string;
      player1Ready: boolean;
      player2Ready: boolean;
      currentRound: number;
      inspectionTimer?: NodeJS.Timeout;
      player1AbandonTimeout?: NodeJS.Timeout;
      player2AbandonTimeout?: NodeJS.Timeout;
      player1SolveStartedAt?: number;
      player2SolveStartedAt?: number;
      // Monotonic twins — used for DURATION math (anti-cheat clamp); the
      // wall-clock versions remain the shared replay timestamps.
      player1SolveStartMono?: number;
      player2SolveStartMono?: number;
      // Set once the player's solve for the current round is recorded — moves
      // arriving afterwards are accidental trailing inputs and get dropped.
      player1Done?: boolean;
      player2Done?: boolean;
      player1SolveTimeout?: NodeJS.Timeout;
      player2SolveTimeout?: NodeJS.Timeout;
      // Set when a player deliberately left the match page (match_leave):
      // a bare reconnect must NOT re-attach them / cancel their forfeit
      // timer — only an explicit match_rejoin does.
      player1Left?: boolean;
      player2Left?: boolean;
      // Set the moment the match is settled (completed or forfeited). The state
      // lingers ~10s afterwards for rematch/resync; this flag lets those paths
      // tell "finished" from "live" (don't block queueing, don't resync as live).
      completed?: boolean;
      // Server-authoritative solve timeline (for deterministic replay)
      inspectionStartServerMs?: number;
      inspectionEndServerMs?: number;
      player1SolveStartServerMs?: number;
      player2SolveStartServerMs?: number;
    }
  > = new Map();

  // Matchmaking interval
  private matchmakingInterval: NodeJS.Timeout | null = null;

  /** Every live socket for a user (they may have several tabs open). */
  private findAllSocketsByUserId(userId: string): AuthenticatedSocket[] {
    const result: AuthenticatedSocket[] = [];
    const socketsMap = this.server?.sockets as unknown as Map<string, Socket>;
    socketsMap?.forEach((s) => {
      const as = s as AuthenticatedSocket;
      if (as.userId === userId) result.push(as);
    });
    return result;
  }

  private pairing = new Set<string>();
  private rematches = new Map<string, {
    player: AuthenticatedSocket;
    timer: NodeJS.Timeout;
  }>();

  private busy(id: string) {
    return this.pairing.has(id) ||
      Array.from(this.activeMatches.values()).some(m => !m.completed && (m.player1Id === id || m.player2Id === id)) ||
      Array.from(this.activeGhostRaces.values()).some(r => r.racerId === id) ||
      Array.from(this.activeSoloSessions.values()).some(s => s.userId === id);
  }

  // Shared across tabs, independent for community and match chat.
  private chatCooldowns = new Set<string>();

  private reserveChatPost(key: string) {
    if (this.chatCooldowns.has(key)) return false;
    this.chatCooldowns.add(key);
    setTimeout(() => this.chatCooldowns.delete(key), 1500).unref();
    return true;
  }

  // Active solo recording sessions (sessionId -> session state)
  private activeSoloSessions: Map<
    string,
    ResumableRound & {
      userId: string;
      currentRound: number;
      totalRounds: number;
      inspectionTimer?: NodeJS.Timeout;
      solveTimeout?: NodeJS.Timeout;
      solveStartedAt?: number;
      solveStartedAtMono?: number;
      inspectionStart?: number;
      phase?: 'starting' | 'active' | 'saving' | 'result';
      nextRoundTimer?: NodeJS.Timeout;
    }
  > = new Map();

  // Active ghost races (raceId -> race state)
  private activeGhostRaces: Map<
    string,
    ResumableRound & {
      racerId: string;
      abandoned?: boolean;
      retries?: number;
      puzzleSize: PuzzleSize;
      ghostSessionId: string;
      ghostUserId: string;
      ghostUsername: string;
      ghostMmrAtRecording: number;
      isOldGhost: boolean;
      isSeed?: boolean; // synthetic seed ghost — don't persist a GhostRace row
      // Set synchronously the moment settlement begins (finish or abandon), so a
      // duplicate complete / disconnect racing the multi-await settlement can't
      // re-enter and apply the MMR delta twice.
      settling?: boolean;
      // Scramble-set identity of the raced ghost — the racer's own snapshot
      // inherits it (same scrambles, same lineage).
      scrambleSetId?: string | null;
      currentRound: number;
      totalRounds: number;
      userTimes: (number | null)[];
      ghostTimes: (number | null)[];
      ghostSolves: Array<{
        scramble: string;
        timeMs: number | null;
        moves: Array<{ move: string; serverTs?: number; tMs?: number }>;
        inspectionStartAt: number;
        solveStartAt: number;
      }>;
      inspectionTimer?: NodeJS.Timeout;
      solveTimeout?: NodeJS.Timeout;
      solveStartedAt?: number;
      // Monotonic twin of solveStartedAt: durations must never be computed
      // from Date.now() — the wall clock can step (NTP/WSL2 sync) and yield
      // negative or skewed solve times.
      solveStartedAtMono?: number;
      nextRoundTimer?: NodeJS.Timeout;
      // The racer's own solves, recorded as they play so every race also
      // grows the ghost pool ("racing IS creating ghosts").
      roundInspectionStartMs?: number;
      currentMoves: Array<{ seq: number; move: string; clientTs: number; serverTs: number; tMs: number }>;
      userSolves: Array<{
        roundNumber: number;
        scramble: string;
        timeMs: number | null;
        moves: Array<{ seq: number; move: string; clientTs: number; serverTs: number; tMs: number }>;
        inspectionStartAt?: Date | null;
        solveStartAt?: Date | null;
      }>;
    }
  > = new Map();

  constructor(
    private jwtService: JwtService,
    private matchmakingService: MatchmakingService,
    @Inject(forwardRef(() => MatchesService))
    private matchesService: MatchesService,
    @Optional()
    @Inject(forwardRef(() => SoloService))
    private soloService: SoloService,
    @Inject(forwardRef(() => UsersService))
    private usersService: UsersService,
    private chatService: ChatService,
  ) {}

  afterInit() {
    this.startMatchmakingLoop();
  }

  private startMatchmakingLoop() {
    if (this.matchmakingInterval) return;

    this.matchmakingInterval = setInterval(() => {
      void this.processQueues().catch(() => console.error('Could not process matchmaking queues'));
    }, 1000); // Check every second
  }

  private async processQueues() {
    for (const size of PUZZLE_SIZES) {
      const pair = this.matchmakingService.findMatch(size);
      if (pair) await this.createMatch(pair[0], pair[1], size, 'queue');

      // Only a still-queued, acknowledged search can reach the recorded
      // fallback. Legacy clients perform their own timeout.
      for (const entry of this.matchmakingService.getStaleEntries(size, RANKED_HUMAN_WAIT_MS)) {
        if (!entry.searchId) continue;
        const socket = this.socketById(entry.socketId);
        this.matchmakingService.removeBySocketId(entry.socketId);
        if (socket?.searchId !== entry.searchId) continue;
        socket.searchId = undefined;
        socket.emit('queue_fallback', { searchId: entry.searchId, puzzleSize: size });
      }
    }
  }

  private socketById(socketId: string) {
    return (this.server?.sockets as unknown as Map<string, AuthenticatedSocket>)?.get(socketId);
  }

  async handleConnection(socket: AuthenticatedSocket) {
    try {
      // Extract JWT from query or auth header
      const token =
        socket.handshake.auth.token ||
        socket.handshake.headers.authorization?.replace('Bearer ', '');

      if (!token) {
        socket.emit('error', { code: 'AUTH_REQUIRED', message: 'Authentication required' });
        socket.disconnect();
        return;
      }

      const payload = this.jwtService.verify(token);
      socket.userId = payload.sub;
      socket.username = payload.username;
      socket.on('disconnecting', reason => {
        socket.leftPage = reason === 'client namespace disconnect';
      });

      // Check if user has an active match and rejoin them
      await this.attachAndResyncMatch(socket);
    } catch (error) {
      socket.emit('error', { code: 'AUTH_INVALID', message: 'Invalid authentication' });
      socket.disconnect();
    }
  }

  /**
   * Attach this socket to the user's active match (if any) and send the full
   * match/round state. Used on every new connection and on explicit
   * `match_rejoin` requests (the match page re-attaching after navigation on
   * the app's shared socket).
   *
   * The resync frame must mirror what the live startRound/move path sends —
   * in particular it MUST carry solveId, because the client drops any
   * opponent_move whose solveId doesn't match its own. An older partial frame
   * here left rejoining players with solveId=null and a permanently frozen
   * opponent cube.
   */
  private async attachAndResyncMatch(
    socket: AuthenticatedSocket,
    opts: { takeover?: boolean } = {},
  ): Promise<boolean> {
    if (!socket.userId) return false;

    for (const [matchId, matchState] of this.activeMatches.entries()) {
      if (matchState.player1Id !== socket.userId && matchState.player2Id !== socket.userId) {
        continue;
      }

      // A finished match lingers briefly for rematch/cleanup — never resync it
      // as a live round (that would show a frozen in-progress screen for a match
      // that already ended).
      if (matchState.completed) continue;

      const isPlayer1 = matchState.player1Id === socket.userId;

      if (!opts.takeover) {
        // A plain reconnect (new tab, second device, background tab waking
        // up) must NOT steal the match's event routing from a socket that is
        // already attached — only an explicit match_rejoin (the match page
        // mounting) takes over.
        if (this.findOtherAttachedSocket(matchId, socket.userId, socket.id)) {
          // Another socket already owns THIS match — but the user may also be in
          // a different live match (e.g. mid A→B transition). Keep scanning
          // rather than bailing on the whole function.
          continue;
        }
        // A player who deliberately LEFT the match page stays detached on a
        // bare reconnect (e.g. a network blip while on the dashboard) so the
        // forfeit grace period keeps counting. Returning to the match page
        // (match_rejoin, takeover=true) re-attaches and clears the flag.
        // `continue` (not `return`): don't let a stale left-match short-circuit
        // the scan and miss the user's actual live match.
        if (isPlayer1 ? matchState.player1Left : matchState.player2Left) {
          continue;
        }
      }

      socket.matchId = matchId;
      socket.join(matchId);
      if (isPlayer1) {
        matchState.player1Left = undefined;
      } else {
        matchState.player2Left = undefined;
      }

      // Enforce at most one attached socket per player per match: event
      // routing follows the attachment, so clear any stale attachment held
      // by the user's other sockets and tell those tabs the match moved.
      const socketsMap = this.server?.sockets as unknown as Map<string, Socket>;
      if (socketsMap) {
        for (const [, other] of socketsMap) {
          const o = other as AuthenticatedSocket;
          if (o.userId === socket.userId && o.id !== socket.id && o.matchId === matchId) {
            o.matchId = undefined;
            other.leave(matchId);
            other.emit('match_detached', { matchId });
          }
        }
      }

      // Cancel abandon timeout for this player
      if (isPlayer1 && matchState.player1AbandonTimeout) {
        clearTimeout(matchState.player1AbandonTimeout);
        matchState.player1AbandonTimeout = undefined;
      } else if (!isPlayer1 && matchState.player2AbandonTimeout) {
        clearTimeout(matchState.player2AbandonTimeout);
        matchState.player2AbandonTimeout = undefined;
      }

      // Notify opponent that player is (back) in the match
      const opponentId = isPlayer1 ? matchState.player2Id : matchState.player1Id;
      const opponentSocket = this.findMatchSocket(opponentId, matchId);
      opponentSocket?.emit('opponent_reconnect', {});

      // Send current match state to the (re)joining user
      const match = await this.matchesService.getMatch(matchId);
      if (match) {
        if (match.status !== 'in_progress' || socket.matchId !== matchId) return false;
        socket.lastPuzzle = match.puzzleSize;
        const opponentUser = match.player1.id === opponentId ? match.player1 : match.player2;

        socket.emit('match_found', {
          matchId,
          opponent: {
            id: opponentId,
            username: opponentUser.username,
            mmr: opponentUser.mmr,
            league: opponentUser.league,
            cubeColors: opponentUser.preferences?.cubeColors ?? null,
            cubeLogo: opponentUser.preferences?.cubeLogo ?? null,
          },
          puzzleSize: match.puzzleSize,
          // Current score from this player's perspective so a mid-match
          // rejoin doesn't reset the displayed score to 0-0.
          scores: {
            you: isPlayer1 ? match.player1Score : match.player2Score,
            opponent: isPlayer1 ? match.player2Score : match.player1Score,
          },
        });

        // If there's an active round, resync the full round state.
        if (matchState.currentRound > 0 && match.solves?.length > 0) {
          const currentSolve = match.solves.find(s => s.roundNumber === matchState.currentRound);
          if (currentSolve) {
            const solveId: SolveId = `${matchId}:${matchState.currentRound}`;
            socket.emit('round_start', {
              round: matchState.currentRound,
              scramble: currentSolve.scramble,
              myMoves: (isPlayer1 ? currentSolve.p1Moves : currentSolve.p2Moves).map(m => m.move),
              inspectionStartsAt: matchState.inspectionStartServerMs ?? Date.now(),
              inspectionStartServerMs: matchState.inspectionStartServerMs,
              inspectionEndServerMs: matchState.inspectionEndServerMs,
              solveId,
            });

            const mySolveStartServerMs = isPlayer1
              ? matchState.player1SolveStartServerMs
              : matchState.player2SolveStartServerMs;
            const opponentSolveStartServerMs = isPlayer1
              ? matchState.player2SolveStartServerMs
              : matchState.player1SolveStartServerMs;

            // Only flip the client into the solve phase if inspection has
            // actually ended — an unconditional inspection_end would cut a
            // rejoining player's inspection short. If inspection is still
            // running, the match's inspectionTimer will notify this socket
            // when it fires (it looks sockets up dynamically by userId).
            if (
              matchState.inspectionEndServerMs &&
              Date.now() >= matchState.inspectionEndServerMs
            ) {
              socket.emit('inspection_end', {
                solveStartsAt: matchState.inspectionEndServerMs,
                solveStartServerMs: matchState.inspectionEndServerMs,
                solveId,
              });
            }

            if (mySolveStartServerMs) {
              socket.emit('solve_start', {
                solveId,
                solveStartServerMs: mySolveStartServerMs,
                inspectionStartServerMs: matchState.inspectionStartServerMs,
                inspectionEndServerMs: matchState.inspectionEndServerMs,
              });
            }

            if (opponentSolveStartServerMs) {
              socket.emit('opponent_solve_start', {
                solveId,
                solveStartServerMs: opponentSolveStartServerMs,
                inspectionStartServerMs: matchState.inspectionStartServerMs,
                inspectionEndServerMs: matchState.inspectionEndServerMs,
              });
            }

            // Replay the opponent's moves made so far this round so their
            // cube isn't blank for the rejoining player. clientTs was
            // stored as solveStart + tMs, so invert it to recover tMs;
            // past-due moves apply immediately on the client, in order.
            const opponentMoves = (isPlayer1 ? currentSolve.p2Moves : currentSolve.p1Moves) || [];
            for (const m of opponentMoves) {
              socket.emit('opponent_move', {
                solveId,
                seq: m.seq,
                move: m.move,
                tMs: opponentSolveStartServerMs ? m.clientTs - opponentSolveStartServerMs : 0,
              });
            }

            // If the opponent already finished this round, send their time.
            const opponentStatus = isPlayer1 ? currentSolve.p2Status : currentSolve.p1Status;
            const opponentTimeMs = isPlayer1 ? currentSolve.p2TimeMs : currentSolve.p1TimeMs;
            if (opponentStatus === 'completed' || opponentStatus === 'dnf') {
              socket.emit('opponent_done', { timeMs: opponentTimeMs });
            }
            const myStatus = isPlayer1 ? currentSolve.p1Status : currentSolve.p2Status;
            const myTime = isPlayer1 ? currentSolve.p1TimeMs : currentSolve.p2TimeMs;
            if (myStatus === 'completed' || myStatus === 'dnf') {
              socket.emit('my_solve_time', { timeMs: myTime });
              if (opponentStatus === 'completed' || opponentStatus === 'dnf') {
                const winner = currentSolve.p1IsWinner ? 'p1' : currentSolve.p2IsWinner ? 'p2' : 'draw';
                socket.emit('solve_result', {
                  round: matchState.currentRound, yourTime: myTime, opponentTime: opponentTimeMs,
                  winner: winner === 'draw' ? 'draw' : (winner === 'p1') === isPlayer1 ? 'you' : 'opponent',
                  scores: { you: isPlayer1 ? match.player1Score : match.player2Score,
                    opponent: isPlayer1 ? match.player2Score : match.player1Score },
                });
              }
            }

            console.log(
              `[SYNC] Rejoin resync: ${solveId}, user=${socket.userId}, replayedOpponentMoves=${opponentMoves.length}`,
            );
          }
        }
      }
      return true;
    }
    return false;
  }

  handleDisconnect(socket: AuthenticatedSocket) {
    // Remove from queue. Challenges are deliberately NOT deleted here:
    // disconnects can be spurious or processed long after the fact (ping
    // timeouts, transient network blips, laptop sleep), which used to kill a
    // challenge the user still wanted. A challenge dies when it's joined,
    // explicitly cancelled (page unmount sends challenge_cancel), declined,
    // expired (10 min TTL), or when a joiner finds its creator offline —
    // handleChallengeJoin validates that and cleans up.
    socket.searchId = undefined;
    socket.challengeAttempt = undefined;
    this.matchmakingService.removeBySocketId(socket.id);
    this.cancelRematch(socket, true);

    // A transient transport drop gets a short grace period. Leaving the page
    // or pressing Resign still closes the session immediately.
    const race = socket.ghostRaceId && this.activeGhostRaces.get(socket.ghostRaceId);
    const solo = socket.soloSessionId && this.activeSoloSessions.get(socket.soloSessionId);
    const session = race || solo;
    if (session) {
      const close = () => {
        if (race) void this.handleGhostRaceAbandon(socket);
        if (solo) void this.handleSoloAbandon(socket).catch(() => {});
      };
      if (!socket.leftPage && socket.identifiedRounds) {
        session.disconnectTimer = setTimeout(close, 20000);
      } else close();
    }

    // Handle match disconnect - notify opponent if they're still connected.
    // Only the socket ATTACHED to the match manages its lifecycle (a user's
    // other tabs carry no matchId and skip this naturally). If another live
    // socket of theirs is already attached — a takeover happened before this
    // disconnect was processed — that socket owns the match now.
    if (
      socket.matchId &&
      socket.userId &&
      !this.findOtherAttachedSocket(socket.matchId, socket.userId, socket.id)
    ) {
      const match = this.activeMatches.get(socket.matchId);
      if (match) {
        const isPlayer1 = socket.userId === match.player1Id;
        const opponentId = isPlayer1 ? match.player2Id : match.player1Id;
        const opponentSocket = this.findMatchSocket(opponentId, socket.matchId);
        if (opponentSocket) {
          opponentSocket.emit('opponent_disconnect', {});
        }

        // Store the abandon timeout so it can be cancelled on reconnect
        const matchId = socket.matchId;
        const forfeitingUserId = socket.userId;
        const abandonTimeout = setTimeout(async () => {
          const currentMatch = this.activeMatches.get(matchId);
          if (currentMatch) {
            await this.handleForfeit(matchId, forfeitingUserId);
          }
        }, 30000); // 30 second grace period

        // Store timeout on the appropriate player
        if (isPlayer1) {
          match.player1AbandonTimeout = abandonTimeout;
        } else {
          match.player2AbandonTimeout = abandonTimeout;
        }
      }
    }
  }

  // ==========================================================================
  // NTP-LITE CLOCK SYNCHRONIZATION
  // ==========================================================================

  /**
   * NTP-lite ping handler for clock synchronization.
   * Client sends { clientSendPerfMs } and we respond immediately with server time.
   * Client uses this to calculate serverOffsetMs for deterministic replay.
   */
  @SubscribeMessage('clock_sync')
  handleClockSync(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { clientSendPerfMs: number },
  ) {
    // Respond immediately with server time
    socket.emit('clock_sync_response', {
      clientSendPerfMs: data.clientSendPerfMs,
      serverNowMs: Date.now(),
    });
  }

  @SubscribeMessage('queue_join')
  async handleQueueJoin(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { puzzleSize: PuzzleSize; searchId?: string },
  ) {
    const userId = socket.userId;
    const searchId = data?.searchId;
    const fail = (message: string) => socket.emit('error', { code: 'QUEUE_ERROR', message, searchId });
    if (!userId || !PUZZLE_SIZES.includes(data?.puzzleSize)) {
      fail('Sign in and choose a supported puzzle.');
      return;
    }
    const owner = this.matchmakingService.queueOwner(userId);
    if (this.busy(userId) || (owner && owner !== socket.id)) {
      fail('You already have an active game or search in another tab.');
      return;
    }
    if (socket.matchId) socket.leave(socket.matchId);
    socket.matchId = undefined;
    socket.playerNumber = undefined;
    this.cancelRematch(socket, true);
    socket.searchId = searchId;
    try {
      const { accepted, position } = await this.matchmakingService.addToQueue(
        userId, socket.id, data.puzzleSize, searchId,
      );
      if (!accepted || !socket.connected || socket.searchId !== searchId) return;
      socket.emit('queue_joined', { searchId, position, estimatedWait: RANKED_HUMAN_WAIT_MS / 1000 });
    } catch {
      if (socket.searchId === searchId) fail('Could not start the search. Please try again.');
    }
  }

  @SubscribeMessage('queue_leave')
  handleQueueLeave(@ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data?: { searchId?: string }) {
    if (!socket.userId || (data?.searchId && data.searchId !== socket.searchId)) return;
    const searchId = socket.searchId;
    socket.searchId = undefined;
    this.matchmakingService.removeBySocketId(socket.id);
    socket.emit('queue_left', { searchId });
  }

  // ==========================================================================
  // CHAT
  // ==========================================================================

  /**
   * Join the global chat room. Anyone logged-in can read; only WCA-verified
   * accounts (linked WCA id) can send — the reply says which, plus recent
   * history so the room isn't empty on load.
   */
  @SubscribeMessage('chat_join')
  async handleChatJoin(@ConnectedSocket() socket: AuthenticatedSocket) {
    if (!socket.userId) return;
    socket.join('global-chat');

    const user = await this.usersService.findById(socket.userId).catch(() => null);
    const messages = await this.chatService.getRecentMessages().catch(() => []);
    socket.emit('chat_joined', {
      canSend: !!user?.wcaId,
      messages: messages.map((m) => ({
        id: m.id,
        userId: m.userId,
        username: m.username,
        country: m.country,
        text: m.text,
        ts: m.createdAt instanceof Date ? m.createdAt.getTime() : new Date(m.createdAt).getTime(),
      })),
    });
  }

  @SubscribeMessage('chat_leave')
  handleChatLeave(@ConnectedSocket() socket: AuthenticatedSocket) {
    socket.leave('global-chat');
  }

  @SubscribeMessage('chat_send')
  async handleChatSend(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { text: string },
  ) {
    const text = typeof data?.text === 'string' ? data.text.trim().slice(0, CHAT_MAX_LENGTH) : '';
    if (!socket.userId || !text) return { ok: false, message: 'Message not sent.' };
    const user = await this.usersService.findById(socket.userId).catch(() => null);
    if (!user) return { ok: false, message: 'Could not verify your account. Try again.' };
    if (!user.wcaId) return { ok: false, message: 'Link your WCA account to chat.' };

    // Claim the slot after the asynchronous lookup. Two concurrent lookups
    // must never authorize two writes against the same previous timestamp.
    if (!this.reserveChatPost('community:' + user.id)) {
      return { ok: false, message: 'Give it a moment before sending another message.' };
    }
    const saved = await this.chatService
      .saveMessage(user.id, user.username, user.country || null, text)
      .catch(() => null);
    if (!saved) return { ok: false, message: 'Message not saved. Try again.' };

    this.server.to('global-chat').emit('chat_message', {
      id: saved.id,
      userId: user.id,
      username: user.username,
      country: user.country || null,
      text,
      ts: Date.now(),
    });
    return { ok: true };
  }

  /**
   * In-match chat: only between the two live players of an active match,
   * relayed to each player's attached socket (sender gets an echo too so the
   * client renders from one source).
   */
  @SubscribeMessage('match_chat_send')
  handleMatchChatSend(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { text: string },
  ) {
    const match = socket.matchId && this.activeMatches.get(socket.matchId);
    if (!socket.userId || !socket.matchId || !match || match.completed ||
        (socket.userId !== match.player1Id && socket.userId !== match.player2Id)) {
      return { ok: false, message: 'This match has ended.' };
    }
    const text = typeof data?.text === 'string' ? data.text.trim().slice(0, CHAT_MAX_LENGTH) : '';
    if (!text) return { ok: false, message: 'Message not sent.' };
    if (!this.reserveChatPost('match:' + socket.userId)) {
      return { ok: false, message: 'Give it a moment before sending another message.' };
    }

    const message = {
      userId: socket.userId,
      username: socket.username || 'player',
      text,
      ts: Date.now(),
    };
    const isPlayer1 = socket.userId === match.player1Id;
    const opponentId = isPlayer1 ? match.player2Id : match.player1Id;
    socket.emit('match_chat', message);
    this.findMatchSocket(opponentId, socket.matchId)?.emit('match_chat', message);
    return { ok: true };
  }

  /**
   * The match page attaches itself to any live match on mount. With the
   * client's shared socket, returning to /match is no longer a fresh
   * connection, so this replaces the connection-time rejoin in that flow.
   */
  @SubscribeMessage('match_rejoin')
  async handleMatchRejoin(@ConnectedSocket() socket: AuthenticatedSocket) {
    if (!socket.userId) return;
    // Already attached — either the live match flow set matchId on this
    // socket, or the connection handler just resynced it (page reload). Skip
    // so a mount-time rejoin can't duplicate the resync frame.
    if (socket.matchId && this.activeMatches.has(socket.matchId)) return;
    // Explicit rejoin from the match page: take over event routing even if
    // one of the user's other sockets (another tab) is currently attached.
    if (!await this.attachAndResyncMatch(socket, { takeover: true })) {
      socket.emit('match_unavailable', {});
    }
  }

  /**
   * The match page detaches when it unmounts mid-match (user navigated away).
   * Mirrors the disconnect path: notify the opponent and start the abandon
   * grace period — cancelled if the player returns (match_rejoin) before it
   * fires, otherwise the match is forfeited.
   */
  @SubscribeMessage('match_leave')
  handleMatchLeave(@ConnectedSocket() socket: AuthenticatedSocket) {
    if (!socket.matchId || !socket.userId) return;

    const matchId = socket.matchId;
    const match = this.activeMatches.get(matchId);

    // Detach the socket from the match regardless of state.
    socket.leave(matchId);
    socket.matchId = undefined;
    socket.playerNumber = undefined;

    if (!match || match.completed) return;

    const isPlayer1 = socket.userId === match.player1Id;
    const opponentId = isPlayer1 ? match.player2Id : match.player1Id;
    this.findMatchSocket(opponentId, matchId)?.emit('opponent_disconnect', {});

    const forfeitingUserId = socket.userId;
    const abandonTimeout = setTimeout(async () => {
      if (this.activeMatches.get(matchId)) {
        await this.handleForfeit(matchId, forfeitingUserId);
      }
    }, 30000); // Same 30 second grace period as a disconnect

    if (isPlayer1) {
      if (match.player1AbandonTimeout) clearTimeout(match.player1AbandonTimeout);
      match.player1AbandonTimeout = abandonTimeout;
      match.player1Left = true;
    } else {
      if (match.player2AbandonTimeout) clearTimeout(match.player2AbandonTimeout);
      match.player2AbandonTimeout = abandonTimeout;
      match.player2Left = true;
    }
  }

  /**
   * Deliberate, immediate concession — unlike match_leave (which starts the
   * 30s abandon grace period), resigning ends the match right away with a
   * forfeit loss for the resigner.
   */
  @SubscribeMessage('match_resign')
  async handleMatchResign(@ConnectedSocket() socket: AuthenticatedSocket) {
    if (!socket.matchId || !socket.userId) return;
    if (!this.activeMatches.has(socket.matchId)) return;
    await this.handleForfeit(socket.matchId, socket.userId);
  }

  @SubscribeMessage('ready')
  async handleReady(@ConnectedSocket() socket: AuthenticatedSocket) {
    if (!socket.matchId || !socket.userId) return;

    const match = this.activeMatches.get(socket.matchId);
    if (!match || match.completed || !match.player1Done || !match.player2Done) return;

    const isPlayer1 = socket.userId === match.player1Id;
    if (isPlayer1) {
      match.player1Ready = true;
    } else {
      match.player2Ready = true;
    }

    // Notify opponent
    const opponentId = isPlayer1 ? match.player2Id : match.player1Id;
    const opponentSocket = this.findMatchSocket(opponentId, socket.matchId);
    opponentSocket?.emit('opponent_ready', {});

    // If both ready, start next round
    if (match.player1Ready && match.player2Ready) {
      await this.startRound(socket.matchId);
    }
  }

  @SubscribeMessage('move')
  async handleMove(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { seq: number; move: string; tMs: number; solveId?: string },
  ) {
    if (!socket.matchId || !socket.userId) return;

    const match = this.activeMatches.get(socket.matchId);
    if (!match) return;
    // Ignore moves before the first round starts (currentRound 0 is the
    // pre-round setup window) — they'd arm a bogus solve start/timeout with a
    // solveId of matchId:0.
    if (!match.currentRound || match.completed || !data || !Number.isSafeInteger(data.seq) ||
        typeof data.move !== 'string' || !Number.isFinite(data.tMs) ||
        (data.solveId && data.solveId !== socket.matchId + ':' + match.currentRound)) return;
    const serverTs = Date.now();

    const isPlayer1 = socket.userId === match.player1Id;
    // The solve is over for this player — drop trailing accidental inputs
    // (they'd un-solve the cube on the opponent's screen and in the replay).
    if (isPlayer1 ? match.player1Done : match.player2Done) return;
    const isRotation = this.ROTATION_MOVES.includes(data.move);

    // Check if this is the first non-rotation move (starts the solve)
    const playerSolveStartServerMs = isPlayer1 ? match.player1SolveStartServerMs : match.player2SolveStartServerMs;
    let solveJustStarted = false;
    let solveStartServerMs = playerSolveStartServerMs;

    if (!isRotation && !playerSolveStartServerMs) {
      // This is the first non-rotation move - player started solving
      // SERVER decides the authoritative solve start time
      solveStartServerMs = serverTs;

      const matchIdForTimeout = socket.matchId;
      const userIdForTimeout = socket.userId;
      if (isPlayer1) {
        match.player1SolveStartedAt = serverTs;
        match.player1SolveStartServerMs = serverTs;
        match.player1SolveStartMono = performance.now();
        match.player1SolveTimeout = setTimeout(
          () => this.handleSolveTimeout(matchIdForTimeout, userIdForTimeout),
          this.SOLVE_TIMEOUT_MS,
        );
      } else {
        match.player2SolveStartedAt = serverTs;
        match.player2SolveStartServerMs = serverTs;
        match.player2SolveStartMono = performance.now();
        match.player2SolveTimeout = setTimeout(
          () => this.handleSolveTimeout(matchIdForTimeout, userIdForTimeout),
          this.SOLVE_TIMEOUT_MS,
        );
      }
      solveJustStarted = true;
    }

    // Generate solveId for this solve
    const solveId: SolveId = `${socket.matchId}:${match.currentRound}`;

    // Record move in database (convert tMs to clientTs for backward
    // compatibility) WITHOUT blocking the relay — a database round-trip per
    // move (RDS in production) must not sit in the opponent's latency path.
    // recordMove's per-match lock keeps writes ordered, and
    // this handler's synchronous section keeps the relays ordered.
    const clientTs = solveStartServerMs ? solveStartServerMs + data.tMs : serverTs;
    this.matchesService
      .recordMove(socket.matchId, match.currentRound, socket.userId, {
        seq: data.seq,
        move: data.move,
        clientTs,
        serverTs,
      })
      .catch((e) => console.error('recordMove failed:', e));

    // Relay to opponent with relative timestamp for deterministic replay.
    // Route to the socket attached to this match — the opponent may have
    // other tabs/devices connected that must not swallow the moves.
    const opponentId = isPlayer1 ? match.player2Id : match.player1Id;
    const opponentSocket = this.findMatchSocket(opponentId, socket.matchId);

    // If solve just started, emit solve_start event to BOTH players
    if (solveJustStarted) {
      const solveStartData = {
        solveId,
        solveStartServerMs,
        inspectionStartServerMs: match.inspectionStartServerMs,
        inspectionEndServerMs: match.inspectionEndServerMs,
      };

      // Send to the solver (so they have the authoritative start time)
      socket.emit('solve_start', solveStartData);

      // Send to opponent
      if (opponentSocket) {
        opponentSocket.emit('opponent_solve_start', solveStartData);
      }

      // Log solve start (temporary debugging)
      console.log(`[SYNC] Solve started: ${solveId}, solveStartServerMs=${solveStartServerMs}`);
    }

    // Relay move to opponent with tMs for deterministic replay
    opponentSocket?.emit('opponent_move', {
      solveId,
      seq: data.seq,
      move: data.move,
      tMs: data.tMs, // Relative timestamp from solve start
    });
  }

  @SubscribeMessage('solve_complete')
  async handleSolveComplete(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { timeMs: number | null; solvedMoveCount?: number; solveId?: string },
  ) {
    if (!socket.matchId || !socket.userId) return;

    const match = this.activeMatches.get(socket.matchId);
    if (!match) return;

    const isPlayer1 = socket.userId === match.player1Id;

    if (!match.currentRound || match.completed ||
        (data?.solveId && data.solveId !== socket.matchId + ':' + match.currentRound)) return;
    // Idempotency fast-path: once this player is done for the round, drop any
    // duplicate/replayed solve_complete before it can double-score. (The
    // service layer also guards this under the round lock.)
    if (isPlayer1 ? match.player1Done : match.player2Done) return;

    // Clear solve timeout for this player
    if (isPlayer1 && match.player1SolveTimeout) {
      clearTimeout(match.player1SolveTimeout);
      match.player1SolveTimeout = undefined;
    } else if (!isPlayer1 && match.player2SolveTimeout) {
      clearTimeout(match.player2SolveTimeout);
      match.player2SolveTimeout = undefined;
    }

    const opponentId = isPlayer1 ? match.player2Id : match.player1Id;
    const opponentSocket = this.findMatchSocket(opponentId, socket.matchId);

    // A null time means the cube was NOT solved when the timer stopped — that
    // is a DNF, not a completed solve. (Previously the server "helpfully"
    // computed a time and marked it completed, so stopping on an unsolved
    // cube could win rounds.)
    if (isPlayer1) match.player1Done = true;
    else match.player2Done = true;

    const solvedMoveCount =
      typeof data?.solvedMoveCount === 'number' && data.solvedMoveCount >= 0
        ? Math.floor(data.solvedMoveCount)
        : null;

    // An impossible client time (NaN / Infinity / non-positive) is not a real
    // solve — treat it as a DNF rather than storing a fabricated value or
    // letting NaN slip past the clamp below (NaN < x is always false) and
    // poison averages.
    if (data?.timeMs != null && (!Number.isFinite(data.timeMs) || data.timeMs <= 0)) {
      data.timeMs = null;
    }

    if (data?.timeMs == null) {
      const result = await this.matchesService.recordDNF(
        socket.matchId,
        match.currentRound,
        socket.userId,
      );
      if (!result) return;

      socket.emit('my_solve_time', { timeMs: null });
      opponentSocket?.emit('opponent_done', { timeMs: null });

      if (result.roundComplete) {
        await this.handleRoundComplete(socket.matchId, match, result);
      }
      return;
    }

    // Validate the client-reported time against the server-observed solve
    // window (solve start is server-authoritative, stamped at the first
    // non-rotation move). A client can't be meaningfully FASTER than the
    // server's own observation — clamp gross spoofs; leave slower times
    // alone (network delay only ever inflates the server window).
    let timeMs = data.timeMs;
    const solveStartMono = isPlayer1 ? match.player1SolveStartMono : match.player2SolveStartMono;
    if (solveStartMono != null) {
      const serverElapsedMs = performance.now() - solveStartMono;
      if (timeMs < serverElapsedMs - 5000) {
        console.warn(
          `[ANTICHEAT] ${socket.userId} reported ${timeMs}ms but the server observed ~${serverElapsedMs}ms — clamping`,
        );
        timeMs = serverElapsedMs;
      }
    }

    const result = await this.matchesService.recordSolveComplete(
      socket.matchId,
      match.currentRound,
      socket.userId,
      timeMs,
      solvedMoveCount,
    );

    if (!result) return;

    // Send the SAME time to BOTH players
    socket.emit('my_solve_time', { timeMs: result.timeMs });

    // Notify opponent of completion with the SAME time (and the true move
    // count so their view trims trailing accidental inputs)
    opponentSocket?.emit('opponent_done', { timeMs: result.timeMs, moveCount: solvedMoveCount });

    // Check if round is complete
    if (result.roundComplete) {
      await this.handleRoundComplete(socket.matchId, match, result);
    }
  }

  private cancelRematch(socket: AuthenticatedSocket, alsoDecline = false) {
    const id = socket.rematchId ?? (alsoDecline ? socket.lastMatchId : undefined);
    socket.rematchId = undefined;
    if (!id) return;
    const request = this.rematches.get(id);
    if (!request || (!alsoDecline && request.player.id !== socket.id)) return;
    clearTimeout(request.timer);
    this.rematches.delete(id);
    request.player.rematchId = undefined;
    for (const userId of [request.player.userId, request.player.lastOpponentId]) {
      if (!userId) continue;
      for (const player of this.findAllSocketsByUserId(userId)) {
        if (player.lastMatchId === id) player.emit('rematch_closed', { matchId: id });
      }
    }
  }

  @SubscribeMessage('rematch_cancel')
  handleCancelRematch(@ConnectedSocket() socket: AuthenticatedSocket, @MessageBody() data?: { matchId?: string }) {
    if (data?.matchId && data.matchId !== socket.lastMatchId) return;
    this.cancelRematch(socket, true);
  }

  @SubscribeMessage('rematch')
  async handleRematch(@ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data?: { matchId?: string }) {
    const { userId, lastOpponentId: other, lastMatchId: id, lastPuzzle: puzzle } = socket;
    const fail = () => socket.emit('error', { code: 'REMATCH_ERROR', message: 'Rematch unavailable. Find a new opponent instead.' });
    // These references were set by the server at settlement, independent of
    // the short lifetime of the completed match in the live play map.
    if (!userId || !other || !id || !puzzle || (data?.matchId && data.matchId !== id) ||
        this.busy(userId) || this.busy(other) || this.matchmakingService.queueOwner(other) ||
        this.matchmakingService.queueOwner(userId)) {
      fail(); return;
    }
    const existing = this.rematches.get(id);
    if (existing?.player.id === socket.id) return;
    if (existing) {
      const first = existing.player;
      if (!first.connected || first.userId !== other || first.lastOpponentId !== userId || first.rematchId !== id) {
        this.cancelRematch(first);
        fail(); return;
      }
      clearTimeout(existing.timer);
      this.rematches.delete(id);
      first.rematchId = undefined;
      await this.createMatch({userId: other, socketId: first.id}, {userId, socketId: socket.id}, puzzle, 'rematch');
      return;
    }
    const target = this.findAllSocketsByUserId(other).find(s => s.connected && s.lastMatchId === id);
    if (!target) { fail(); return; }
    socket.rematchId = id;
    const timer = setTimeout(() => this.cancelRematch(socket), 30000);
    this.rematches.set(id, { player: socket, timer });
    socket.emit('rematch_waiting', { matchId: id });
    target.emit('rematch_invite', { matchId: id });
  }

  @SubscribeMessage('requeue')
  async handleRequeue(@ConnectedSocket() socket: AuthenticatedSocket) {
    this.cancelRematch(socket, true);
    return this.handleQueueJoin(socket, { puzzleSize: socket.lastPuzzle ?? '3x3' });
  }

  @SubscribeMessage('challenge_create')
  async handleChallengeCreate(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { puzzleSize: PuzzleSize; targetUsername?: string },
  ) {
    if (!socket.userId) {
      socket.emit('error', { code: 'NOT_AUTHENTICATED', message: 'Not authenticated' });
      return;
    }

    if (this.busy(socket.userId) || this.matchmakingService.queueOwner(socket.userId)) {
      socket.emit('error', { code: 'IN_MATCH', message: 'Finish the current game or search first.' });
      return;
    }

    if (!PUZZLE_SIZES.includes(data?.puzzleSize)) {
      socket.emit('error', { code: 'CHALLENGE_ERROR', message: 'Choose a supported puzzle.' });
      return;
    }
    const attempt = Symbol();
    socket.challengeAttempt = attempt;
    // Direct challenge: resolve the target and require them online — the
    // point is a knock on their door, not a dead link.
    let target: { userId: string; username: string } | null = null;
    let targetSockets: AuthenticatedSocket[] = [];
    if (data.targetUsername) {
      if (typeof data.targetUsername !== 'string') {
        socket.emit('error', { code: 'TARGET_NOT_FOUND', message: 'Enter a username.' });
        return;
      }
      const targetUser = await this.usersService.findByUsername(data.targetUsername).catch(() => null);
      if (socket.challengeAttempt !== attempt || !socket.connected) return;
      if (!targetUser) {
        socket.emit('error', { code: 'TARGET_NOT_FOUND', message: 'No player with that username' });
        return;
      }
      if (targetUser.id === socket.userId) {
        socket.emit('error', { code: 'CANNOT_CHALLENGE_SELF', message: 'You cannot challenge yourself' });
        return;
      }
      if (this.busy(targetUser.id) || this.matchmakingService.queueOwner(targetUser.id)) {
        socket.emit('error', { code: 'TARGET_BUSY', message: 'That player is already playing or searching.' });
        return;
      }
      targetSockets = this.findAllSocketsByUserId(targetUser.id);
      if (targetSockets.length === 0) {
        socket.emit('error', {
          code: 'TARGET_OFFLINE',
          message: `${targetUser.username} isn't online right now`,
        });
        return;
      }
      target = { userId: targetUser.id, username: targetUser.username };
    }

    try {
      const challenge = await this.matchmakingService.createChallenge(
        socket.userId,
        socket.id,
        data.puzzleSize,
        target,
      );

      if (!socket.connected || socket.challengeAttempt !== attempt || this.busy(socket.userId) ||
          this.matchmakingService.queueOwner(socket.userId)) {
        this.matchmakingService.deleteChallenge(challenge.code);
        return;
      }
      socket.emit('challenge_created', {
        code: challenge.code,
        puzzleSize: challenge.puzzleSize,
        targetUsername: challenge.targetUsername ?? null,
        expiresAt: challenge.createdAt + 10 * 60 * 1000,
      });

      // Knock on every tab the target has open.
      for (const ts of targetSockets) {
        ts.emit('challenge_incoming', {
          code: challenge.code,
          expiresAt: challenge.createdAt + 10 * 60 * 1000,
          puzzleSize: challenge.puzzleSize,
          from: {
            id: challenge.creatorId,
            username: challenge.creatorUsername,
            mmr: challenge.creatorMmr,
            league: challenge.creatorLeague,
            country: challenge.creatorCountry,
          },
        });
      }
    } catch (error) {
      socket.emit('error', { code: 'CHALLENGE_ERROR', message: 'Failed to create challenge' });
    }
  }

  /** Target of a direct challenge turns it down: remove it, tell the creator. */
  @SubscribeMessage('challenge_decline')
  handleChallengeDecline(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { code: string },
  ) {
    if (!socket.userId || !data?.code) return;
    if (typeof data?.code !== 'string' || !/^[a-z0-9]{6}$/i.test(data.code)) {
      socket.emit('error', { code: 'CHALLENGE_ERROR', message: 'Enter a six-character challenge code.' });
      return;
    }
    const challenge = this.matchmakingService.getChallenge(data.code);
    if (!challenge || challenge.targetUserId !== socket.userId) return;

    this.matchmakingService.deleteChallenge(data.code);
    for (const target of this.findAllSocketsByUserId(socket.userId)) {
      target.emit('challenge_revoked', { code: challenge.code });
    }
    const socketsMap = this.server?.sockets as unknown as Map<string, Socket>;
    const creatorSocket = (socketsMap?.get(challenge.creatorSocketId) ??
      this.findSocketByUserId(challenge.creatorId)) as AuthenticatedSocket | undefined;
    creatorSocket?.emit('challenge_declined', { username: socket.username || 'Player' });
  }

  @SubscribeMessage('challenge_cancel')
  handleChallengeCancel(@ConnectedSocket() socket: AuthenticatedSocket) {
    if (socket.userId) {
      socket.challengeAttempt = undefined;
      const deleted = this.matchmakingService.deleteChallengeByCreator(socket.userId, socket.id);
      socket.emit('challenge_cancelled', {});
      // Dismiss any incoming-challenge banners the targets are looking at.
      for (const ch of deleted) {
        if (!ch.targetUserId) continue;
        for (const ts of this.findAllSocketsByUserId(ch.targetUserId)) {
          ts.emit('challenge_revoked', { code: ch.code });
        }
      }
    }
  }

  @SubscribeMessage('challenge_join')
  async handleChallengeJoin(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { code: string },
  ) {
    if (!socket.userId) {
      socket.emit('error', { code: 'NOT_AUTHENTICATED', message: 'Not authenticated' });
      return;
    }

    if (this.busy(socket.userId) || this.matchmakingService.queueOwner(socket.userId)) {
      socket.emit('error', { code: 'IN_MATCH', message: 'Finish the current game or search first.' });
      return;
    }

    if (typeof data?.code !== 'string' || !/^[a-z0-9]{6}$/i.test(data.code)) {
      socket.emit('error', { code: 'CHALLENGE_ERROR', message: 'Enter a six-character challenge code.' });
      return;
    }
    const challenge = this.matchmakingService.getChallenge(data.code);
    if (!challenge) {
      socket.emit('error', { code: 'CHALLENGE_NOT_FOUND', message: 'Challenge not found or expired' });
      return;
    }

    if (challenge.creatorId === socket.userId) {
      socket.emit('error', { code: 'CANNOT_JOIN_OWN', message: 'Cannot join your own challenge' });
      return;
    }

    if (challenge.targetUserId && challenge.targetUserId !== socket.userId) {
      socket.emit('error', {
        code: 'CHALLENGE_NOT_FOUND',
        message: 'This challenge was sent to another player',
      });
      return;
    }

    // Resolve the creator's socket: prefer the exact socket that created the
    // challenge (the tab sitting on the challenge page) — the creator may
    // have OTHER live sockets (background tabs, another device) that must not
    // receive the match. Fall back to their newest socket if the creating
    // socket reconnected while waiting.
    const socketsMapForCreator = this.server?.sockets as unknown as Map<string, Socket>;
    const creatorSocket = (socketsMapForCreator?.get(challenge.creatorSocketId) ??
      this.findSocketByUserId(challenge.creatorId)) as AuthenticatedSocket | undefined;
    if (!creatorSocket) {
      this.matchmakingService.deleteChallenge(data.code);
      socket.emit('error', {
        code: 'CHALLENGE_NOT_FOUND',
        message: 'Challenge creator is no longer online',
      });
      return;
    }
    if (this.busy(challenge.creatorId) || this.matchmakingService.queueOwner(challenge.creatorId)) {
      socket.emit('error', {
        code: 'CHALLENGE_NOT_FOUND',
        message: 'Challenge creator is currently in another match',
      });
      return;
    }

    // Consume the invitation before the first database read. Invitees never
    // enter the public queue, even momentarily.
    this.matchmakingService.deleteChallenge(data.code);
    if (challenge.targetUserId) {
      for (const target of this.findAllSocketsByUserId(challenge.targetUserId)) {
        if (target.id !== socket.id) target.emit('challenge_revoked', { code: challenge.code });
      }
    }
    await this.createMatch(
      { userId: challenge.creatorId, socketId: creatorSocket.id },
      { userId: socket.userId, socketId: socket.id },
      challenge.puzzleSize, 'challenge',
    );
  }

  // ==========================================================================
  // SOLO MODE HANDLERS
  // ==========================================================================

  @SubscribeMessage('recording_resume')
  async resumeRecording(@ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { mode: 'race' | 'solo'; id: string; round: number; phase: string }) {
    if (!socket.userId || !data?.id || socket.matchId || socket.ghostRaceId || socket.soloSessionId) return;
    const race = data.mode === 'race' ? this.activeGhostRaces.get(data.id) : undefined;
    const solo = data.mode === 'solo' ? this.activeSoloSessions.get(data.id) : undefined;
    const state = race ?? solo;
    const owner = race?.racerId ?? solo?.userId;
    if (!state?.disconnectTimer || owner !== socket.userId || race?.abandoned) {
      // A result may already have been committed just before transport loss.
      if (data.mode === 'race') {
        const result = await this.soloService?.getSettledResult(socket.userId, data.id);
        if (result) {
          socket.emit('ghost_race_end', { raceId: data.id, ...result });
          return;
        }
      }
      socket.emit('error', { code: 'SESSION_ENDED', message: 'The session ended while you were offline. Check your profile for results.' });
      return;
    }
    clearTimeout(state.disconnectTimer);
    state.disconnectTimer = undefined;
    socket.identifiedRounds = true;
    if (race) socket.ghostRaceId = data.id;
    else socket.soloSessionId = data.id;
    const prefix = race ? 'ghost_race' : 'solo';
    if (state.roundMessage && state.currentRound !== data.round) {
      socket.emit(prefix + '_round_start', state.roundMessage);
    }
    if (state.resultMessage && data.phase !== 'round_complete') {
      socket.emit(prefix + '_solve_result', state.resultMessage);
    } else if (!state.resultMessage && state.solveStartedAt != null) {
      socket.emit(prefix + '_inspection_end', { solveStartsAt: state.solveStartedAt, round: state.currentRound });
    }
    socket.emit('recording_resumed', { id: data.id, round: state.currentRound });
    if (race && race.currentRound === 0) await this.startGhostRaceRound(data.id);
  }

  @SubscribeMessage('solo_start')
  async handleSoloStart(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { puzzleSize: PuzzleSize; identifiedRounds?: boolean },
  ) {
    if (!socket.userId) {
      socket.emit('error', { code: 'NOT_AUTHENTICATED', message: 'Not authenticated' });
      return;
    }

    if (socket.startingSession || this.busy(socket.userId) || this.matchmakingService.queueOwner(socket.userId)) {
      socket.emit('error', { code: 'IN_MATCH', message: 'Already in a match or solo session' });
      return;
    }

    if (!this.soloService) {
      socket.emit('error', { code: 'SOLO_NOT_AVAILABLE', message: 'Solo mode is not available' });
      return;
    }

    try {
      if (!PUZZLE_SIZES.includes(data.puzzleSize)) throw new Error('Invalid puzzle');
      socket.startingSession = true;
      this.pairing.add(socket.userId);
      socket.identifiedRounds = !!data.identifiedRounds;
      const session = await this.soloService.createSession(socket.userId, data.puzzleSize);
      if (!socket.connected) {
        await this.soloService.abandonSession(session.id);
        return;
      }
      socket.soloSessionId = session.id;

      this.activeSoloSessions.set(session.id, {
        userId: socket.userId,
        currentRound: 0,
        totalRounds: session.totalRounds,
      });

      socket.emit('solo_started', {
        sessionId: session.id,
        puzzleSize: session.puzzleSize,
        totalRounds: session.totalRounds,
      });

      await this.startSoloRound(session.id);
    } catch {
      socket.emit('error', { code: 'SOLO_ERROR', message: 'Could not start the recording. Try again.' });
    } finally {
      socket.startingSession = false;
      this.pairing.delete(socket.userId);
    }
  }

  private startSoloClock(sessionId: string) {
    const session = this.activeSoloSessions.get(sessionId);
    if (!session || session.phase !== 'active' || session.solveStartedAtMono != null) return;
    if (session.inspectionTimer) clearTimeout(session.inspectionTimer);
    const now = Date.now();
    const start = Math.min(now, (session.inspectionStart ?? now) + INSPECTION_DURATION_MS);
    session.solveStartedAt = start;
    session.solveStartedAtMono = performance.now() - (now - start);
    const round = session.currentRound;
    session.solveTimeout = setTimeout(() => this.handleSoloSolveTimeout(sessionId, round),
      Math.max(0, this.SOLVE_TIMEOUT_MS - (now - start)));
    void this.soloService?.startSolving(sessionId, round, start).catch(() => {
      // The batched completion also supplies its start time.
    });
  }

  @SubscribeMessage('solo_clock_start')
  handleSoloClock(@ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { sessionId: string; round: number }) {
    if (!socket.soloSessionId || data?.sessionId !== socket.soloSessionId) return;
    const session = this.activeSoloSessions.get(socket.soloSessionId);
    if (!session || session.userId !== socket.userId || session.currentRound !== data.round) return;
    this.startSoloClock(socket.soloSessionId);
  }

  @SubscribeMessage('solo_move')
  async handleSoloMove(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { seq: number; move: string; clientTs: number },
  ) {
    if (!socket.soloSessionId || !socket.userId || !this.soloService) return;

    const session = this.activeSoloSessions.get(socket.soloSessionId);
    if (!session || session.phase !== 'active' || socket.identifiedRounds) return;
    const serverTs = Date.now();
    if (!this.ROTATION_MOVES.includes(data.move)) this.startSoloClock(socket.soloSessionId);
    await this.soloService.recordMove(
      socket.soloSessionId,
      session.currentRound,
      { seq: data.seq, move: data.move, clientTs: data.clientTs, serverTs },
    );
  }

  @SubscribeMessage('solo_complete')
  async handleSoloComplete(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data?: {
      sessionId?: string; round?: number; isDnf?: boolean; timeMs?: number;
      moves?: Array<{ seq: number; move: string; tMs: number }>;
    },
  ) {
    const id = socket.soloSessionId;
    if (!id || !socket.userId || !this.soloService) return;
    const session = this.activeSoloSessions.get(id);
    if (!session || session.userId !== socket.userId || session.phase !== 'active') return;
    const round = session.currentRound;
    if ((socket.identifiedRounds || data?.sessionId != null || data?.round != null) &&
        (data?.sessionId !== id || data?.round !== round)) return;
    session.phase = 'saving';
    if (session.solveTimeout) clearTimeout(session.solveTimeout);
    if (session.inspectionTimer) clearTimeout(session.inspectionTimer);
    try {
      const now = Date.now();
      const moves = Array.isArray(data?.moves) ? data.moves
        .filter(m => typeof m?.move === 'string' && Number.isSafeInteger(m.seq) && Number.isFinite(m.tMs))
        .sort((a,b) => a.seq - b.seq)
        .map(m => ({ ...m, clientTs: (session.inspectionStart ?? now) + m.tMs, serverTs: now })) : [];
      let timeMs = data?.timeMs;
      if (timeMs != null && session.solveStartedAtMono != null) {
        const elapsed = performance.now() - session.solveStartedAtMono;
        if (timeMs < elapsed - 5000) timeMs = Math.round(elapsed);
      }
      const result = await this.soloService.recordSolveComplete(id, round, !!data?.isDnf, moves, timeMs);
      if (!result || this.activeSoloSessions.get(id) !== session) return;
      session.phase = 'result';
      session.resultMessage = {
        sessionId: id, round, timeMs: result.timeMs, completedRounds: round, totalRounds: session.totalRounds,
      };
      socket.emit('solo_solve_result', session.resultMessage);
      if (result.isSessionComplete) {
        await this.handleSoloSessionComplete(id);
      } else if (!socket.identifiedRounds) {
        // Older clients do not have a Next solve control.
        session.nextRoundTimer = setTimeout(() => this.startSoloRound(id, round), 3000);
      }
    } catch {
      await this.handleSoloAbandon(socket);
      socket.emit('error', { code: 'SOLO_ERROR', message: 'Recording interrupted. Please start a new set.' });
    }
  }

  @SubscribeMessage('solo_next')
  async handleSoloNext(@ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { sessionId: string; round: number }) {
    if (!socket.soloSessionId || data?.sessionId !== socket.soloSessionId || !data.round) return;
    await this.startSoloRound(socket.soloSessionId, data.round);
  }

  @SubscribeMessage('solo_abandon')
  async handleSoloAbandon(@ConnectedSocket() socket: AuthenticatedSocket) {
    if (!socket.soloSessionId || !this.soloService) return;

    const session = this.activeSoloSessions.get(socket.soloSessionId);
    if (session) {
      if (session.inspectionTimer) clearTimeout(session.inspectionTimer);
      if (session.solveTimeout) clearTimeout(session.solveTimeout);
    }

    if (session?.nextRoundTimer) clearTimeout(session.nextRoundTimer);
    const id = socket.soloSessionId;
    this.activeSoloSessions.delete(id);
    socket.soloSessionId = undefined;
    await this.soloService.abandonSession(id);

    socket.emit('solo_abandoned', {});
  }

  private async startSoloRound(sessionId: string, previousRound = 0) {
    const session = this.activeSoloSessions.get(sessionId);
    if (!session || !this.soloService || previousRound !== session.currentRound ||
        (previousRound !== 0 && session.phase !== 'result') || session.phase === 'starting' ||
        previousRound >= session.totalRounds) return;
    const socket = this.findSocketBySoloSession(sessionId) as AuthenticatedSocket | undefined;
    if (!socket) return;
    session.phase = 'starting';
    if (session.nextRoundTimer) clearTimeout(session.nextRoundTimer);
    session.solveStartedAt = session.solveStartedAtMono = undefined;
    const round = previousRound + 1;
    try {
      const solve = await this.soloService.startRound(sessionId, round);
      if (!solve || this.activeSoloSessions.get(sessionId) !== session) return;
      const inspectionStartsAt = Date.now() + 500;
      session.currentRound = round;
      session.phase = 'active';
      session.inspectionStart = inspectionStartsAt;
      session.resultMessage = undefined;
      session.roundMessage = {
        sessionId, round, totalRounds: session.totalRounds, scramble: solve.scramble, inspectionStartsAt,
      };
      socket.emit('solo_round_start', session.roundMessage);
      session.inspectionTimer = setTimeout(
        () => this.handleSoloInspectionEnd(sessionId, round), INSPECTION_DURATION_MS + 500,
      );
    } catch {
      await this.handleSoloAbandon(socket);
      socket.emit('error', { code: 'SOLO_ERROR', message: 'Could not start the next solve.' });
    }
  }

  private handleSoloInspectionEnd(sessionId: string, round?: number) {
    const session = this.activeSoloSessions.get(sessionId);
    if (!session || session.phase !== 'active' || session.solveStartedAt != null ||
        (round != null && session.currentRound !== round)) return;
    this.startSoloClock(sessionId);
    this.findSocketBySoloSession(sessionId)?.emit('solo_inspection_end', {
      sessionId, round: session.currentRound, solveStartsAt: session.solveStartedAt,
    });
  }

  private async handleSoloSolveTimeout(sessionId: string, round: number) {
    const session = this.activeSoloSessions.get(sessionId);
    const socket = this.findSocketBySoloSession(sessionId) as AuthenticatedSocket | undefined;
    if (!socket || !session || session.currentRound !== round || session.phase !== 'active') return;
    socket.emit('solo_dnf', { reason: 'timeout' });
    await this.handleSoloComplete(socket, { sessionId, round, isDnf: true });
  }

  private async handleSoloSessionComplete(sessionId: string) {
    const session = this.activeSoloSessions.get(sessionId);
    if (!session || !this.soloService) return;

    // Clear timers
    if (session.inspectionTimer) clearTimeout(session.inspectionTimer);
    if (session.solveTimeout) clearTimeout(session.solveTimeout);

    const result = await this.soloService.completeSession(sessionId);

    const socket = this.findSocketBySoloSession(sessionId);
    if (socket) {
      socket.emit('solo_end', {
        solves: result.solves,
        averageTime: result.averageTime,
      });
      (socket as AuthenticatedSocket).soloSessionId = undefined;
    }

    this.activeSoloSessions.delete(sessionId);
  }

  private findSocketBySoloSession(sessionId: string): Socket | undefined {
    if (!this.server) return undefined;

    const socketsMap = this.server.sockets as unknown as Map<string, Socket>;
    for (const [, socket] of socketsMap) {
      if ((socket as AuthenticatedSocket).soloSessionId === sessionId) {
        return socket;
      }
    }
    return undefined;
  }

  // ==========================================================================
  // GHOST RACE HANDLERS
  // ==========================================================================

  @SubscribeMessage('ghost_race_start')
  async handleGhostRaceStart(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { puzzleSize: PuzzleSize; opponentId?: string; identifiedRounds?: boolean },
  ) {
    if (!socket.userId) {
      socket.emit('error', { code: 'NOT_AUTHENTICATED', message: 'Not authenticated' });
      return;
    }

    if (socket.startingSession || this.busy(socket.userId) || this.matchmakingService.queueOwner(socket.userId)) {
      socket.emit('error', { code: 'IN_MATCH', message: 'Already in a match or session' });
      return;
    }

    if (!this.soloService) {
      socket.emit('error', { code: 'GHOST_NOT_AVAILABLE', message: 'Ghost mode is not available' });
      return;
    }

    try {
      // Find a ghost to race against (from specific user if opponentId provided)
      if (!PUZZLE_SIZES.includes(data.puzzleSize)) throw new Error('Invalid puzzle');
      socket.startingSession = true;
      this.pairing.add(socket.userId);
      socket.identifiedRounds = !!data.identifiedRounds;
      const ghostData = data.opponentId
        ? await this.soloService.findGhostFromUser(socket.userId, data.opponentId, data.puzzleSize)
        : await this.soloService.findGhostToRace(socket.userId, data.puzzleSize);

      if (!ghostData) {
        if (data.opponentId) {
          socket.emit('error', {
            code: 'NO_GHOSTS',
            message:
              "No available ghosts from this player — you may have already seen all of their scrambles!",
          });
        } else {
          // End of the ranked hierarchy: no human, no unseen ghost near your
          // rating. Instead of a synthetic pace bot, the player records an
          // set of 5 solves on fresh scrambles — creating a ghost for others.
          socket.emit('ghost_race_unavailable', {
            message: 'No unseen ghosts near your rating — record 5 solves for others to race!',
          });
        }
        return;
      }

      if (socket.connected) this.beginGhostRace(socket, data.puzzleSize, ghostData);
    } catch (error) {
      console.error('Ghost race start error:', error);
      socket.emit('error', { code: 'GHOST_ERROR', message: 'Failed to start ghost race' });
    } finally {
      socket.startingSession = false;
      this.pairing.delete(socket.userId);
    }
  }

  private startGhostClock(raceId: string) {
    const race = this.activeGhostRaces.get(raceId);
    if (!race || race.settling || race.solveStartedAtMono != null ||
        race.userTimes.length >= race.currentRound) return;
    if (race.inspectionTimer) clearTimeout(race.inspectionTimer);
    const now = Date.now();
    const start = Math.min(now, (race.roundInspectionStartMs ?? now) + INSPECTION_DURATION_MS);
    race.solveStartedAt = start;
    race.solveStartedAtMono = performance.now() - (now - start);
    const round = race.currentRound;
    race.solveTimeout = setTimeout(() => this.handleGhostRaceSolveTimeout(raceId, round),
      Math.max(0, this.SOLVE_TIMEOUT_MS - (now - start)));
  }

  @SubscribeMessage('ghost_race_move')
  async handleGhostRaceMove(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data: { seq: number; move: string; clientTs: number; raceId?: string; round?: number },
  ) {
    if (!socket.ghostRaceId || !socket.userId) return;

    const race = this.activeGhostRaces.get(socket.ghostRaceId);
    if (!race || race.settling || race.userTimes.length >= race.currentRound || !data?.move ||
        !Number.isSafeInteger(data.seq) || race.currentMoves.some(m => m.seq === data.seq)) return;
    if ((socket.identifiedRounds || data.raceId != null || data.round != null) &&
        (data.raceId !== socket.ghostRaceId || data.round !== race.currentRound)) return;
    const serverTs = Date.now();
    if (!this.ROTATION_MOVES.includes(data.move)) this.startGhostClock(socket.ghostRaceId);

    // Record the racer's move (inspection-relative tMs, the ghost replay
    // format) — their race becomes a ghost for others when it finishes.
    race.currentMoves.push({
      seq: data.seq,
      move: data.move,
      clientTs: data.clientTs ?? serverTs,
      serverTs,
      tMs: race.roundInspectionStartMs ? serverTs - race.roundInspectionStartMs : 0,
    });
  }

  @SubscribeMessage('ghost_race_complete')
  async handleGhostRaceComplete(
    @ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data?: { isDnf?: boolean; solvedMoveCount?: number; raceId?: string; round?: number },
  ) {
    if (!socket.ghostRaceId || !socket.userId || !this.soloService) return;

    const race = this.activeGhostRaces.get(socket.ghostRaceId);
    if (!race) return;

    if ((socket.identifiedRounds || data?.raceId != null || data?.round != null) &&
        (data?.raceId !== socket.ghostRaceId || data?.round !== race.currentRound)) return;
    // One result per round. Drop duplicates (and completes arriving between or
    // before rounds) so userTimes can't be pushed twice or misaligned against
    // ghostTimes, and so the final round can't trigger settlement more than once.
    if (race.settling || race.userTimes.length >= race.currentRound) return;

    // Clear solve timeout
    if (race.solveTimeout) {
      clearTimeout(race.solveTimeout);
      race.solveTimeout = undefined;
    }

    // Clear the round's inspection timer — completing during inspection would
    // otherwise leave it armed to fire a bogus inspection_end into the results
    // screen or the next round (phantom running timer on a solved cube).
    if (race.inspectionTimer) {
      clearTimeout(race.inspectionTimer);
      race.inspectionTimer = undefined;
    }

    // Calculate user's time (server-observed). Stopping on an UNSOLVED cube
    // is a DNF — otherwise instantly stopping the timer would beat the ghost.
    let userTime =
      data?.isDnf || race.solveStartedAtMono == null
        ? null
        : Math.round(performance.now() - race.solveStartedAtMono);
    // A non-positive time is a clock/ordering artifact, not a solve — treat
    // it as a DNF rather than scoring (or snapshotting) an impossible time.
    if (userTime !== null && userTime <= 0) {
      console.warn(`[GHOST] impossible userTime ${userTime}ms for race ${socket.ghostRaceId} — recording DNF`);
      userTime = null;
    }
    race.userTimes.push(userTime);

    // Snapshot the racer's solve — their race doubles as a ghost recording.
    const ghostSolveForRound = race.ghostSolves[race.currentRound - 1];
    if (ghostSolveForRound) {
      // Drop accidental trailing inputs typed as the solve ended — the ghost
      // recording must end at the true finishing state.
      if (
        typeof data?.solvedMoveCount === 'number' &&
        data.solvedMoveCount >= 0 &&
        data.solvedMoveCount < race.currentMoves.length
      ) {
        race.currentMoves = race.currentMoves.slice(0, Math.floor(data.solvedMoveCount));
      }

      race.userSolves.push({
        roundNumber: race.currentRound,
        scramble: ghostSolveForRound.scramble,
        timeMs: userTime,
        moves: race.currentMoves,
        inspectionStartAt: race.roundInspectionStartMs ? new Date(race.roundInspectionStartMs) : null,
        solveStartAt: race.solveStartedAt ? new Date(race.solveStartedAt) : null,
      });
      race.currentMoves = [];
    }

    const ghostTime = race.ghostTimes[race.currentRound - 1];
    const userWonRound = userTime !== null && (ghostTime === null || userTime < ghostTime);

    race.resultMessage = {
      raceId: socket.ghostRaceId,
      outcome: userTime === ghostTime ? 'draw' : userWonRound ? 'win' : 'loss',
      round: race.currentRound,
      userTime,
      ghostTime,
      userWonRound,
      completedRounds: race.currentRound,
      totalRounds: race.totalRounds,
    };
    socket.emit('ghost_race_solve_result', race.resultMessage);

    if (race.currentRound >= race.totalRounds) {
      await this.finishGhostRace(socket.ghostRaceId);
    }
    // Don't auto-start next round - wait for client to request it
    // (after ghost replay finishes or user skips)
  }

  @SubscribeMessage('ghost_race_skip')
  async handleGhostRaceSkip(@ConnectedSocket() socket: AuthenticatedSocket,
    @MessageBody() data?: { raceId?: string; round?: number }) {
    const id = socket.ghostRaceId;
    if (!id || !socket.userId) return;
    const race = this.activeGhostRaces.get(id);
    if (!race || race.settling || !race.currentRound || race.userTimes.length !== race.currentRound) return;
    if ((socket.identifiedRounds || data?.raceId != null || data?.round != null) &&
        (data?.raceId !== id || data?.round !== race.currentRound)) return;
    if (race.currentRound < race.totalRounds) await this.startGhostRaceRound(id, race.currentRound);
  }

  @SubscribeMessage('ghost_race_abandon')
  async handleGhostRaceAbandon(@ConnectedSocket() socket: AuthenticatedSocket) {
    const id = socket.ghostRaceId;
    if (!id || !this.soloService) return;
    const race = this.activeGhostRaces.get(id);
    if (!race || race.settling) return;
    // The final answer may already have committed while the device disconnected.
    if (race.userTimes.length < race.totalRounds) race.abandoned = true;
    await this.finishGhostRace(id);
  }

  // Set up and kick off a ghost race for a socket. Used both by the explicit
  // ghost_race_start handler and by the ranked matchmaker's ghost fallback.
  private beginGhostRace(
    socket: AuthenticatedSocket,
    puzzleSize: PuzzleSize,
    ghostData: {
      ghostSession: {
        id: string;
        mmrAtRecording?: number;
        totalRounds?: number;
        solves?: Array<{
          roundNumber: number;
          scramble: string;
          timeMs: number | null;
          moves?: any[];
          inspectionStartAt?: Date;
          solveStartAt?: Date;
        }>;
      };
      ghostUser: {
        id: string;
        username: string;
        country: string | null;
        gamesPlayed: number;
        gamesWon: number;
        cubeColors?: Record<string, string> | null;
        cubeLogo?: string | null;
      };
      isOldGhost: boolean;
      isSeed?: boolean;
    },
  ) {
    if (!socket.userId) return;
    const { ghostSession, ghostUser, isOldGhost } = ghostData;

    if (Array.from(this.activeGhostRaces.values()).some(race => race.racerId === socket.userId)) {
      socket.emit('error', { code: 'IN_MATCH', message: 'Finish your race in the other tab first.' });
      return;
    }
    if (!ghostSession.solves?.length || ghostSession.totalRounds !== ghostSession.solves.length ||
        !ghostSession.solves.some(s => s.timeMs != null && s.timeMs > 0)) {
      socket.emit('ghost_race_unavailable', { message: 'That recording is unavailable. Try another opponent.' });
      return;
    }
    const raceId = randomUUID();
    socket.ghostRaceId = raceId;

    const ghostSolves = (ghostSession.solves || [])
      .slice()
      .sort((a, b) => a.roundNumber - b.roundNumber)
      .map((s) => ({
        scramble: s.scramble,
        timeMs: s.timeMs,
        moves: s.moves || [],
        inspectionStartAt: s.inspectionStartAt?.getTime() || 0,
        solveStartAt: s.solveStartAt?.getTime() || 0,
      }));

    this.activeGhostRaces.set(raceId, {
      racerId: socket.userId,
      puzzleSize,
      ghostSessionId: ghostSession.id,
      ghostUserId: ghostUser.id,
      ghostUsername: ghostUser.username,
      ghostMmrAtRecording: ghostSession.mmrAtRecording ?? 1000,
      isOldGhost,
      isSeed: ghostData.isSeed,
      scrambleSetId: (ghostSession as { scrambleSetId?: string | null }).scrambleSetId ?? null,
      currentRound: 0,
      totalRounds: ghostSolves.length,
      userTimes: [],
      ghostTimes: ghostSolves.map((s) => s.timeMs),
      ghostSolves,
      currentMoves: [],
      userSolves: [],
    });

    socket.emit('ghost_race_started', {
      raceId,
      puzzleSize,
      totalRounds: ghostSolves.length,
      ghostUserId: ghostUser.id,
      ghostSessionId: ghostSession.id,
      ghostUsername: ghostUser.username,
      ghostMmr: ghostSession.mmrAtRecording ?? 1000,
      isOldGhost,
      isSeed: !!ghostData.isSeed,
      ghostCountry: ghostUser.country,
      ghostGamesPlayed: ghostUser.gamesPlayed,
      ghostGamesWon: ghostUser.gamesWon,
      // The ghost renders in its owner's colors + logo on the racer's screen.
      ghostCubeColors: ghostUser.cubeColors ?? null,
      ghostCubeLogo: ghostUser.cubeLogo ?? null,
    });

    const state = this.activeGhostRaces.get(raceId)!;
    state.nextRoundTimer = setTimeout(() => this.startGhostRaceRound(raceId), 900);
  }

  private async startGhostRaceRound(raceId: string, previousRound = 0) {
    const race = this.activeGhostRaces.get(raceId);
    if (!race || race.disconnectTimer || !this.soloService || race.settling || previousRound !== race.currentRound ||
        race.userTimes.length !== previousRound || previousRound >= race.totalRounds) return;
    if (race.nextRoundTimer) clearTimeout(race.nextRoundTimer);
    const round = ++race.currentRound;
    race.solveStartedAt = undefined;
    race.solveStartedAtMono = undefined;

    // Clear any existing timeout
    if (race.solveTimeout) {
      clearTimeout(race.solveTimeout);
      race.solveTimeout = undefined;
    }
    // Never leave the previous round's inspection timer armed — overwriting
    // the reference below would orphan it and it would fire a bogus
    // inspection_end into this round.
    if (race.inspectionTimer) {
      clearTimeout(race.inspectionTimer);
      race.inspectionTimer = undefined;
    }

    const ghostSolve = race.ghostSolves[race.currentRound - 1];
    if (!ghostSolve) return;

    const inspectionStartsAt = Date.now() + 500;
    race.roundInspectionStartMs = inspectionStartsAt;
    race.currentMoves = [];

    // Find the socket for this race
    const socket = this.findSocketByGhostRace(raceId);
    if (!socket) return;

    race.resultMessage = undefined;
    race.roundMessage = {
      raceId, round,
      totalRounds: race.totalRounds,
      scramble: ghostSolve.scramble,
      inspectionStartsAt,
      ghostMoves: ghostSolve.moves, // Send ghost moves for replay
      ghostTime: ghostSolve.timeMs,
      ghostInspectionStartAt: ghostSolve.inspectionStartAt, // Original inspection start for timing
      ghostSolveStartAt: ghostSolve.solveStartAt, // When ghost started solving
    };
    socket.emit('ghost_race_round_start', race.roundMessage);

    // Set inspection end timer
    race.inspectionTimer = setTimeout(
      () => this.handleGhostRaceInspectionEnd(raceId, round),
      INSPECTION_DURATION_MS + 500,
    );
  }

  private handleGhostRaceInspectionEnd(raceId: string, round?: number) {
    const race = this.activeGhostRaces.get(raceId);
    if (!race || race.settling || race.solveStartedAt != null || race.userTimes.length >= race.currentRound ||
        (round != null && race.currentRound !== round)) return;
    this.startGhostClock(raceId);
    this.findSocketByGhostRace(raceId)?.emit('ghost_race_inspection_end', {
      raceId, round: race.currentRound, solveStartsAt: race.solveStartedAt,
    });
  }

  private async handleGhostRaceSolveTimeout(raceId: string, round: number) {
    const race = this.activeGhostRaces.get(raceId);
    const socket = this.findSocketByGhostRace(raceId) as AuthenticatedSocket | undefined;
    if (!socket || !race || race.currentRound !== round || race.userTimes.length >= round) return;
    socket.emit('ghost_race_dnf', { reason: 'timeout' });
    await this.handleGhostRaceComplete(socket, { raceId, round, isDnf: true });
  }

  @SubscribeMessage('ghost_retry_result')
  async retryResult(@ConnectedSocket() socket: AuthenticatedSocket) {
    if (socket.ghostRaceId) await this.finishGhostRace(socket.ghostRaceId);
  }

  private async finishGhostRace(raceId: string) {
    const race = this.activeGhostRaces.get(raceId);
    if (!race || !this.soloService || race.settling ||
        (!race.abandoned && race.userTimes.length !== race.totalRounds)) return;
    race.settling = true;
    if (race.inspectionTimer) clearTimeout(race.inspectionTimer);
    if (race.nextRoundTimer) clearTimeout(race.nextRoundTimer);
    if (race.solveTimeout) clearTimeout(race.solveTimeout);
    try {
      const result = await this.soloService.settleGhostRace({
        raceId, racerId: race.racerId, puzzleSize: race.puzzleSize, ghostSessionId: race.ghostSessionId,
        userTimes: race.userTimes, abandoned: !!race.abandoned,
      });
      this.activeGhostRaces.delete(raceId);
      const socket = this.findSocketByGhostRace(raceId) as AuthenticatedSocket | undefined;
      if (socket) {
        socket.ghostRaceId = undefined;
        socket.emit('ghost_race_end', { raceId, ...result, ghostUsername: race.ghostUsername, isOldGhost: race.isOldGhost });
      }
      if (!result.abandoned && race.userSolves.some(s => s.timeMs != null)) {
        try {
          await this.soloService.recordGhost(race.racerId, race.puzzleSize, result.newMmr,
            race.userSolves, race.scrambleSetId ?? race.ghostSessionId);
        } catch {
          console.error('Recording could not be published for ranked race', raceId);
        }
      }
    } catch {
      race.settling = false;
      race.retries = (race.retries ?? 0) + 1;
      const socket = this.findSocketByGhostRace(raceId);
      if (race.retries <= 3) {
        race.nextRoundTimer = setTimeout(() => this.finishGhostRace(raceId), 2000 * race.retries);
      } else if (!socket) {
        this.activeGhostRaces.delete(raceId);
        console.error('Could not settle disconnected race', raceId);
      }
      socket?.emit('error', { code: 'RESULT_PENDING', message: 'Could not save your result. Try saving again.' });
    }
  }

  private findSocketByGhostRace(raceId: string): Socket | undefined {
    if (!this.server) return undefined;

    const socketsMap = this.server.sockets as unknown as Map<string, Socket>;
    for (const [, socket] of socketsMap) {
      if ((socket as AuthenticatedSocket).ghostRaceId === raceId) {
        return socket;
      }
    }
    return undefined;
  }

  // ==========================================================================
  // PVP MATCH METHODS
  // ==========================================================================

  private async createMatch(
    left: Pick<QueueEntry, 'userId' | 'socketId' | 'searchId'>,
    right: Pick<QueueEntry, 'userId' | 'socketId' | 'searchId'>,
    puzzleSize: PuzzleSize,
    source: 'queue' | 'challenge' | 'rematch',
  ) {
    const p1Socket = this.socketById(left.socketId);
    const p2Socket = this.socketById(right.socketId);
    const valid = (s: AuthenticatedSocket | undefined, entry: typeof left) =>
      !!s?.connected && s.userId === entry.userId &&
        (source !== 'queue' || entry.searchId === s.searchId);
    const fail = () => {
      for (const [socket, entry] of [[p1Socket, left], [p2Socket, right]] as const) {
        if (!socket || !valid(socket, entry)) continue;
        socket.searchId = undefined;
        socket.emit('error', {
          code: source === 'queue' ? 'QUEUE_ERROR' : source === 'challenge' ? 'CHALLENGE_ERROR' : 'REMATCH_ERROR',
          message: 'Could not start the match. Please try again.', searchId: entry.searchId,
        });
      }
    };
    if (!p1Socket || !p2Socket || left.userId === right.userId ||
        this.busy(left.userId) || this.busy(right.userId)) {
      fail(); return;
    }
    // The queue tick, invite acceptance and rematch paths all take the same
    // reservation synchronously. A second tab cannot race the pending insert.
    this.pairing.add(left.userId);
    this.pairing.add(right.userId);
    try {
      const [player1, player2, p1User, p2User] = await Promise.all([
        this.matchmakingService.playerInfo(left.userId, left.socketId, puzzleSize),
        this.matchmakingService.playerInfo(right.userId, right.socketId, puzzleSize),
        this.usersService.findById(left.userId),
        this.usersService.findById(right.userId),
      ]);
      if (!valid(p1Socket, left) || !valid(p2Socket, right)) { fail(); return; }
      const match = await this.matchesService.createMatch(left.userId, right.userId, puzzleSize);
      if (!valid(p1Socket, left) || !valid(p2Socket, right)) {
        await this.matchesService.abandonMatch(match.id);
        fail(); return;
      }
      for (const socket of [p1Socket, p2Socket]) {
        this.matchmakingService.removeFromQueue(socket.userId!);
        this.matchmakingService.deleteChallengeByCreator(socket.userId!);
        this.cancelRematch(socket, true);
        socket.searchId = undefined;
        socket.lastMatchId = socket.lastOpponentId = undefined;
        socket.lastPuzzle = puzzleSize;
      }
      // Set up match state on sockets
      p1Socket.matchId = match.id;
      p2Socket.matchId = match.id;

      // Join match room (for reconnection support)
      p1Socket.join(match.id);
      p2Socket.join(match.id);

      // Store userIds, not socket refs (sockets can reconnect with new IDs)
      this.activeMatches.set(match.id, {
        player1Id: player1.userId,
        player2Id: player2.userId,
        player1Ready: false,
        player2Ready: false,
        currentRound: 0,
      });

      // Notify players with extended opponent info
      p1Socket.emit('match_found', {
        matchId: match.id,
        opponent: {
          id: player2.userId,
          username: player2.username,
          mmr: player2.mmr,
          league: player2.league,
          country: player2.country,
          gamesPlayed: player2.gamesPlayed,
          gamesWon: player2.gamesWon,
          cubeColors: p2User?.preferences?.cubeColors ?? null,
          cubeLogo: p2User?.preferences?.cubeLogo ?? null,
        },
        puzzleSize,
      });

      p2Socket.emit('match_found', {
        matchId: match.id,
        opponent: {
          id: player1.userId,
          username: player1.username,
          mmr: player1.mmr,
          league: player1.league,
          country: player1.country,
          gamesPlayed: player1.gamesPlayed,
          gamesWon: player1.gamesWon,
          cubeColors: p1User?.preferences?.cubeColors ?? null,
          cubeLogo: p1User?.preferences?.cubeLogo ?? null,
        },
        puzzleSize,
      });

      const state = this.activeMatches.get(match.id)!;
      state.player1Ready = state.player2Ready = true;
      setTimeout(() => {
        if (!state.completed && !state.currentRound) {
          void this.startRound(match.id);
        }
      }, 1500);
    } catch {
      fail();
    } finally {
      this.pairing.delete(left.userId);
      this.pairing.delete(right.userId);
    }
  }

  private rememberOpponents(id: string) {
    const state = this.activeMatches.get(id);
    if (!state) return;
    for (const [userId, other] of [[state.player1Id, state.player2Id], [state.player2Id, state.player1Id]]) {
      const socket = this.findAttachedMatchSocket(userId, id) as AuthenticatedSocket | undefined;
      if (!socket) continue;
      socket.lastMatchId = id;
      socket.lastOpponentId = other;
      socket.lastPuzzle ??= '3x3';
    }
  }

  private async startRound(matchId: string) {
    const matchState = this.activeMatches.get(matchId);
    if (!matchState || matchState.completed) return;

    matchState.currentRound += 1;
    matchState.player1Ready = false;
    matchState.player2Ready = false;
    // Reset solve start times for the new round
    matchState.player1SolveStartedAt = undefined;
    matchState.player2SolveStartedAt = undefined;
    matchState.player1SolveStartServerMs = undefined;
    matchState.player2SolveStartServerMs = undefined;
    matchState.player1SolveStartMono = undefined;
    matchState.player2SolveStartMono = undefined;
    matchState.player1Done = false;
    matchState.player2Done = false;
    // Clear any existing solve timeouts
    if (matchState.player1SolveTimeout) {
      clearTimeout(matchState.player1SolveTimeout);
      matchState.player1SolveTimeout = undefined;
    }
    if (matchState.player2SolveTimeout) {
      clearTimeout(matchState.player2SolveTimeout);
      matchState.player2SolveTimeout = undefined;
    }

    // If persisting the scramble fails, retry the same idempotent round once.
    // The queue search has already ended, so recovery belongs to this match.
    const create = () => this.matchesService.startRound(matchId, matchState.currentRound);
    const solve = await create().catch(() => create()).catch(() => undefined);
    if (this.activeMatches.get(matchId) !== matchState || matchState.completed || solve === null) return;
    if (!solve) {
      matchState.completed = true;
      this.activeMatches.delete(matchId);
      if (matchState.inspectionTimer) clearTimeout(matchState.inspectionTimer);
      if (matchState.player1AbandonTimeout) clearTimeout(matchState.player1AbandonTimeout);
      if (matchState.player2AbandonTimeout) clearTimeout(matchState.player2AbandonTimeout);
      for (const id of [matchState.player1Id, matchState.player2Id]) {
        const current = this.findAttachedMatchSocket(id, matchId) as AuthenticatedSocket | undefined;
        if (current) {
          current.matchId = undefined;
          current.leave(matchId);
          current.emit('match_unavailable', { matchId, message: 'The round could not start. No rating was changed.' });
        }
      }
      await this.matchesService.abandonMatch(matchId).catch(() => console.error('Failed to close an interrupted match'));
      return;
    }

    const serverNow = Date.now();
    const inspectionStartsAt = serverNow + 500; // 500ms buffer for network latency

    // Track server-authoritative times for this solve
    matchState.inspectionStartServerMs = inspectionStartsAt;
    matchState.inspectionEndServerMs = inspectionStartsAt + INSPECTION_DURATION_MS;

    // Generate solveId for logging
    const solveId: SolveId = `${matchId}:${matchState.currentRound}`;

    // Notify both players (look up sockets dynamically)
    const roundData = {
      round: matchState.currentRound,
      scramble: solve.scramble,
      inspectionStartsAt,
      // Include server-authoritative times for deterministic replay
      inspectionStartServerMs: matchState.inspectionStartServerMs,
      inspectionEndServerMs: matchState.inspectionEndServerMs,
      solveId,
    };

    const p1Socket = this.findMatchSocket(matchState.player1Id, matchId);
    const p2Socket = this.findMatchSocket(matchState.player2Id, matchId);

    console.log(`[SYNC] Round start: ${solveId}, inspectionStartServerMs=${matchState.inspectionStartServerMs}`);

    p1Socket?.emit('round_start', roundData);
    p2Socket?.emit('round_start', roundData);

    // Set timer for inspection end (clearing any leftover one first so an
    // orphaned timer can't fire a bogus inspection_end into this round)
    if (matchState.inspectionTimer) {
      clearTimeout(matchState.inspectionTimer);
    }
    matchState.inspectionTimer = setTimeout(
      () => this.handleInspectionEnd(matchId),
      INSPECTION_DURATION_MS + 500, // Account for initial buffer
    );
  }

  private handleInspectionEnd(matchId: string) {
    const matchState = this.activeMatches.get(matchId);
    if (!matchState) return;

    const solveStartsAt = Date.now();
    const solveId: SolveId = `${matchId}:${matchState.currentRound}`;

    const p1Socket = this.findMatchSocket(matchState.player1Id, matchId);
    const p2Socket = this.findMatchSocket(matchState.player2Id, matchId);

    // For any player who hasn't started yet, set their solve start to inspection end
    // This ensures both players have a deterministic solve start time
    const inspectionEndData = {
      solveStartsAt,
      solveStartServerMs: solveStartsAt,
      solveId,
    };

    // If player 1 hasn't started yet, set their solve start now
    if (!matchState.player1SolveStartServerMs) {
      matchState.player1SolveStartServerMs = solveStartsAt;
      matchState.player1SolveStartedAt = solveStartsAt;
      // Stamp the monotonic solve-start and arm the solve timeout here too.
      // A player who makes their first move AFTER inspection ends never trips
      // the first-move branch in handleMove (SolveStartServerMs is already set),
      // so without this the anticheat clamp has no baseline and the 10-min
      // timeout never arms — letting under-reported times through and hanging
      // the round if the player goes AFK.
      matchState.player1SolveStartMono = performance.now();
      matchState.player1SolveTimeout = setTimeout(
        () => this.handleSolveTimeout(matchId, matchState.player1Id),
        this.SOLVE_TIMEOUT_MS,
      );
      p1Socket?.emit('solve_start', {
        solveId,
        solveStartServerMs: solveStartsAt,
        inspectionStartServerMs: matchState.inspectionStartServerMs,
        inspectionEndServerMs: matchState.inspectionEndServerMs,
      });
      // Notify opponent that p1 started (at inspection end)
      p2Socket?.emit('opponent_solve_start', {
        solveId,
        solveStartServerMs: solveStartsAt,
        inspectionStartServerMs: matchState.inspectionStartServerMs,
        inspectionEndServerMs: matchState.inspectionEndServerMs,
      });
      console.log(`[SYNC] P1 solve started at inspection end: ${solveId}, solveStartServerMs=${solveStartsAt}`);
    }

    // If player 2 hasn't started yet, set their solve start now
    if (!matchState.player2SolveStartServerMs) {
      matchState.player2SolveStartServerMs = solveStartsAt;
      matchState.player2SolveStartedAt = solveStartsAt;
      // See the player-1 note above: stamp mono + arm the timeout at inspection
      // end so the clamp has a baseline and AFK players still time out.
      matchState.player2SolveStartMono = performance.now();
      matchState.player2SolveTimeout = setTimeout(
        () => this.handleSolveTimeout(matchId, matchState.player2Id),
        this.SOLVE_TIMEOUT_MS,
      );
      p2Socket?.emit('solve_start', {
        solveId,
        solveStartServerMs: solveStartsAt,
        inspectionStartServerMs: matchState.inspectionStartServerMs,
        inspectionEndServerMs: matchState.inspectionEndServerMs,
      });
      // Notify opponent that p2 started (at inspection end)
      p1Socket?.emit('opponent_solve_start', {
        solveId,
        solveStartServerMs: solveStartsAt,
        inspectionStartServerMs: matchState.inspectionStartServerMs,
        inspectionEndServerMs: matchState.inspectionEndServerMs,
      });
      console.log(`[SYNC] P2 solve started at inspection end: ${solveId}, solveStartServerMs=${solveStartsAt}`);
    }

    p1Socket?.emit('inspection_end', inspectionEndData);
    p2Socket?.emit('inspection_end', inspectionEndData);
  }

  private async handleRoundComplete(
    matchId: string,
    matchState: {
      player1Id: string;
      player2Id: string;
      currentRound: number;
    },
    result: {
      p1Time: number | null;
      p2Time: number | null;
      winner: 'p1' | 'p2' | 'draw' | null;
      scores: { p1: number; p2: number };
      matchComplete: boolean;
    },
  ) {
    // Clear inspection timer
    const state = this.activeMatches.get(matchId);
    if (state?.inspectionTimer) {
      clearTimeout(state.inspectionTimer);
    }

    // Look up sockets dynamically
    const p1Socket = this.findMatchSocket(matchState.player1Id, matchId);
    const p2Socket = this.findMatchSocket(matchState.player2Id, matchId);

    // Send results to both players
    p1Socket?.emit('solve_result', {
      round: matchState.currentRound,
      yourTime: result.p1Time,
      opponentTime: result.p2Time,
      winner: result.winner === 'p1' ? 'you' : result.winner === 'p2' ? 'opponent' : result.winner,
      scores: { you: result.scores.p1, opponent: result.scores.p2 },
    });

    p2Socket?.emit('solve_result', {
      round: matchState.currentRound,
      yourTime: result.p2Time,
      opponentTime: result.p1Time,
      winner: result.winner === 'p2' ? 'you' : result.winner === 'p1' ? 'opponent' : result.winner,
      scores: { you: result.scores.p2, opponent: result.scores.p1 },
    });

    if (result.matchComplete) {
      await this.handleMatchComplete(matchId);
    } else {
      // Reset ready states for next round
      const matchStateRef = this.activeMatches.get(matchId);
      if (matchStateRef) {
        matchStateRef.player1Ready = false;
        matchStateRef.player2Ready = false;

        // Auto-ready for next round after delay
        const completedRound = matchStateRef.currentRound;
        setTimeout(() => {
          if (this.activeMatches.get(matchId) === matchStateRef &&
              !matchStateRef.completed && matchStateRef.currentRound === completedRound) {
            const ms = matchStateRef;
            ms.player1Ready = true;
            ms.player2Ready = true;
            void this.startRound(matchId);
          }
        }, 3000);
      }
    }
  }

  private async handleMatchComplete(matchId: string) {
    const matchState = this.activeMatches.get(matchId);
    if (!matchState) return;

    // Clear all pending timeouts
    if (matchState.player1AbandonTimeout) {
      clearTimeout(matchState.player1AbandonTimeout);
    }
    if (matchState.player2AbandonTimeout) {
      clearTimeout(matchState.player2AbandonTimeout);
    }
    if (matchState.player1SolveTimeout) {
      clearTimeout(matchState.player1SolveTimeout);
    }
    if (matchState.player2SolveTimeout) {
      clearTimeout(matchState.player2SolveTimeout);
    }
    if (matchState.inspectionTimer) {
      clearTimeout(matchState.inspectionTimer);
    }

    const result = await this.matchesService.completeMatch(matchId);
    // Already settled (duplicate completion / forfeit race) — don't re-emit
    // match_end or re-snapshot ghosts. The first invocation did the work.
    if (!result) return;
    matchState.completed = true;
    this.rememberOpponents(matchId);

    // Look up sockets dynamically
    const p1Socket = this.findMatchSocket(matchState.player1Id, matchId);
    const p2Socket = this.findMatchSocket(matchState.player2Id, matchId);

    // Send final results
    p1Socket?.emit('match_end', {
      winner: result.winnerId === matchState.player1Id ? 'you' : 'opponent',
      finalScores: { you: result.p1Score, opponent: result.p2Score },
      mmrDelta: result.p1MmrDelta,
      newMmr: result.p1NewMmr,
      newLeague: result.p1NewLeague,
    });

    p2Socket?.emit('match_end', {
      winner: result.winnerId === matchState.player2Id ? 'you' : 'opponent',
      finalScores: { you: result.p2Score, opponent: result.p1Score },
      mmrDelta: result.p2MmrDelta,
      newMmr: result.p2NewMmr,
      newLeague: result.p2NewLeague,
    });

    // Snapshot each player's solves into the ghost pool (grows liquidity).
    // Uses post-match MMR as the ghost's rating. Skip a player who DNF'd every
    // round — an all-null ghost never moves and would hand free MMR to whoever
    // races it (the race path already guards this; the match path did not).
    if (this.soloService) {
      try {
        const full = await this.matchesService.getMatchWithSolves(matchId);
        const solves = (full.solves || []).slice().sort((a, b) => a.roundNumber - b.roundNumber);
        if (solves.some((s) => s.p1TimeMs != null)) {
          await this.soloService.recordGhost(
            matchState.player1Id,
            full.puzzleSize,
            result.p1NewMmr,
            solves.map((s) => ({
              roundNumber: s.roundNumber,
              scramble: s.scramble,
              timeMs: s.p1TimeMs,
              moves: (s.p1Moves as any) || [],
              inspectionStartAt: s.p1InspectionStartAt,
              solveStartAt: s.p1SolveStartAt,
            })),
            full.scrambleSetId,
          );
        }
        if (solves.some((s) => s.p2TimeMs != null)) {
          await this.soloService.recordGhost(
            matchState.player2Id,
            full.puzzleSize,
            result.p2NewMmr,
            solves.map((s) => ({
              roundNumber: s.roundNumber,
              scramble: s.scramble,
              timeMs: s.p2TimeMs,
              moves: (s.p2Moves as any) || [],
              inspectionStartAt: s.p2InspectionStartAt,
              solveStartAt: s.p2SolveStartAt,
            })),
            full.scrambleSetId,
          );
        }
      } catch (e) {
        console.error('Ghost snapshot error:', e);
      }
    }

    // Clean up match state after delay. Use the STRICT lookup: only detach a
    // socket still attached to THIS match. Between match_end and this timer a
    // player can rematch into a NEW match on the same socket — the fallback
    // lookup would return that socket and wrongly clear its (new) matchId.
    setTimeout(() => {
      const p1 = this.findAttachedMatchSocket(matchState.player1Id, matchId) as AuthenticatedSocket;
      const p2 = this.findAttachedMatchSocket(matchState.player2Id, matchId) as AuthenticatedSocket;
      if (p1) p1.matchId = undefined;
      if (p2) p2.matchId = undefined;
      this.activeMatches.delete(matchId);
    }, 10000);
  }

  /**
   * Handle solve timeout (10 minutes) - mark the solve as DNF
   */
  private async handleSolveTimeout(matchId: string, userId: string) {
    const matchState = this.activeMatches.get(matchId);
    if (!matchState) return;

    
    const isPlayer1 = userId === matchState.player1Id;

    // Clear the timeout reference
    if (isPlayer1) {
      matchState.player1SolveTimeout = undefined;
    } else {
      matchState.player2SolveTimeout = undefined;
    }

    // Mark the player done for the round so a trailing move can't flip their
    // DNF back to "solving" (which would leave the round unresolvable forever).
    if (isPlayer1) matchState.player1Done = true;
    else matchState.player2Done = true;

    // Record DNF for this player
    const result = await this.matchesService.recordDNF(
      matchId,
      matchState.currentRound,
      userId,
    );

    if (!result) return;

    // Notify both players of the DNF
    const p1Socket = this.findMatchSocket(matchState.player1Id, matchId);
    const p2Socket = this.findMatchSocket(matchState.player2Id, matchId);

    const dnfPlayer = isPlayer1 ? 'p1' : 'p2';
    p1Socket?.emit('player_dnf', {
      player: dnfPlayer === 'p1' ? 'you' : 'opponent',
      reason: 'timeout',
    });
    p2Socket?.emit('player_dnf', {
      player: dnfPlayer === 'p2' ? 'you' : 'opponent',
      reason: 'timeout',
    });

    // Same events a normal completion sends, so both clients settle their
    // timers/status ("DNF") instead of waiting on a phantom solve.
    const dnfSocket = isPlayer1 ? p1Socket : p2Socket;
    const otherSocket = isPlayer1 ? p2Socket : p1Socket;
    dnfSocket?.emit('my_solve_time', { timeMs: null });
    otherSocket?.emit('opponent_done', { timeMs: null });

    // Check if round is complete
    if (result.roundComplete) {
      await this.handleRoundComplete(matchId, matchState, result);
    }
  }

  /**
   * Handle match forfeit (disconnect or abandon)
   */
  private async handleForfeit(matchId: string, forfeitingUserId: string) {
    const matchState = this.activeMatches.get(matchId);
    if (!matchState) return;

    
    // Clear all timers
    if (matchState.inspectionTimer) {
      clearTimeout(matchState.inspectionTimer);
    }
    if (matchState.player1SolveTimeout) {
      clearTimeout(matchState.player1SolveTimeout);
    }
    if (matchState.player2SolveTimeout) {
      clearTimeout(matchState.player2SolveTimeout);
    }
    if (matchState.player1AbandonTimeout) {
      clearTimeout(matchState.player1AbandonTimeout);
    }
    if (matchState.player2AbandonTimeout) {
      clearTimeout(matchState.player2AbandonTimeout);
    }

    // Forfeit the match
    const result = await this.matchesService.forfeitMatch(matchId, forfeitingUserId);

    if (!result) {
      // Match was already completed or doesn't exist
      this.activeMatches.delete(matchId);
      return;
    }
    matchState.completed = true;
    this.rememberOpponents(matchId);

    // Notify both players. STRICT lookup: the forfeiting player has usually
    // already left this match (and may be in a new one) — deliver this match's
    // final result, and the matchId cleanup below, only to sockets still
    // attached to THIS match, never a fallback socket bound to a different one.
    const p1Socket = this.findAttachedMatchSocket(matchState.player1Id, matchId);
    const p2Socket = this.findAttachedMatchSocket(matchState.player2Id, matchId);

    const isPlayer1Forfeiting = forfeitingUserId === matchState.player1Id;

    // Send forfeit notification to winner (the one who didn't forfeit)
    if (isPlayer1Forfeiting) {
      p2Socket?.emit('opponent_forfeit', {});
      p2Socket?.emit('match_end', {
        winner: 'you',
        finalScores: { you: result.p2Score, opponent: result.p1Score },
        mmrDelta: result.p2MmrDelta,
        newMmr: result.p2NewMmr,
        newLeague: result.p2NewLeague,
        forfeit: true,
      });
      p1Socket?.emit('match_end', {
        winner: 'opponent',
        finalScores: { you: result.p1Score, opponent: result.p2Score },
        mmrDelta: result.p1MmrDelta,
        newMmr: result.p1NewMmr,
        newLeague: result.p1NewLeague,
        forfeit: true,
      });
    } else {
      p1Socket?.emit('opponent_forfeit', {});
      p1Socket?.emit('match_end', {
        winner: 'you',
        finalScores: { you: result.p1Score, opponent: result.p2Score },
        mmrDelta: result.p1MmrDelta,
        newMmr: result.p1NewMmr,
        newLeague: result.p1NewLeague,
        forfeit: true,
      });
      p2Socket?.emit('match_end', {
        winner: 'opponent',
        finalScores: { you: result.p2Score, opponent: result.p1Score },
        mmrDelta: result.p2MmrDelta,
        newMmr: result.p2NewMmr,
        newLeague: result.p2NewLeague,
        forfeit: true,
      });
    }

    // Clean up match state
    const p1 = p1Socket as AuthenticatedSocket;
    const p2 = p2Socket as AuthenticatedSocket;
    if (p1) p1.matchId = undefined;
    if (p2) p2.matchId = undefined;
    this.activeMatches.delete(matchId);
  }

  // A user can hold several live sockets at once (background tabs, a second
  // device) — return the NEWEST one, which is most likely the tab they're
  // actively using. Match-scoped events must use findMatchSocket instead.
  private findSocketByUserId(userId: string): Socket | undefined {
    if (!this.server) return undefined;

    // When using a namespace, this.server.sockets is a Map<SocketId, Socket>
    const socketsMap = this.server.sockets as unknown as Map<string, Socket>;
    let newest: Socket | undefined;
    for (const [, socket] of socketsMap) {
      if ((socket as AuthenticatedSocket).userId === userId) {
        newest = socket;
      }
    }
    return newest;
  }

  // The socket that should receive this match's events for this player: the
  // one explicitly ATTACHED to the match (matchId set). Routing by "any
  // socket of this user" mis-delivers to whichever tab/device connected
  // first — the production frozen/blank-cube bug. Falls back to the user's
  // newest socket for legacy clients that never attach explicitly.
  private findMatchSocket(userId: string, matchId: string): Socket | undefined {
    if (!this.server) return undefined;

    const socketsMap = this.server.sockets as unknown as Map<string, Socket>;
    let newest: Socket | undefined;
    for (const [, socket] of socketsMap) {
      const s = socket as AuthenticatedSocket;
      if (s.userId !== userId) continue;
      if (s.matchId === matchId && socket.connected) return socket;
      newest = socket;
    }
    return newest;
  }

  // Like findMatchSocket but with NO newest-socket fallback: returns a socket
  // ONLY if it is actually attached to THIS match. Teardown paths (clearing
  // matchId, delivering a match's FINAL result) must use this — otherwise the
  // fallback can hand back a socket the user has since bound to a DIFFERENT
  // match, and we'd detach them from (or mis-deliver into) that live match.
  private findAttachedMatchSocket(userId: string, matchId: string): Socket | undefined {
    if (!this.server) return undefined;
    const socketsMap = this.server.sockets as unknown as Map<string, Socket>;
    for (const [, socket] of socketsMap) {
      const s = socket as AuthenticatedSocket;
      if (s.userId === userId && s.matchId === matchId && socket.connected) return socket;
    }
    return undefined;
  }

  // A LIVE socket of this user attached to this match, other than the given
  // one. Used to decide whether a connect/disconnect owns the match lifecycle.
  private findOtherAttachedSocket(
    matchId: string,
    userId: string,
    excludeSocketId: string,
  ): Socket | undefined {
    if (!this.server) return undefined;

    const socketsMap = this.server.sockets as unknown as Map<string, Socket>;
    for (const [, socket] of socketsMap) {
      const s = socket as AuthenticatedSocket;
      if (
        s.userId === userId &&
        s.matchId === matchId &&
        socket.id !== excludeSocketId &&
        socket.connected
      ) {
        return socket;
      }
    }
    return undefined;
  }

  // Find a LIVE socket for this user other than the given one. Used to detect
  // that a disconnecting socket is stale (the user already reconnected).
  private findOtherSocketByUserId(userId: string, excludeSocketId: string): Socket | undefined {
    if (!this.server) return undefined;

    const socketsMap = this.server.sockets as unknown as Map<string, Socket>;
    for (const [, socket] of socketsMap) {
      if (
        (socket as AuthenticatedSocket).userId === userId &&
        socket.id !== excludeSocketId &&
        socket.connected
      ) {
        return socket;
      }
    }
    return undefined;
  }
}
