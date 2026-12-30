const {test} = require('node:test');
const {randomUUID} = require('node:crypto');
const assert = require('node:assert/strict');
const {testDatabase} = require('./database.cjs');

// Stop at the last migration of the previous release. All records in this test
// live in the isolated database allocated by testDatabase.
async function beforeUpgrade(t) {
  const db = await testDatabase(t, {migrationsRun: false});
  const all = db.migrations;
  db.migrations = all.filter(m => Number(m.constructor.name.slice(-13)) <= 1783160000000);
  assert.equal(db.migrations.length, 7);
  await db.runMigrations();
  db.migrations = all;
  return db;
}

test('upgrade stops on ambiguous usernames without removing either account', async t => {
  const db = await beforeUpgrade(t);
  const users = db.getRepository('User');
  await users.insert([
    {email: 'first@example.com', username: 'Player'},
    {email: 'second@example.com', username: 'player'},
  ]);
  await assert.rejects(db.runMigrations(), /duplicate usernames/);
  assert.equal(await users.count(), 2);
  assert.equal(await db.showMigrations(), true);
});

for (const type of ['match', 'ghost']) {
  test('upgrade preserves duplicate ' + type + ' reports for manual review', async t => {
    const db = await beforeUpgrade(t);
    const reports = db.getRepository('Report');
    const item = {
      reporterId: randomUUID(), reportedUserId: randomUUID(), contextType: type,
      [type === 'match' ? 'matchId' : 'ghostSessionId']: randomUUID(),
    };
    await reports.insert(['first', 'second'].map(reason => ({...item, id: randomUUID(), reason})));
    await assert.rejects(db.runMigrations(), new RegExp('duplicate ' + type + ' reports'));
    assert.equal(await reports.count(), 2);
    assert.equal(await db.showMigrations(), true);
  });
}

test('upgrade preserves bindings, selects the newest profile and ignores unraced ratings', async t => {
  const db = await beforeUpgrade(t);
  const users = db.getRepository('User');
  const profiles = db.getRepository('KeybindingProfile');
  const user = await users.save({email: 'tester@example.com', username: 'Player'});
  const userId = user.id;
  await profiles.insert([
    {userId, name: 'First', isActive: true, bindings: {a: 'R'}, updatedAt: new Date(1000)},
    {userId, name: 'Next', isActive: true, bindings: {b: 'U'}, updatedAt: new Date(5000)},
  ]);
  await db.getRepository('UserPuzzleStats').insert([
    {userId, puzzleSize: '3x3', gamesPlayed: 3, mmr: 877},
    {userId, puzzleSize: '4x4', gamesPlayed: 0, mmr: 1000},
  ]);
  await db.runMigrations();
  assert.deepEqual(await db.runMigrations(), []);
  const rows = await profiles.find({order: {name: 'ASC'}});
  assert.deepEqual(rows.map(r => [r.isActive, r.bindings]), [[false, {a: 'R'}], [true, {b: 'U'}]]);
  const updated = await users.findOneByOrFail({id: userId});
  assert.deepEqual([updated.mmr, updated.league], [877, 'bronze']);
});
