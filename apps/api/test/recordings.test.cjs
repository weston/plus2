const assert = require('node:assert/strict');
const { dataTest, size } = require('./fixtures.cjs');

dataTest('G06 | late completion preserves the already recorded result', async ({a, solo}) => {
  const session = await solo.createSession(a, size);
  await solo.startRound(session.id, 1);
  await solo.recordSolveComplete(session.id, 1, false, [], 9000);
  await solo.recordSolveComplete(session.id, 1, true, []);
  assert.equal((await solo.getSession(session.id)).solves[0].timeMs, 9000);
});

dataTest('G08 | profile availability agrees with seen scramble sets', async ({game, a, b, solo}) => {
  const m = await game();
  await solo.recordGhost(a, size, 1000, [{roundNumber: 1, scramble: 'U R', timeMs: 10500, moves: []}], m.scrambleSetId);
  assert.equal(await solo.findGhostFromUser(b, a, size), null);
  assert.equal(await solo.getAvailableGhostCountFromUser(b, a, size), 0);
});

dataTest('G09 | five DNFs cannot enter the ranked ghost pool', async ({a, b, solo}) => {
  const session = await solo.createSession(a, size);
  for (let i = 1; i <= 5; i++) {
    await solo.startRound(session.id, i);
    await solo.recordSolveComplete(session.id, i, true, []);
  }
  await solo.completeSession(session.id);
  assert.equal(Boolean(await solo.findGhostFromUser(b, a, size)), false);
});

dataTest('G10 | failed children roll back the parent and older empty or incomplete rows stay hidden', async ({a,b,repo,solo}) => {
  const db = repo.SoloSolve.manager;
  await db.query("CREATE TRIGGER fail BEFORE INSERT ON solo_solves BEGIN SELECT RAISE(ABORT, 'interrupt'); END");
  const solves = [{roundNumber: 1, scramble: 'U R', timeMs: 10500, moves: []}];
  await assert.rejects(solo.recordGhost(a, size, 1000, solves), /interrupt/);
  assert.equal(await repo.SoloSession.count(), 0);
  await db.query('DROP TRIGGER fail');
  await repo.SoloSession.save({userId:a, status:'completed', puzzleSize:size, totalRounds:1, completedRounds:1});
  assert.equal(await solo.findGhostToRace(b, size), null);
  assert.equal(await solo.getAvailableGhostCountFromUser(b, a, size), 0);
  await solo.recordGhost(a, size, 1000, solves);
  const pick = await solo.findGhostToRace(b, size);
  assert.equal(pick.ghostSession.solves.length, 1);
  assert.equal(await solo.getUserGhostRecordingCount(a), 1);
  assert.equal(await solo.getAvailableGhostCountFromUser(b, a, size), 1);
  assert.equal(await solo.getAvailableGhostCountFromUser(a, a, size), 0);
  await repo.SoloSession.update(pick.ghostSession.id, {totalRounds:2,completedRounds:2});
  assert.equal(await solo.getAvailableGhostCountFromUser(b, a, size), 0);
});

async function ghostFixture({a, b, solo, tab, gateway}) {
  const session = await solo.createSession(a, size);
  for (let i = 1; i <= 5; i++) {
    await solo.startRound(session.id, i);
    await solo.recordSolveComplete(session.id, i, false, [], 12000 + i);
  }
  await solo.completeSession(session.id);
  return async () => {
    const opponent = await solo.findGhostFromUser(b, a, size);
    if (!opponent) return null;
    const socket = tab(b);
    gateway.beginGhostRace(socket, size, opponent);
    if (!socket.ghostRaceId) return null;
    const id = socket.ghostRaceId;
    return {id, socket, state: gateway.activeGhostRaces.get(id)};
  };
}

dataTest('Control | a single ghost race updates the racer once and leaves the owner unchanged', async ctx => {
  const open = await ghostFixture(ctx);
  const race = await open();
  race.state.userTimes = [10000, 10000, 10000, 10000, 10000];
  await ctx.gateway.finishGhostRace(race.id);
  await ctx.gateway.finishGhostRace(race.id);
  assert.equal((await ctx.stats(ctx.b)).gamesPlayed, 1);
  assert.equal((await ctx.stats(ctx.a)).gamesPlayed, 0);
  assert.equal(await ctx.repo.GhostRace.count(), 1);
});

dataTest('G02 | the ghost timer and timeout begin no later than inspection expiry', async ctx => {
  const open = await ghostFixture(ctx);
  const race = await open();
  await ctx.gateway.startGhostRaceRound(race.id);
  clearTimeout(race.state.inspectionTimer);
  ctx.gateway.handleGhostRaceInspectionEnd(race.id);
  assert.ok(race.socket.messages.some(e => e.kind === 'ghost_race_inspection_end'));
  assert.ok(Number.isFinite(race.state.solveStartedAtMono), 'server start time missing');
  assert.ok(race.state.solveTimeout);
});

