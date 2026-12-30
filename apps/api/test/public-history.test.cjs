// Build shared and API before running with node --test.
// The controller and query tests use only local fixtures.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { UsersController } = require('../dist/users/users.controller');

const publicFields = [
  'id', 'puzzleSize', 'player1', 'player2',
  'player1Score', 'player2Score', 'player1MmrBefore', 'player1MmrAfter',
  'player2MmrBefore', 'player2MmrAfter', 'winnerId', 'status', 'createdAt', 'endedAt',
].sort();

function player(id, username) {
  return { id, username, extraInternalField: 'fixture', email: 'fixture@example.invalid',
    preferences: { animationSpeed: 2 }, isAdmin: false };
}

for (const status of ['completed', 'forfeited']) {
  test('Public profile includes only documented fields for ' + status + ' matches', async () => {
    const first = player('one', 'First');
    const second = player('two', 'Second');
    const record = {
      id: 'fixture', puzzleSize: '3x3',
      player1Id: first.id, player2Id: second.id, player1: first, player2: second,
      player1Score: 3, player2Score: 2, winnerId: first.id, status,
      player1MmrBefore: 1000, player1MmrAfter: 1032,
      player2MmrBefore: 1000, player2MmrAfter: 968,
      createdAt: new Date(1000), endedAt: new Date(2000),
      futureInternalColumn: true,
    };
    const fixtures = { getUserMatches: async () => ({matches: [record], total: 21}) };
    const api = new UsersController({}, fixtures, undefined);
    const output = JSON.parse(JSON.stringify(await api.getUserMatches('one', 1)));
    assert.deepEqual(Object.keys(output).sort(), ['matches', 'total']);
    assert.equal(output.total, 21);
    const [entry] = output.matches;
    assert.deepEqual(Object.keys(entry.player1).sort(), ['id', 'username']);
    assert.deepEqual(Object.keys(entry.player2).sort(), ['id', 'username']);
    assert.deepEqual(Object.keys(entry).sort(), publicFields);
    assert.deepEqual(entry.player1, {id: 'one', username: 'First'});
    assert.deepEqual(entry.player2, {id: 'two', username: 'Second'});
    for (const key of publicFields.filter(name => !['player1', 'player2'].includes(name))) {
      assert.deepEqual(entry[key], JSON.parse(JSON.stringify(record[key])));
    }
  });
}

test('History query projects both identities and preserves totals on empty pages', async () => {
  const { DataSource } = require('typeorm');
  const { MatchesService } = require('../dist/matches/matches.service');
  const db = await new DataSource({
    type: 'better-sqlite3',
    database: ':memory:',
    entities: [__dirname + '/../dist/**/*.entity.js'],
    synchronize: true,
  }).initialize();

  try {
    const users = db.getRepository('User');
    const [first, second] = await users.save(['First', 'Second'].map(username =>
      users.create({ username, email: username + '@example.invalid', isAdmin: true }),
    ));
    const matches = db.getRepository('Match');
    await matches.save(matches.create({
      puzzleSize: '3x3', player1Id: first.id, player2Id: second.id,
      player1Score: 3, player2Score: 1, winnerId: first.id, status: 'completed',
      player1MmrBefore: 1000, player1MmrAfter: 1032,
      player2MmrBefore: 1000, player2MmrAfter: 968,
    }));

    const service = new MatchesService(matches, db.getRepository('Solve'), {});
    const controller = new UsersController({}, service);
    for (const { id } of [first, second]) {
      const [match] = (await service.getUserMatches(id)).matches;
      assert.deepEqual(JSON.parse(JSON.stringify(match.player1)), { id: first.id, username: 'First' });
      assert.deepEqual(JSON.parse(JSON.stringify(match.player2)), { id: second.id, username: 'Second' });
      const [entry] = (await controller.getUserMatches(id, 1)).matches;
      assert.deepEqual(Object.keys(entry).sort(), publicFields);
      assert.equal(entry.player1MmrAfter, 1032);
      assert.equal(entry.player2MmrAfter, 968);
      assert.deepEqual(await controller.getUserMatches(id, 2), { matches: [], total: 1 });
    }
  } finally {
    await db.destroy();
  }
});
