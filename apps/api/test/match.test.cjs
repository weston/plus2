const assert = require('node:assert/strict');
const { dataTest, size } = require('./fixtures.cjs');

dataTest('Control | live solve beats DNF and a sequential duplicate is ignored', async ({game, matches, a, b}) => {
  const m = await game();
  await matches.startRound(m.id, 1);
  await matches.recordSolveComplete(m.id, 1, a, 12000);
  const result = await matches.recordDNF(m.id, 1, b);
  assert.equal(result.winner, 'p1');
  assert.equal(await matches.recordDNF(m.id, 1, b), null);
});

dataTest('M01 | completed sides stay terminal after a burst of turns', async ({a, b, game, matches}) => {
  const m = await game();
  await matches.startRound(m.id, 1);
  const moves = Array.from({length: 12}, (_, i) => matches.recordMove(m.id, 1, a, {
    seq: i + 1, move: 'R', clientTs: Date.now(), serverTs: Date.now(),
  }));
  await Promise.all([...moves, matches.recordSolveComplete(m.id, 1, a, 13000, 12)]);
  const result = await matches.recordDNF(m.id, 1, b);
  assert.equal(result.roundComplete, true);
  assert.equal(result.winner, 'p1');
});

dataTest('M05 | resignation preserves the prior double DNF', async ({a, b, game, matches, repo}) => {
  const m = await game();
  await matches.startRound(m.id, 1);
  await matches.recordDNF(m.id, 1, a);
  await matches.recordDNF(m.id, 1, b);
  await matches.startRound(m.id, 2);
  await matches.forfeitMatch(m.id, a);
  const first = await repo.Solve.findOneBy({matchId: m.id, roundNumber: 1});
  assert.ok(!first.p1IsWinner && !first.p2IsWinner);
});

dataTest('M08 | inspection rotation leaves the solve clock unstarted', async ({a, game, matches, repo}) => {
  const m = await game();
  await matches.startRound(m.id, 1);
  await matches.recordMove(m.id, 1, a, {seq: 1, move: 'x', clientTs: Date.now(), serverTs: Date.now()});
  const s = await repo.Solve.findOneBy({matchId: m.id, roundNumber: 1});
  assert.equal(s.p1Status, 'inspecting');
  assert.equal(s.p1SolveStartAt, null);
});

dataTest('M04 | a corrected solve duration fits an integer time column', async ({context, a, b, tab, game, gateway, matches, repo}) => {
  const m = await game();
  await matches.startRound(m.id, 1);
  const x = tab(a);
  x.matchId = m.id;
  gateway.activeMatches.set(m.id, {player1Id: a, player2Id: b, currentRound: 1, player1SolveStartMono: 500});
  context.mock.method(performance, 'now', () => 13000.375);
  context.mock.method(console, 'warn', () => {});
  await gateway.handleSolveComplete(x, {timeMs: 7300});
  const row = await repo.Solve.findOneBy({matchId: m.id, roundNumber: 1});
  assert.equal(row.p1Status, 'completed');
  assert.ok(Number.isInteger(row.p1TimeMs), 'integer milliseconds required');
  assert.ok(Math.abs(row.p1TimeMs - 12500.375) < 1);
});

dataTest('R04 | a replay copy of a live match creates no new progress samples', async ({a, b, game, matches, users, solo}) => {
  const m = await game();
  const source = [];
  for (let i = 1; i <= 3; i++) {
    const {scramble} = await matches.startRound(m.id, i);
    await matches.recordSolveComplete(m.id, i, a, 11000 + i);
    await matches.recordDNF(m.id, i, b);
    source.push({roundNumber: i, scramble, timeMs: 11000 + i, moves: []});
  }
  const result = await matches.completeMatch(m.id);
  assert.equal((await users.getSolveTimeHistory(a)).length, 3);
  await solo.recordGhost(a, size, result.p1NewMmr, source, m.scrambleSetId);
  assert.equal((await users.getSolveTimeHistory(a)).length, 3);
});

dataTest('M02 | turns are stored in sequence once, and a late turn cannot reopen a solve', async ({game, a, b, matches, repo}) => {
  const m = await game();
  await matches.startRound(m.id, 1);
  const turn = seq => matches.recordMove(m.id, 1, a, {
    seq, move: seq === 1 ? 'y' : 'R', clientTs: 20 + seq, serverTs: 40 + seq,
  });
  await Promise.all([turn(1), turn(3), turn(2), turn(3), turn(4),
    matches.recordSolveComplete(m.id, 1, a, 10000, 3), turn(5), matches.recordDNF(m.id, 1, b)]);
  const row = await repo.Solve.findOneBy({matchId: m.id});
  assert.deepEqual(row.p1Moves.map(m => m.seq), [1, 2, 3]);
  assert.equal(row.p1MoveCount, 2);
  assert.equal(row.p1Status, 'completed');
  assert.equal(row.p1TimeMs, 10000);
});

dataTest('M05 | a forfeit credits an already completed solve once', async ({game, a, b, matches, stats}) => {
  const m = await game();
  await matches.startRound(m.id, 1);
  await matches.recordSolveComplete(m.id, 1, b, 13000);
  const end = await matches.forfeitMatch(m.id, a);
  assert.equal(end.p2Score, 3);
  assert.equal(end.p1Score, 0);
  assert.equal(await matches.forfeitMatch(m.id, a), null);
  assert.equal((await stats(a)).solvesCompleted, 0);
  const s = await stats(b);
  assert.deepEqual([s.solvesCompleted, s.solvesWon, s.avgTimeMs], [1, 1, 13000]);
});

dataTest('M03 | a concurrent finish and forfeit award each player one game', async ({a, b, game, repo, matches, stats}) => {
  const m = await game();
  await repo.Match.update(m.id, {player1Score: 3});
  const ends = await Promise.all([matches.completeMatch(m.id), matches.forfeitMatch(m.id, a)]);
  assert.equal(ends.filter(Boolean).length, 1);
  assert.equal((await matches.getMatch(m.id)).winnerId, a);
  assert.deepEqual([(await stats(a)).gamesPlayed, (await stats(b)).gamesPlayed], [1, 1]);
});

dataTest('M12 | a failed save rolls back score, rating and stats before a retry', async ({game, a, b, repo, stats, matches}) => {
  const m = await game();
  const db = repo.Solve.manager;
  await matches.startRound(m.id, 1);
  await matches.recordSolveComplete(m.id, 1, a, 12500);
  await db.query("CREATE TRIGGER fail BEFORE UPDATE ON solves BEGIN SELECT RAISE(ABORT, 'interrupt'); END");
  await assert.rejects(matches.recordDNF(m.id, 1, b), /interrupt/);
  await db.query('DROP TRIGGER fail');
  assert.equal((await stats(a)).solvesCompleted, 0);
  assert.equal((await matches.getMatch(m.id)).player1Score, 0);
  await matches.recordDNF(m.id, 1, b);
  assert.equal((await stats(a)).solvesCompleted, 1);
  await db.query("CREATE TRIGGER fail BEFORE UPDATE ON matches BEGIN SELECT RAISE(ABORT, 'interrupt'); END");
  await assert.rejects(matches.forfeitMatch(m.id, b), /interrupt/);
  await db.query('DROP TRIGGER fail');
  assert.equal((await stats(a)).gamesPlayed, 0);
  await matches.forfeitMatch(m.id, b);
  assert.equal((await stats(a)).gamesPlayed, 1);
  assert.equal((await stats(b)).gamesPlayed, 1);
});