dataTest('G04 | a failed ghost history write cannot leave only a rating change', async ctx => {
  const open = await ghostFixture(ctx);
  const race = await open();
  race.state.userTimes = [10000, 10000, 10000, 10000, 10000];
  const save = ctx.solo.saveGhostRace;
  ctx.solo.saveGhostRace = async () => {throw Error('simulated history interruption');};
  try {
    await ctx.gateway.finishGhostRace(race.id);
  } catch (e) {
    assert.equal(e.message, 'simulated history interruption');
  }
  const history = await ctx.repo.GhostRace.countBy({racerId: ctx.b});
  assert.equal(history, 0);
  assert.equal((await ctx.stats(ctx.b)).gamesPlayed, history);
  assert.equal((await ctx.stats(ctx.b)).solvesCompleted, 0);
  ctx.solo.saveGhostRace = save;
  await ctx.gateway.finishGhostRace(race.id);
  assert.equal((await ctx.stats(ctx.b)).gamesPlayed, 1);
});

dataTest('G05 | a solo round with no streamed turns still starts at inspection expiry', async ({a, tab, solo, gateway}) => {
  const session = await solo.createSession(a, size);
  const socket = tab(a);
  socket.soloSessionId = session.id;
  const state = {userId: a, currentRound: 0, totalRounds: 5};
  gateway.activeSoloSessions.set(session.id, state);
  await gateway.startSoloRound(session.id);
  clearTimeout(state.inspectionTimer);
  gateway.handleSoloInspectionEnd(session.id);
  assert.ok(socket.messages.some(e => e.kind === 'solo_inspection_end'));
  assert.ok(Number.isFinite(state.solveStartedAtMono), 'server start time missing');
  assert.ok(state.solveTimeout);
});

dataTest('G15 | two tabs cannot count the same ghost recording twice', async ctx => {
  const open = await ghostFixture(ctx);
  const left = await open();
  assert.ok(left);
  const right = await open();
  for (const race of [left, right].filter(Boolean)) {
    race.state.userTimes = [10000, 10000, 10000, 10000, 10000];
    await ctx.gateway.finishGhostRace(race.id);
  }
  assert.equal(await ctx.repo.GhostRace.countBy({racerId: ctx.b}), 1);
  assert.equal((await ctx.stats(ctx.b)).gamesPlayed, 1);
});


dataTest('G07 | two advances and a late finish leave the next round playable', async ctx => {
  const {gateway} = ctx;
  const {socket, id, state} = await (await ghostFixture(ctx))();
  socket.identifiedRounds = true;
  await gateway.startGhostRaceRound(id);
  const data = {raceId:id, round:1, isDnf:true};
  await gateway.handleGhostRaceComplete(socket, data);
  await Promise.all([gateway.handleGhostRaceSkip(socket, data), gateway.handleGhostRaceSkip(socket, data)]);
  await gateway.handleGhostRaceComplete(socket, data);
  await gateway.handleGhostRaceSkip(socket, data);
  assert.equal(state.currentRound, 2);
  assert.deepEqual(state.userTimes, [null]);
  assert.equal(socket.messages.filter(m => m.kind === 'ghost_race_round_start').length, 2);
});

dataTest('G05 G06 | one start clock, duplicate completion and delayed Next do not skip a solve', async ctx => {
  const {gateway,tab,a,solo} = ctx;
  const socket = tab(a);
  await gateway.handleSoloStart(socket, {puzzleSize:size, identifiedRounds:true});
  const sessionId = socket.soloSessionId;
  const state = gateway.activeSoloSessions.get(sessionId);
  const data = {sessionId, round:1, timeMs:9500, moves:[{seq:1,move:'U',tMs:0}]};
  gateway.handleSoloClock(socket, data);
  const timer = state.solveTimeout;
  assert.ok(timer);
  gateway.handleSoloClock(socket, data);
  assert.equal(state.solveTimeout, timer);
  await Promise.all([gateway.handleSoloComplete(socket,data),gateway.handleSoloComplete(socket,{...data,isDnf:true})]);
  await Promise.all([gateway.handleSoloNext(socket,data),gateway.handleSoloNext(socket,data)]);
  await gateway.handleSoloComplete(socket, data);
  await gateway.handleSoloNext(socket, data);
  assert.equal(state.currentRound, 2);
  const stored = await solo.getSession(sessionId);
  assert.equal(stored.completedRounds, 1);
  assert.equal(stored.solves.find(s => s.roundNumber === 1).timeMs, 9500);
  assert.equal(socket.messages.filter(m => m.kind === 'solo_solve_result').length, 1);
});

