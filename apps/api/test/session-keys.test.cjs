const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const {sessionKeys} = require('../dist/auth/session-keys');

const key = () => randomBytes(32).toString('base64url');

test('production requires distinct, nonempty credentials', () => {
  const env = {NODE_ENV: 'production'};
  assert.throws(() => sessionKeys(env), /JWT_SECRET/);
  env.JWT_SECRET = key();
  assert.throws(() => sessionKeys(env), /JWT_REFRESH_SECRET/);
  env.JWT_REFRESH_SECRET = '   ';
  assert.throws(() => sessionKeys(env), /JWT_REFRESH_SECRET/);
  env.JWT_REFRESH_SECRET = env.JWT_SECRET;
  assert.throws(() => sessionKeys(env), /different/);
  env.JWT_REFRESH_SECRET = key();
  const pair = sessionKeys(env);
  assert.ok(pair.access === env.JWT_SECRET);
  assert.ok(pair.refresh === env.JWT_REFRESH_SECRET);
});

test('an access-only development configuration keeps renewal keys separate and stable', () => {
  const env = {NODE_ENV: 'development', JWT_SECRET: key()};
  const pair = sessionKeys(env);
  assert.ok(pair.access === env.JWT_SECRET);
  assert.ok(pair.access !== pair.refresh);
  assert.ok(pair.refresh === sessionKeys({...env}).refresh);
  assert.ok(pair.refresh !== sessionKeys({...env, JWT_SECRET: key()}).refresh);
});

test('local HTTP and socket consumers agree within a process without configuration', () => {
  const pair = sessionKeys({});
  assert.ok(pair.access === sessionKeys({JWT_SECRET: ''}).access);
  assert.ok(pair.access !== pair.refresh);
});
