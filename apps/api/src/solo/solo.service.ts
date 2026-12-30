import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository, SelectQueryBuilder } from 'typeorm';
import { writeTransaction } from '../database/write';
import { SoloSession } from './solo-session.entity';
import { SoloSolve } from './solo-solve.entity';
import { GhostRace } from './ghost-race.entity';
import { Match } from '../matches/match.entity';
import { v4 as uuidv4 } from 'uuid';
import { UsersService } from '../users/users.service';
import {
  PuzzleSize,
  MoveRecord,
  GHOST_CLOSE_MMR_RANGE,
  GHOST_WIDE_MMR_RANGE,
  generateScramble,
  getLeagueFromRating,
  getSeedTargetTime,
  calculateGhostRatingChange,
} from '@plus2/shared';

const ROUNDS_PER_SESSION = 5;
const GHOST_AGE_LIMIT_MS = 7 * 24 * 60 * 60 * 1000; // 1 week in ms

// Scrambles come from @plus2/shared generateScramble (proper per-size move set,
// with wide moves on big cubes).

@Injectable()
export class SoloService {
  constructor(
    @InjectRepository(SoloSession)
    private sessionRepository: Repository<SoloSession>,
    @InjectRepository(SoloSolve)
    private solveRepository: Repository<SoloSolve>,
    @InjectRepository(Match)
    private matchRepository: Repository<Match>,
    @InjectRepository(GhostRace)
    private ghostRaceRepository: Repository<GhostRace>,
    private usersService: UsersService,
  ) {}

  // Per-key serialization so rapid moves on the same solve don't clobber each
  // other in the read-modify-write append below.
  private locks = new Map<string, Promise<unknown>>();