dataTest('G11 R06 | a tie stays a draw in both profiles and only the racer earns solve stats', async ctx => {
  const {UsersController} = require('../dist/users/users.controller');
  const {gateway,solo,users,stats,a,b} = ctx;
  const {socket,id,state} = await (await ghostFixture(ctx))();
  state.userTimes = state.ghostTimes.slice();
  await gateway.finishGhostRace(id);
  const end = socket.messages.find(m => m.kind === 'ghost_race_end').data;
  assert.equal(end.outcome, 'draw');
  assert.equal(end.mmrDelta, 0);
  const controller = new UsersController(users,ctx.matches,solo);
  for (const id of [a,b]) {
    const {races} = await controller.getUserGhostRaces(id, 1);
    assert.equal(races[0].outcome, 'draw');
    assert.equal(races[0].won, null);
  }
  assert.equal((await users.getMmrHistory(b)).length, 1);
  assert.equal((await users.getMmrHistory(a)).length, 0);
  assert.equal((await stats(a)).solvesCompleted, 0);
  const s = await stats(b);
  assert.deepEqual([s.solvesCompleted,s.solvesWon,s.bestTimeMs,s.gamesWon], [5,0,12001,0]);
  assert.equal((await users.getSolveTimeHistory(b)).length, 5);
  await solo.recordGhost(b,size,1000,state.userTimes.map((timeMs,i) => ({
    timeMs,roundNumber:i+1,scramble:'R U',moves:[],
  })),state.scrambleSetId);
  assert.equal((await users.getSolveTimeHistory(b)).length, 5);
});

dataTest('G12 | resigning while ahead is a forfeit even with three finished wins', async ctx => {
  const {gateway,stats,b} = ctx;
  const {socket,state} = await (await ghostFixture(ctx))();
  state.userTimes = [5000,6000,7000];
  await gateway.handleGhostRaceAbandon(socket);
  const end = socket.messages.find(m => m.kind === 'ghost_race_end').data;
  assert.equal(end.abandoned, true);
  assert.equal(end.outcome, 'loss');
  assert.ok(end.mmrDelta < 0);
  const s = await stats(b);
  assert.equal(s.gamesWon, 0);
  assert.equal(s.solvesCompleted, 3);
});

dataTest('G03 | transport loss allows the same player to resume, without starting a second clock', async ctx => {
  const {gateway, tab,b} = ctx;
  const {socket, id, state} = await (await ghostFixture(ctx))();
  socket.identifiedRounds = true;
  await gateway.startGhostRaceRound(id);
  gateway.startGhostClock(id);
  const origin = state.solveStartedAtMono;
  socket.connected = false;
  gateway.server.sockets.delete(socket.id);
  gateway.handleDisconnect(socket);
  assert.ok(state.disconnectTimer);
  const restored = tab(b);
  await gateway.resumeRecording(restored, {mode:'race',id,round:1,phase:'inspecting'});
  assert.equal(restored.ghostRaceId, id);
  assert.equal(state.disconnectTimer, undefined);
  assert.equal(state.solveStartedAtMono, origin);
  assert.ok(restored.messages.some(m => m.kind === 'recording_resumed'));
  assert.equal((await ctx.stats(b)).gamesPlayed, 0);
});

dataTest('R06 | older race times count once in both profile routes and both leaderboards', async ctx => {
  const {b, users, gateway, stats, repo, board} = ctx;
  const {id, state} = await (await ghostFixture(ctx))();
  state.userTimes = [3000, null, 6000, null, 18000];
  await gateway.finishGhostRace(id);
  const read = async () => (await users.getProfile(b)).stats.find(s => s.puzzleSize === size);
  assert.equal((await read()).solvesCompleted, 3);

  // Recreate the pre-upgrade state. A live solve is in the counters and
  // this ghost race has times in its own row but has no credit marker.
  await repo.GhostRace.update({racerId: b}, {creditedSet: null});
  await repo.UserPuzzleStats.update({userId: b, puzzleSize: size}, {
    solvesCompleted: 1, solvesWon: 1, avgTimeMs: 9000, bestTimeMs: 9000,
  });
  const byName = await users.getProfileByUsername('testtwo');
  for (const row of [await read(), byName.stats.find(s => s.puzzleSize === size), await read()]) {
    assert.deepEqual([row.solvesCompleted, row.solvesWon, row.bestTimeMs, row.avgTimeMs],
      [4, 3, 3000, 9000]);
    assert.equal(row.gamesPlayed, 1);
  }
  assert.equal((await stats(b)).solvesCompleted, 1, 'reading a profile must not modify stored counters');
  for (const table of [await board.getGlobalLeaderboard(), await board.getPuzzleLeaderboard(size)]) {
    assert.equal(table.entries.find(row => row.userId === b).bestTimeMs, 3000);
  }
});
