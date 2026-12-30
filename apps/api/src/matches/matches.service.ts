import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { writeTransaction } from '../database/write';
import { v4 as uuidv4 } from 'uuid';
import { Match } from './match.entity';
import { Solve } from './solve.entity';
import { UsersService } from '../users/users.service';
import {
  PuzzleSize,
  MoveRecord,
  WINS_NEEDED,
  BEST_OF,
  generateScramble,
  SolveStatus,
} from '@plus2/shared';

const terminal = (status: SolveStatus) => status === 'completed' || status === 'dnf';
const isTurn = ({ move }: MoveRecord) => !/^[xyz]/.test(move);

@Injectable()
export class MatchesService {
  constructor(
    @InjectRepository(Match)
    private matchRepository: Repository<Match>,
    @InjectRepository(Solve)
    private solveRepository: Repository<Solve>,
    private usersService: UsersService,
  ) {}

  // Per-key serialization so concurrent read-modify-write operations on the same
  // match/round (rapid moves, simultaneous solve completions) don't lose updates.
  private locks = new Map<string, Promise<unknown>>();

  private withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    this.locks.set(key, run);
    // Clean up once this is the tail of the chain to avoid unbounded growth.
    run.catch(() => {}).finally(() => {
      if (this.locks.get(key) === run) this.locks.delete(key);
    });
    return run;
  }

  // Decide the round winner from both players' terminal states (completed/dnf)
  // and bump the match score. A completed solve beats a DNF; faster time wins
  // when both completed; both-DNF or equal time is a draw (no score change).
  private resolveRoundWinner(solve: Solve, match: Match): void {
    const p1Completed = solve.p1Status === 'completed';
    const p2Completed = solve.p2Status === 'completed';

    if (p1Completed && p2Completed) {
      if (solve.p1TimeMs! < solve.p2TimeMs!) {
        solve.p1IsWinner = true;
        solve.p2IsWinner = false;
        match.player1Score += 1;
      } else if (solve.p2TimeMs! < solve.p1TimeMs!) {
        solve.p1IsWinner = false;
        solve.p2IsWinner = true;
        match.player2Score += 1;
      } else {
        solve.p1IsWinner = false;
        solve.p2IsWinner = false; // draw
      }
    } else if (p1Completed && !p2Completed) {
      solve.p1IsWinner = true;
      solve.p2IsWinner = false;
      match.player1Score += 1;
    } else if (p2Completed && !p1Completed) {
      solve.p1IsWinner = false;
      solve.p2IsWinner = true;
      match.player2Score += 1;
    } else {
      // both DNF — no winner
      solve.p1IsWinner = false;
      solve.p2IsWinner = false;
    }
  }

  async createMatch(
    player1Id: string,
    player2Id: string,
    puzzleSize: PuzzleSize,
  ): Promise<Match> {
    const [p1Stats, p2Stats] = await Promise.all([
      this.usersService.getPuzzleStats(player1Id, puzzleSize),
      this.usersService.getPuzzleStats(player2Id, puzzleSize),
    ]);

    const match = this.matchRepository.create({
      player1Id,
      player2Id,
      puzzleSize,
      bestOf: BEST_OF,
      winsNeeded: WINS_NEEDED,
      status: 'in_progress',
      startedAt: new Date(),
      player1MmrBefore: p1Stats.mmr,
      player2MmrBefore: p2Stats.mmr,
      // The identity of this match's scramble sequence; both players' ghost
      // snapshots inherit it so nobody is ever offered these scrambles twice.
      scrambleSetId: uuidv4(),
    });

    return this.matchRepository.save(match);
  }

  async getMatch(matchId: string): Promise<Match> {
    const match = await this.matchRepository.findOne({
      where: { id: matchId },
      relations: ['player1', 'player2', 'solves'],
    });
    if (!match) {
      throw new NotFoundException('Match not found');
    }
    return match;
  }

  // Enqueue before ANY reads. A completion must wait for all earlier moves,
  // and a forfeit must see the complete round, score and stats together.
  private write<T>(matchId: string, fn: (tx: EntityManager, match: Match) => Promise<T>): Promise<T> {
    return this.withLock(matchId, () => writeTransaction(this.matchRepository.manager, async tx => {
      const match = await tx.findOne(Match, {
        where: { id: matchId },
        lock: tx.connection.options.type === 'postgres' ? { mode: 'pessimistic_write' } : undefined,
      });
      if (!match) throw new NotFoundException('Match not found');
      return fn(tx, match);
    }));
  }

  async startRound(matchId: string, roundNumber: number) {
    return this.write(matchId, async (tx, match) => {
      if (match.status !== 'in_progress') return null;
      const existing = await tx.findOneBy(Solve, { matchId, roundNumber });
      if (existing) return existing;
      const now = new Date();
      return tx.save(tx.create(Solve, {
        matchId, roundNumber, scramble: generateScramble(match.puzzleSize),
        p1Status: 'inspecting', p2Status: 'inspecting',
        p1InspectionStartAt: now, p2InspectionStartAt: now,
      }));
    });
  }

  private side(match: Match, userId: string) {
    if (match.status !== 'in_progress') return null;
    if (match.player1Id === userId) return 'p1' as const;
    if (match.player2Id === userId) return 'p2' as const;
    return null;
  }

  async recordMove(matchId: string, roundNumber: number, userId: string, move: MoveRecord) {
    if (!Number.isSafeInteger(move.seq) || move.seq < 0 || !move.move) return;
    return this.write(matchId, async (tx, match) => {
      const side = this.side(match, userId);
      if (!side) return;
      const solve = await tx.findOneBy(Solve, { matchId, roundNumber });
      if (!solve || terminal(solve[`${side}Status`])) return;
      const moves = solve[`${side}Moves`];
      if (moves.some(m => m.seq === move.seq)) return;
      moves.push(move);
      if (moves.length > 1 && moves[moves.length - 2].seq > move.seq) {
        moves.sort((a, b) => a.seq - b.seq);
      }
      // Rotations are needed for replay, but never count as turns or end inspection.
      if (isTurn(move)) {
        solve[`${side}MoveCount`]++;
        solve[`${side}Status`] = 'solving';
        solve[`${side}SolveStartAt`] ??= new Date(move.serverTs ?? Date.now());
      }
      await tx.save(solve);
    });
  }

  private async scoreRound(tx: EntityManager, solve: Solve, match: Match) {
    this.resolveRoundWinner(solve, match);
    for (const side of ['p1', 'p2'] as const) {
      const time = solve[`${side}TimeMs`];
      if (solve[`${side}Status`] === 'completed' && time != null) {
        await this.usersService.incrementSolveStats(
          side === 'p1' ? match.player1Id : match.player2Id,
          match.puzzleSize, solve[`${side}IsWinner`], time, tx,
        );
      }
    }
  }

  async recordSolveComplete(
    matchId: string, roundNumber: number, userId: string,
    clientTimeMs?: number | null, solvedMoveCount?: number | null,
  ) {
    return this.finishSide(matchId, roundNumber, userId, false, clientTimeMs, solvedMoveCount);
  }

  async recordDNF(matchId: string, roundNumber: number, userId: string) {
    return this.finishSide(matchId, roundNumber, userId, true);
  }

  private finishSide(
    matchId: string, roundNumber: number, userId: string, dnf: boolean,
    clientTimeMs?: number | null, solvedMoveCount?: number | null,
  ) {
    return this.write(matchId, async (tx, match) => {
      const side = this.side(match, userId);
      if (!side) return null;
      const solve = await tx.findOneBy(Solve, { matchId, roundNumber });
      if (!solve || terminal(solve[`${side}Status`])) return null;

      const now = new Date();
      const start = solve[`${side}SolveStartAt`];
      const timeMs = Math.round(clientTimeMs ?? (start ? now.getTime() - start.getTime() : 0));
      if (!Number.isSafeInteger(timeMs) || timeMs < 1 || timeMs > 2147483647) dnf = true;
      solve[`${side}Status`] = dnf ? 'dnf' : 'completed';
      solve[`${side}SolveEndAt`] = now;
      solve[`${side}TimeMs`] = dnf ? null : timeMs;
      if (!dnf && solvedMoveCount != null && solvedMoveCount >= 0) {
        const moves = solve[`${side}Moves`].slice(0, solvedMoveCount);
        solve[`${side}Moves`] = moves;
        solve[`${side}MoveCount`] = moves.filter(isTurn).length;
      }

      const roundComplete = terminal(solve.p1Status) && terminal(solve.p2Status);
      if (roundComplete) {
        await this.usersService.lockStats(tx, match.player1Id, match.player2Id);
        await this.scoreRound(tx, solve, match);
        await tx.save(match);
      }
      await tx.save(solve);
      const winner: 'p1' | 'p2' | 'draw' | null = !roundComplete ? null
        : solve.p1IsWinner ? 'p1' : solve.p2IsWinner ? 'p2' : 'draw';
      return {
        timeMs: dnf ? null : timeMs, roundComplete, winner,
        p1Time: solve.p1TimeMs, p2Time: solve.p2TimeMs,
        scores: { p1: match.player1Score, p2: match.player2Score },
        matchComplete: match.player1Score >= WINS_NEEDED || match.player2Score >= WINS_NEEDED,
      };
    });
  }

  async abandonMatch(matchId: string) {
    await this.write(matchId, async (tx, match) => {
      if (match.status !== 'in_progress') return;
      match.status = 'abandoned';
      match.endedAt = new Date();
      await tx.save(match);
    });
  }

  async completeMatch(matchId: string) {
    return this.settle(matchId);
  }

  async forfeitMatch(matchId: string, forfeitingPlayerId: string) {
    return this.settle(matchId, forfeitingPlayerId);
  }

  private settle(matchId: string, resigning?: string) {
    return this.write(matchId, async (tx, match) => {
      if (match.status !== 'in_progress' || (resigning && !this.side(match, resigning))) return null;
      const decided = match.player1Score >= WINS_NEEDED || match.player2Score >= WINS_NEEDED;
      if (!decided && !resigning) return null;
      const forfeit = !decided && !!resigning;
      const p1Won = forfeit ? resigning === match.player2Id : match.player1Score >= WINS_NEEDED;
      await this.usersService.lockStats(tx, match.player1Id, match.player2Id);
      const now = new Date();
      if (forfeit) {
        for (const solve of await tx.findBy(Solve, { matchId })) {
          if (terminal(solve.p1Status) && terminal(solve.p2Status)) continue;
          for (const side of ['p1', 'p2'] as const) {
            if (!terminal(solve[`${side}Status`])) {
              solve[`${side}Status`] = 'dnf';
              solve[`${side}TimeMs`] = null;
              solve[`${side}SolveEndAt`] = now;
            }
          }
          // Credit a completed solve exactly once. A resignation ends the
          // match independently of a pending round's time or a prior draw.
          await this.scoreRound(tx, solve, match);
          await tx.save(solve);
        }
        if (p1Won) match.player1Score = WINS_NEEDED;
        else match.player2Score = WINS_NEEDED;
      }
      match.status = forfeit ? 'forfeited' : 'completed';
      match.winnerId = p1Won ? match.player1Id : match.player2Id;
      match.endedAt = now;
      const p1 = await this.usersService.updateRatingAfterMatch(
        match.player1Id, match.puzzleSize, match.player2MmrBefore!, p1Won, tx,
      );
      const p2 = await this.usersService.updateRatingAfterMatch(
        match.player2Id, match.puzzleSize, match.player1MmrBefore!, !p1Won, tx,
      );
      match.player1MmrAfter = p1.mmrAfter;
      match.player2MmrAfter = p2.mmrAfter;
      await tx.save(match);
      return {
        winnerId: match.winnerId, p1Score: match.player1Score, p2Score: match.player2Score,
        p1MmrDelta: p1.mmrAfter - p1.mmrBefore, p1NewMmr: p1.mmrAfter, p1NewLeague: p1.league,
        p2MmrDelta: p2.mmrAfter - p2.mmrBefore, p2NewMmr: p2.mmrAfter, p2NewLeague: p2.league,
      };
    });
  }

  async getUserMatches(
    userId: string,
    page = 1,
    limit = 20,
  ): Promise<{ matches: Match[]; total: number }> {
    const [matches, total] = await this.matchRepository.findAndCount({
      where: [{ player1Id: userId }, { player2Id: userId }],
      // History only needs display identities. Avoid loading account data into
      // either the public profile or the signed-in player's history query.
      select: {
        id: true,
        puzzleSize: true,
        player1Id: true,
        player2Id: true,
        player1: { id: true, username: true },
        player2: { id: true, username: true },
        player1Score: true,
        player2Score: true,
        player1MmrBefore: true,
        player1MmrAfter: true,
        player2MmrBefore: true,
        player2MmrAfter: true,
        winnerId: true,
        status: true,
        createdAt: true,
        endedAt: true,
      },
      relations: ['player1', 'player2'],
      order: { createdAt: 'DESC' },
      skip: (Math.max(1, Math.floor(page) || 1) - 1) * limit,
      take: limit,
    });

    return { matches, total };
  }

  async getMatchWithSolves(matchId: string): Promise<Match> {
    const match = await this.matchRepository.findOne({
      where: { id: matchId },
      relations: ['player1', 'player2', 'solves'],
    });

    if (!match) {
      throw new NotFoundException('Match not found');
    }

    return match;
  }
}
