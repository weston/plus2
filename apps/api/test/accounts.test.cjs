const assert = require('node:assert/strict');
const {dataTest, shared, size, load} = require('./fixtures.cjs');
const {pageLimit, pageNumber} = load('pagination');

dataTest('new league is consistent with the starting rating', async ({a, stats}) => {
  const initial = await stats(a);
  assert.equal(initial.league, shared.getLeagueFromRating(initial.mmr));
});

dataTest('global rating reflects the only played event', async ({a, stats, users}) => {
  await users.updateRatingAfterMatch(a, size, 1000, false);
  assert.equal((await users.findById(a)).mmr, (await stats(a)).mmr);
});

dataTest('simultaneous report submits persist one report', async ({game, a, b, reports, repo}) => {
  const m = await game();
  const data = {reportedUserId: b, contextType: 'match', matchId: m.id, reason: 'Fixture'};
  await Promise.allSettled([reports.createReport(a, data), reports.createReport(a, data)]);
  assert.equal(await repo.Report.countBy({reporterId: a}), 1);
});

dataTest('one key profile remains active after concurrent switches', async ({a, keys}) => {
  const first = await keys.createProfile(a, 'First');
  const second = await keys.createProfile(a, 'Second');
  await Promise.allSettled([keys.activateProfile(a, first.id), keys.activateProfile(a, second.id)]);
  assert.equal((await keys.getProfiles(a)).filter(p => p.isActive).length, 1);
});

dataTest('concurrent nonoverlapping preference edits survive', async ({users, a}) => {
  await users.updatePreferences(a, {animationSpeed: 1.5});
  await Promise.all([
    users.updatePreferences(a, {animationSpeed: 4}),
    users.updatePreferences(a, {cubeColors: {U: '#aaaaaa'}}),
  ]);
  const result = await users.getPreferences(a);
  assert.equal(result.animationSpeed, 4);
  assert.equal(result.cubeColors.U, '#aaaaaa');
});

dataTest('A clean database rejects conflicting username case, including concurrent writes', async ({repo}) => {
  const rows = ['CaseOne', 'caseone'].map((username, i) => ({username, email: i + '@example.invalid'}));
  const updates = await Promise.allSettled(rows.map(row => repo.User.insert(row)));
  assert.equal(updates.filter(x => x.status === 'fulfilled').length, 1);
});

dataTest('A failed activation preserves the old profile', async ({a, keys, repo}) => {
  const initial = await keys.createProfile(a, 'First');
  await keys.activateProfile(a, initial.id);
  const next = await keys.createProfile(a, 'Next');
  await repo.KeybindingProfile.query(
    "CREATE TRIGGER prevent_activation BEFORE UPDATE ON keybinding_profiles " +
    "WHEN NEW.is_active = 1 BEGIN SELECT RAISE(ABORT, 'interruption'); END",
  );
  await assert.rejects(keys.activateProfile(a, next.id), /interruption/);
  assert.equal((await keys.getActiveProfile(a)).id, initial.id);
});

dataTest('Pagination is bounded before query and response metadata', async ({board}) => {
  const {LeaderboardController} = load('leaderboard/leaderboard.controller');
  const controller = new LeaderboardController(board);
  for (const invalid of [0, -3, 1.4, 'a', Infinity, NaN, ['1']]) {
    assert.equal(pageNumber(invalid), 1);
    assert.equal(pageLimit(invalid, 20), 20);
    const output = await controller.getGlobalLeaderboard(invalid, invalid);
    assert.equal(output.page, 1);
    assert.equal(output.pageSize, 50);
  }
  assert.equal(pageLimit(500, 50), 100);
  assert.equal(pageNumber('5'), 5);
});
