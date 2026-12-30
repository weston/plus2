// Local state tests for the web client's response ordering across a change of user.
// This loads only the client's request code. All storage and responses are fixtures.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const {resolve} = require('node:path');
const ts = require('node:module').createRequire(resolve('package.json'))('typescript');
const compiled = ts.transpileModule(readFileSync('apps/web/src/lib/api.ts', 'utf8'), {
  compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS},
}).outputText;

function fixture(status) {
  // Numeric labels represent state revisions, unrelated to real credentials.
  const session = n => ({user: {id: n}, accessToken: String(n), refreshToken: String(n * 10)});
  const state = {
    ...session(1),
    logout() {Object.assign(this, {user: null, accessToken: null, refreshToken: null});},
  };
  const store = {getState: () => state, setState: data => Object.assign(state, data)};
  const deferred = () => {
    let resolve;
    const promise = new Promise(r => { resolve = r; });
    return {promise, resolve};
  };
  const started = deferred(), release = deferred();
  let refreshed = 0;
  const response = (code, data) => ({status: code, ok: code === 200, json: async () => data});
  const context = {
    process: {env: {}},
    require(name) {
      assert.equal(name, '../stores/auth');
      return {useAuthStore: store};
    },
    exports: {},
    async fetch(url) {
      if (url.endsWith('/auth/refresh')) {
        refreshed++;
        started.resolve();
        await release.promise;
        return response(status, status === 200 ? session(3) : {});
      }
      return response(refreshed ? 200 : 401, {});
    },
  };
  runInNewContext(compiled, context);
  return {
    state,
    read: () => context.exports.usersApi.getMe(state.accessToken),
    connect: () => new Promise(resolve => context.exports.gameSocketAuth(({token}) => resolve(token))),
    began: started.promise,
    finish: release.resolve,
    count: () => refreshed,
    switchAccount() {state.logout(); Object.assign(state, session(2));},
  };
}

test('Control | two requests from one session share a refresh', {timeout: 2000}, async () => {
  const client = fixture(200);
  const reads = [client.read(), client.read()];
  await client.began;
  client.finish();
  await Promise.all(reads);
  assert.equal(client.count(), 1);
  assert.equal(client.state.user.id, 1);
  assert.equal(client.state.accessToken, '3');
});

for (const status of [200, 401]) {
  test('A15 | an earlier session response (' + status + ') cannot change a new login', {timeout: 2000}, async () => {
    const client = fixture(status);
    const request = client.read().catch(() => null);
    await client.began;
    client.switchAccount();
    client.finish();
    await request;
    const {user, accessToken, refreshToken} = client.state;
    assert.deepEqual([user?.id, accessToken, refreshToken], [2, '2', '20']);
  });
}

test('A15 | game sockets and HTTP share renewal of an expired session', {timeout: 2000}, async () => {
  const client = fixture(200);
  const pending = Promise.all([client.connect(), client.connect(), client.read()]);
  await client.began;
  client.finish();
  const [live, recording] = await pending;
  assert.equal(client.count(), 1);
  assert.equal(live, '3');
  assert.equal(recording, live);
});

test('A15 | a late renewal cannot sign a socket into the next account', {timeout: 2000}, async () => {
  const client = fixture(200);
  const pending = client.connect();
  await client.began;
  client.switchAccount();
  client.finish();
  assert.equal(await pending, null);
  assert.equal(client.state.accessToken, '2');
});

test('an unavailable refresh endpoint stops authentication without erasing the session', {timeout: 2000}, async () => {
  const client = fixture(503);
  const pending = client.connect();
  await client.began;
  client.finish();
  assert.equal(await pending, null);
  assert.equal(client.count(), 1);
  assert.equal(client.state.user.id, 1);
});
