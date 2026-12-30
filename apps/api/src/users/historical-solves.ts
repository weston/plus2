import { EntityManager, In, IsNull } from 'typeorm';
import { GhostRace } from '../solo/ghost-race.entity';
import { UserPuzzleStats } from './user-puzzle-stats.entity';

// Earlier builds stored the racer's times but only updated game totals. A
// non-null creditedSet identifies the newer atomic writes, whose times are
// already counted. Combine the two on read, without changing any saved scores.
export async function withHistoricalSolves(manager: EntityManager, stats: UserPuzzleStats[]) {
  if (!stats.length) return [];
  const userIds = [...new Set(stats.map(row => row.userId))];
  const races = await manager.find(GhostRace, {
    where: { racerId: In(userIds), creditedSet: IsNull() },
    select: { racerId: true, puzzleSize: true, racerTimes: true, racerScore: true },
  });
  if (!races.length) return stats;

  const older = new Map<string, { count: number; wins: number; total: number; best: number }>();
  for (const race of races) {
    const times = (race.racerTimes ?? []).filter((time): time is number =>
      time != null && Number.isFinite(time) && time > 0);
    if (!times.length) continue;
    const key = race.racerId + '/' + race.puzzleSize;
    const entry = older.get(key) ?? {count: 0, wins: 0, total: 0, best: Infinity};
    entry.count += times.length;
    entry.wins += Math.min(race.racerScore, times.length);
    entry.total += times.reduce((sum, time) => sum + time, 0);
    entry.best = Math.min(entry.best, ...times);
    older.set(key, entry);
  }

  return stats.map(row => {
    const prior = older.get(row.userId + '/' + row.puzzleSize);
    if (!prior) return row;
    const current = row.avgTimeMs == null ? 0 : row.solvesCompleted;
    return {
      ...row,
      solvesCompleted: row.solvesCompleted + prior.count,
      solvesWon: row.solvesWon + prior.wins,
      bestTimeMs: Math.min(row.bestTimeMs ?? Infinity, prior.best),
      avgTimeMs: Math.round(((row.avgTimeMs ?? 0) * current + prior.total) / (current + prior.count)),
    };
  });
}