  private withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    this.locks.set(key, run);
    run.catch(() => {}).finally(() => {
      if (this.locks.get(key) === run) this.locks.delete(key);
    });
    return run;
  }

  async createSession(userId: string, puzzleSize: PuzzleSize): Promise<SoloSession> {
    // Get user's current MMR for recording
    const stats = await this.usersService.getPuzzleStats(userId, puzzleSize);

    const session = this.sessionRepository.create({
      userId,
      puzzleSize,
      totalRounds: ROUNDS_PER_SESSION,
      completedRounds: 0,
      status: 'in_progress',
      startedAt: new Date(),
      mmrAtRecording: stats.mmr,
      // Freshly generated scrambles = a brand-new scramble set.
      scrambleSetId: uuidv4(),
    });

    return this.sessionRepository.save(session);
  }

  async getSession(sessionId: string): Promise<SoloSession> {
    const session = await this.sessionRepository.findOne({
      where: { id: sessionId },
      relations: ['solves'],
    });
    if (!session) {
      throw new Error('Session not found');
    }
    return session;
  }

  async startRound(sessionId: string, roundNumber: number) {
    return this.withLock(sessionId, () => writeTransaction(this.sessionRepository.manager, async tx => {
      const session = await tx.findOneByOrFail(SoloSession, { id: sessionId });
      if (session.status !== 'in_progress' || roundNumber !== session.completedRounds + 1 ||
          roundNumber > session.totalRounds) return null;
      const existing = await tx.findOneBy(SoloSolve, { sessionId, roundNumber });
      if (existing) return existing;
      return tx.save(tx.create(SoloSolve, {
        sessionId, roundNumber, scramble: generateScramble(session.puzzleSize),
        status: 'inspecting', inspectionStartAt: new Date(),
      }));
    }));
  }

  async startSolving(sessionId: string, roundNumber: number, startMs = Date.now()) {
    return this.withLock(sessionId, () => this.solveRepository.update(
      { sessionId, roundNumber, status: 'inspecting' },
      { status: 'solving', solveStartAt: new Date(startMs) },
    ));
  }

  async recordMove(sessionId: string, roundNumber: number, move: MoveRecord) {
    await this.withLock(sessionId, () => writeTransaction(this.sessionRepository.manager, async tx => {
      const solve = await tx.findOneBy(SoloSolve, { sessionId, roundNumber });
      if (!solve || (solve.status !== 'inspecting' && solve.status !== 'solving')) return;
      if (solve.moves.some(m => m.seq === move.seq)) return;
      solve.moves.push(move);
      if (!/^[xyz]/.test(move.move)) {
        solve.moveCount++;
        solve.status = 'solving';
        solve.solveStartAt ??= new Date();
      }
      await tx.save(solve);
    }));
  }

  async recordSolveComplete(
    sessionId: string, roundNumber: number, isDnf = false,
    moves?: MoveRecord[], clientTimeMs?: number,
  ) {
    return this.withLock(sessionId, () => writeTransaction(this.sessionRepository.manager, async tx => {
      const session = await tx.findOne(SoloSession, {
        where: { id: sessionId },
        lock: tx.connection.options.type === 'postgres' ? { mode: 'pessimistic_write' } : undefined,
      });
      if (!session) return null;
      const solve = await tx.findOneBy(SoloSolve, { sessionId, roundNumber });
      if (!solve) return null;
      const isSessionComplete = roundNumber === session.totalRounds;
      if (solve.status === 'completed' || solve.status === 'dnf') {
        return { timeMs: solve.timeMs, roundNumber, isSessionComplete, duplicate: true };
      }
      if (session.status !== 'in_progress' || roundNumber !== session.completedRounds + 1) return null;
      const now = new Date();
      const elapsed = Math.round(clientTimeMs ?? (solve.solveStartAt
        ? now.getTime() - solve.solveStartAt.getTime() : 0));
      const valid = !isDnf && Number.isSafeInteger(elapsed) && elapsed > 0 && elapsed <= 2147483647;
      solve.status = valid ? 'completed' : 'dnf';
      solve.timeMs = valid ? elapsed : null;
      solve.solveEndAt = now;
      if (moves?.length) {
        solve.moves = moves;
        solve.moveCount = moves.filter(m => !/^[xyz]/.test(m.move)).length;
        if (valid) solve.solveStartAt ??= new Date(now.getTime() - elapsed);
      }
      session.completedRounds = roundNumber;
      await tx.save(solve);
      await tx.save(session);
      return { timeMs: solve.timeMs, roundNumber, isSessionComplete, duplicate: false };
    }));
  }

  async completeSession(sessionId: string): Promise<{
    solves: Array<{ round: number; timeMs: number | null; moveCount: number }>;
    averageTime: number | null;
  }> {
    const session = await this.getSession(sessionId);

    // Get all solves for this session
    const solves = await this.solveRepository.find({
      where: { sessionId },
      order: { roundNumber: 'ASC' },
    });

    if (session.status === 'abandoned' || solves.length !== session.totalRounds ||
        solves.some((s, i) => s.roundNumber !== i + 1 || !['completed', 'dnf'].includes(s.status))) {
      throw new Error('This recording is incomplete');
    }

    const solveResults = solves.map(s => ({
      round: s.roundNumber,
      timeMs: s.timeMs,
      moveCount: s.moveCount,
    }));

    // Calculate average (excluding DNFs)
    const validTimes = solves.filter(s => s.timeMs !== null).map(s => s.timeMs!);
    const averageTime = validTimes.length > 0
      ? Math.round(validTimes.reduce((a, b) => a + b, 0) / validTimes.length)
      : null;

    // Update session
    await this.sessionRepository.update({ id: sessionId, status: 'in_progress' }, {
      status: 'completed', endedAt: new Date(), averageTimeMs: averageTime,
    });

    return {
      solves: solveResults,
      averageTime,
    };
  }

  async abandonSession(sessionId: string): Promise<void> {
    // Only abandon a session that's still in progress, so we never overwrite a
    // already-completed session's status/endedAt.
    await this.sessionRepository.update(
      { id: sessionId, status: 'in_progress' },
      {
        status: 'abandoned',
        endedAt: new Date(),
      },
    );
  }

  // Counts, direct challenges and automatic matching use exactly the same
  // definition. Older snapshots may have no average, no children, or gaps.
  private playableRecordings() {
    return this.sessionRepository.createQueryBuilder('session')
      .where("session.status = 'completed'")
      .andWhere('session.total_rounds > 0 AND session.completed_rounds = session.total_rounds')
      .andWhere(`session.total_rounds = (SELECT COUNT(*) FROM solo_solves s
        WHERE s.session_id = session.id AND s.round_number BETWEEN 1 AND session.total_rounds
          AND TRIM(s.scramble) <> ''
          AND (s.status = 'dnf' OR (s.status = 'completed' AND s.time_ms > 0)))`)
      .andWhere(`EXISTS (SELECT 1 FROM solo_solves s WHERE s.session_id = session.id
        AND s.status = 'completed' AND s.time_ms > 0)`);
  }

  private availableRecordings(racerId: string, puzzleSize: PuzzleSize) {
    return this.playableRecordings()
      .andWhere('session.puzzleSize = :puzzleSize AND session.userId <> :racerId', { puzzleSize, racerId })
      .andWhere(`NOT EXISTS (SELECT 1 FROM ghost_races r
        JOIN solo_sessions source ON source.id = r.ghost_session_id
        WHERE r.racer_id = :racerId AND (r.ghost_session_id = session.id
          OR source.scramble_set_id = session.scramble_set_id))`)
      .andWhere(`NOT EXISTS (SELECT 1 FROM matches m WHERE
        (m.player1_id = :racerId OR m.player2_id = :racerId) AND m.scramble_set_id = session.scramble_set_id)`)
      .andWhere(`NOT EXISTS (SELECT 1 FROM solo_sessions own WHERE
        own.user_id = :racerId AND own.scramble_set_id = session.scramble_set_id)`);
  }

  private async pickRecording(query: SelectQueryBuilder<SoloSession>) {
    // Pick before joining children so the random ordering is per recording.
    const choice = await query.select('session.id').orderBy('RANDOM()').limit(1).getOne();
    if (!choice) return null;
    return this.sessionRepository.findOne({ where: { id: choice.id }, relations: ['solves'] });
  }

  async getRandomGhostSession(
    puzzleSize: PuzzleSize, racerId: string, aroundMmr: number, mmrRange: number,
  ) {
    return this.pickRecording(this.availableRecordings(racerId, puzzleSize)
      .andWhere('session.mmrAtRecording BETWEEN :minMmr AND :maxMmr', {
        minMmr: aroundMmr - mmrRange, maxMmr: aroundMmr + mmrRange,
      }));
  }

  async getUserSessions(
    userId: string,
    page = 1,
    limit = 20,
  ): Promise<{ sessions: SoloSession[]; total: number }> {
    const [sessions, total] = await this.sessionRepository.findAndCount({
      where: { userId, status: 'completed' },
      relations: ['solves'],
      order: { createdAt: 'DESC' },
      skip: (Math.max(1, Math.floor(page) || 1) - 1) * limit,
      take: limit,
    });

    return { sessions, total };
  }

  /**
   * Get the count of ghost recordings for a user
   */
  async getUserGhostRecordingCount(userId: string): Promise<number> {
    return this.playableRecordings().andWhere('session.userId = :userId', { userId }).getCount();
  }

  async getAvailableGhostCountFromUser(racerId: string, ghostUserId: string, puzzleSize: PuzzleSize) {
    return this.availableRecordings(racerId, puzzleSize)
      .andWhere('session.userId = :ghostUserId', { ghostUserId }).getCount();
  }

  async findGhostFromUser(racerId: string, ghostUserId: string, puzzleSize: PuzzleSize) {
    const recording = await this.pickRecording(this.availableRecordings(racerId, puzzleSize)
      .andWhere('session.userId = :ghostUserId', { ghostUserId }));
    return this.describeRecording(recording);
  }

  private async describeRecording(ghostSession: SoloSession | null) {
    if (!ghostSession) return null;
    const { userId: ghostUserId, puzzleSize } = ghostSession;
    const ghostUser = await this.usersService.findById(ghostUserId);
    const ghostStats = await this.usersService.getPuzzleStats(ghostUserId, puzzleSize);

    const ghostAge = Date.now() - ghostSession.createdAt.getTime();
    const isOldGhost = ghostAge > GHOST_AGE_LIMIT_MS;

    return {
      ghostSession,
      ghostUser: {
        id: ghostUser.id,
        username: ghostUser.username,
        country: ghostUser.country || null,
        gamesPlayed: ghostStats?.gamesPlayed || 0,
        gamesWon: ghostStats?.gamesWon || 0,
        cubeColors: ghostUser.preferences?.cubeColors ?? null,
        cubeLogo: ghostUser.preferences?.cubeLogo ?? null,
      },
      isOldGhost,
    };
  }

  // ============================================================================
  // GHOST RACING
  // ============================================================================

  /**
   * Find a ghost session to race against, matched by skill level
   */
  async findGhostToRace(userId: string, puzzleSize: PuzzleSize) {
    const stats = await this.usersService.getPuzzleStats(userId, puzzleSize);
    for (const range of [GHOST_CLOSE_MMR_RANGE, GHOST_WIDE_MMR_RANGE]) {
      const match = await this.getRandomGhostSession(puzzleSize, userId, stats.mmr, range);
      if (match) return this.describeRecording(match);
    }
    return null;
  }

  /**
   * Get the ghost's solve data for a specific round
   */
  getGhostSolveForRound(
    ghostSession: SoloSession,
    roundNumber: number,
  ): SoloSolve | undefined {
    return ghostSession.solves?.find(s => s.roundNumber === roundNumber);
  }

  /**
   * Snapshot a set of solves into a completed ghost session so others can race
   * it. Used to grow the ghost pool from ranked play (and, later, zen). Every
   * player's solves feed the pool — there is no opt-out.
   */
  async recordGhost(
    userId: string,
    puzzleSize: PuzzleSize,
    mmr: number,
    solves: Array<{
      roundNumber: number;
      scramble: string;
      timeMs: number | null;
      moves: MoveRecord[];
      inspectionStartAt?: Date | null;
      solveStartAt?: Date | null;
    }>,
    scrambleSetId?: string | null,
  ): Promise<void> {
    const valid = [...solves].sort((a, b) => a.roundNumber - b.roundNumber);
    if (valid.some((s, i) => !s.scramble?.trim() || s.roundNumber !== i + 1)) return;
    const times = valid.flatMap(s => s.timeMs != null && s.timeMs > 0 ? [s.timeMs] : []);
    if (!times.length) return;
    await writeTransaction(this.sessionRepository.manager, async tx => {
      const session = tx.create(SoloSession, {
        averageTimeMs: Math.round(times.reduce((sum, t) => sum + t, 0) / times.length),
        userId,
        puzzleSize,
        totalRounds: valid.length,
        completedRounds: valid.length,
        status: 'completed',
        startedAt: new Date(),
        endedAt: new Date(),
        mmrAtRecording: mmr,
        // Inherit the source's scramble-set identity (match or raced ghost);
        // a missing id means these scrambles are their own new lineage.
        scrambleSetId: scrambleSetId ?? uuidv4(),
      });
      await tx.save(session);

      // Dates can arrive as Date objects or (from some drivers) strings.
      const toMs = (v: unknown): number | null => {
        if (v == null) return null;
        if (typeof v === 'number') return v;
        const t = new Date(v as string | Date).getTime();
        return Number.isNaN(t) ? null : t;
      };

      const entities = valid.map((s) => {
        const inspMs = toMs(s.inspectionStartAt);
        // Normalize per-move timing to inspection-relative tMs — the field the
        // ghost replay actually plays back. Match-recorded moves only carry an
        // ABSOLUTE clientTs (solveStart + offset); without this conversion a
        // ghost snapshotted from a ranked match replays with fabricated timing.
        const moves = (s.moves || []).map((m) => {
          if (typeof m.tMs === 'number') return m;
          if (typeof m.clientTs === 'number' && m.clientTs > 1e10 && inspMs != null) {
            return { ...m, tMs: Math.max(0, m.clientTs - inspMs) };
          }
          return m;
        });

        return tx.create(SoloSolve, {
          sessionId: session.id,
          roundNumber: s.roundNumber,
          scramble: s.scramble,
          status: s.timeMs != null ? 'completed' : 'dnf',
          timeMs: s.timeMs ?? null,
          moves,
          moveCount: moves.filter(m => !/^[xyz]/.test(m.move)).length,
          inspectionStartAt: s.inspectionStartAt ?? undefined,
          solveStartAt: s.solveStartAt ?? undefined,
        });
      });
      await tx.save(entities);
    });
  }

  /**
   * Build a synthetic "seed" ghost — a pace bot at the player's level. Used as the
   * last fallback in ranked when no human and no real ghost is available, so there
   * is ALWAYS an opponent. Not persisted; flagged isSeed so no GhostRace row is saved.
   */
  buildSeedGhost(
    puzzleSize: PuzzleSize,
    mmr: number,
  ): {
    ghostSession: SoloSession;
    ghostUser: { id: string; username: string; country: string | null; gamesPlayed: number; gamesWon: number };
    isOldGhost: boolean;
    isSeed: boolean;
  } {
    const league = getLeagueFromRating(mmr);
    const target = getSeedTargetTime(puzzleSize, league);

    const solves: SoloSolve[] = [];
    for (let i = 0; i < ROUNDS_PER_SESSION; i++) {
      const jitter = 1 + (Math.random() * 0.2 - 0.1); // ±10%
      solves.push({
        roundNumber: i + 1,
        scramble: generateScramble(puzzleSize),
        timeMs: Math.round(target * jitter),
        moves: [],
      } as unknown as SoloSolve);
    }

    const ghostSession = {
      id: `seed_${puzzleSize}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
      userId: 'seed',
      puzzleSize,
      mmrAtRecording: mmr,
      createdAt: new Date(),
      solves,
    } as unknown as SoloSession;

    const label = league.charAt(0).toUpperCase() + league.slice(1);
    return {
      ghostSession,
      ghostUser: { id: 'seed', username: `${label} Pace`, country: null, gamesPlayed: 0, gamesWon: 0 },
      isOldGhost: false,
      isSeed: true,
    };
  }

  /** Seed ghost sized to a user's current MMR for the given puzzle. */
  async buildSeedGhostForUser(userId: string, puzzleSize: PuzzleSize) {
    const stats = await this.usersService.getPuzzleStats(userId, puzzleSize);
    return this.buildSeedGhost(puzzleSize, stats.mmr);
  }

  // A race ID is generated on the server. Recording a result, crediting
  // solves, and changing the racer's rating must commit or roll back together.
  async settleGhostRace(input: {
    raceId: string; racerId: string; puzzleSize: PuzzleSize; ghostSessionId: string;
    userTimes: (number | null)[]; abandoned: boolean;
  }) {
    const { racerId, puzzleSize, ghostSessionId, raceId, abandoned } = input;
    return writeTransaction(this.ghostRaceRepository.manager, async tx => {
      await this.usersService.lockStats(tx, racerId);
      const previous = await tx.findOneBy(GhostRace, { id: raceId, racerId });
      if (previous) return this.result(previous);

      const session = await tx.findOneOrFail(SoloSession, {
        where: { id: ghostSessionId, puzzleSize, status: 'completed' }, relations: ['solves'],
      });
      const creditedSet = session.scrambleSetId ?? session.id;
      const duplicate = await tx.createQueryBuilder(GhostRace, 'race')
        .innerJoin('race.ghostSession', 'source')
        .where('race.racerId = :racerId', { racerId })
        .andWhere('(source.id = :ghostSessionId OR source.scrambleSetId = :creditedSet)',
          { ghostSessionId, creditedSet })
        .getExists();
      if (duplicate || session.userId === racerId) throw new ConflictException('Already raced this recording');

      const ghostTimes = session.solves.sort((a,b) => a.roundNumber - b.roundNumber).map(s => s.timeMs);
      if (!ghostTimes.length || ghostTimes.length !== session.totalRounds ||
          input.userTimes.length > ghostTimes.length || (!abandoned && input.userTimes.length !== ghostTimes.length)) {
        throw new ConflictException('Incomplete race');
      }
      const racerTimes = ghostTimes.map((_, i) => input.userTimes[i] ?? null);
      let racerScore = 0, ghostScore = 0;
      for (const [i, time] of racerTimes.entries()) {
        const other = ghostTimes[i];
        const win = time != null && (other == null || time < other);
        if (win) racerScore++;
        else if (other != null && (time == null || other < time)) ghostScore++;
        if (time != null) await this.usersService.incrementSolveStats(racerId, puzzleSize, win, time, tx);
      }
      const racerWon = !abandoned && racerScore > ghostScore;
      const draw = !abandoned && racerScore === ghostScore;
      const stats = await this.usersService.getPuzzleStats(racerId, puzzleSize, tx);
      const before = stats.mmr;
      const ghostMmrAtRecording = session.mmrAtRecording ?? 1000;
      const delta = calculateGhostRatingChange(
        before, ghostMmrAtRecording, draw ? 0.5 : racerWon ? 1 : 0, stats.isProvisional,
      );
      const after = Math.max(0, before + delta);
      await this.usersService.updateRatingDirect(racerId, puzzleSize, after, racerWon, tx);
      const row = tx.create(GhostRace, {
        id: raceId, racerId, ghostSessionId, puzzleSize, ghostUserId: session.userId,
        abandoned, racerScore, ghostScore, racerWon, creditedSet,
        racerMmrBefore: before, racerMmrAfter: after, racerLeagueAfter: getLeagueFromRating(after),
        isOldGhost: Date.now() - session.createdAt.getTime() > GHOST_AGE_LIMIT_MS,
        ghostMmrAtRecording, racerTimes, ghostTimes,
      });
      await this.saveGhostRace(row, tx);
      return this.result(row);
    });
  }

  async getSettledResult(racerId: string, raceId: string) {
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(raceId)) return null;
    const row = await this.ghostRaceRepository.findOneBy({ id: raceId, racerId });
    return row ? this.result(row) : null;
  }

  private result(row: GhostRace) {
    return {
      userWins: row.racerScore, ghostWins: row.ghostScore, userWon: row.racerWon,
      outcome: row.outcome, abandoned: row.abandoned, mmrBefore: row.racerMmrBefore,
      mmrDelta: row.racerMmrAfter - row.racerMmrBefore, newMmr: row.racerMmrAfter,
      newLeague: row.racerLeagueAfter,
    };
  }

  private async saveGhostRace(row: GhostRace, tx: EntityManager) {
    return tx.insert(GhostRace, row);
  }

  /**
   * Get a user's ghost race history (for Recent Matches display)
   */
  async getUserGhostRaces(
    userId: string,
    page = 1,
    limit = 20,
  ): Promise<{ races: GhostRace[]; total: number }> {
    const [races, total] = await this.ghostRaceRepository.findAndCount({
      where: { racerId: userId },
      relations: ['ghostUser'],
      order: { createdAt: 'DESC' },
      skip: (Math.max(1, Math.floor(page) || 1) - 1) * limit,
      take: limit,
    });

    return { races, total };
  }

  /**
   * Get ghost races where the user's ghost was used (others racing against their recordings)
   */
  async getGhostRacesAgainstUser(
    userId: string,
    page = 1,
    limit = 20,
  ): Promise<{ races: GhostRace[]; total: number }> {
    const [races, total] = await this.ghostRaceRepository.findAndCount({
      where: { ghostUserId: userId },
      relations: ['racer'],
      order: { createdAt: 'DESC' },
      skip: (Math.max(1, Math.floor(page) || 1) - 1) * limit,
      take: limit,
    });

    return { races, total };
  }
}
