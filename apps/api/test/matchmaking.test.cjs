const assert = require('node:assert/strict');
const { dataTest, size } = require('./fixtures.cjs');

dataTest('R05 | zero is a valid queue rating', async ({repo, a, queue}) => {
  await repo.UserPuzzleStats.update({userId: a, puzzleSize: size}, {mmr: 0});
  assert.equal((await queue.addToQueue(a, 'tab', size)).entry.mmr, 0);
});

dataTest('Q04 | closing a different tab preserves the active search', async ({a, queue, gateway}) => {
  await queue.addToQueue(a, 'owned', size);
  gateway.handleDisconnect({id: 'another', userId: a});
  assert.equal(queue.getQueueSize(size), 1);
});

async function joinPair(gateway, first, second) {
  await Promise.all([first, second].map(socket => gateway.handleQueueJoin(socket, {puzzleSize: size})));
  await gateway.processQueues();
}

dataTest('Control | a pair is matched once and both tabs see the same game', async ({a, b, tab, gateway, repo}) => {
  const x = tab(a), y = tab(b);
  await joinPair(gateway, x, y);
  assert.ok(x.matchId);
  assert.equal(x.matchId, y.matchId);
  assert.equal(await repo.Match.count(), 1);
});

dataTest('Q05 | another tab cannot give a player two active matches', async ({a, b, tab, gateway, repo, player}) => {
  const x = tab(a), y = tab(b), spare = tab(a), z = tab(await player('Third'));
  await joinPair(gateway, x, y);
  assert.ok(x.matchId);
  await joinPair(gateway, spare, z);
  assert.equal(await repo.Match.countBy({status: 'in_progress'}), 1);
});

dataTest('Q06 | one invitation has one winner when two players accept', async ({a, b, tab, gateway, repo, player}) => {
  const owner = tab(a), guests = [tab(b), tab(await player('Third'))];
  await gateway.handleChallengeCreate(owner, {puzzleSize: size});
  const {code} = owner.messages.find(e => e.kind === 'challenge_created').data;
  await Promise.all(guests.map(socket => gateway.handleChallengeJoin(socket, {code})));
  assert.equal(await repo.Match.count(), 1);
  assert.equal(owner.messages.filter(e => e.kind === 'match_found').length, 1);
});

dataTest('Q08 | a failed insert preserves both searches or notifies both players', async ({a, b, tab, gateway, matches, queue}) => {
  const pair = [tab(a), tab(b)];
  matches.createMatch = async () => {throw Error('simulated insert failure');};
  let rejected = false;
  try {
    await joinPair(gateway, ...pair);
  } catch (e) {
    assert.equal(e.message, 'simulated insert failure');
    rejected = true;
  }
  const told = pair.every(s => s.messages.some(e => e.kind === 'error' || e.kind === 'queue_left'));
  assert.deepEqual({rejected, recovered: told || queue.getQueueSize(size) === 2}, {rejected: false, recovered: true});
});

dataTest('Q02 | a rematch needs both votes, bypasses strangers and survives cleanup', async ({a,b,tab,gateway,repo,queue}) => {
  const x = tab(a), y = tab(b);
  await joinPair(gateway,x,y);
  const old = x.matchId;
  await gateway.handleMatchResign(x);
  assert.equal(gateway.activeMatches.has(old),false);
  await gateway.handleRematch(x,{matchId:old});
  assert.equal(queue.getQueueSize(size),0);
  assert.equal(await repo.Match.count(),1);
  assert.equal(y.messages.at(-1).kind,'rematch_invite');
  await gateway.handleRematch(y,{matchId:old});
  assert.ok(x.matchId && x.matchId !== old);
  assert.equal(x.matchId,y.matchId);
  assert.equal(await repo.Match.count(),2);
  await gateway.handleRematch(x,{matchId:old});
  assert.equal(await repo.Match.count(),2);
});

dataTest('Q02 | leaving a result cancels a pending vote and starts a fresh search', async ({a,b,tab,gateway,repo,queue}) => {
  const [x,y] = [tab(a),tab(b)];
  await joinPair(gateway,x,y);
  const old = x.matchId;
  await repo.Match.update(old,{player1Score:3});
  await gateway.handleMatchComplete(old);
  await gateway.handleRematch(y,{matchId:old});
  await gateway.handleQueueJoin(x,{puzzleSize:size,searchId:'independent'});
  assert.equal(queue.getQueueSize(size),1);
  assert.equal(y.messages.at(-1).kind,'rematch_closed');
  assert.equal(x.messages.at(-1).kind,'queue_joined');
});

dataTest('Q03 Q04 | only the current acknowledged search can fall back', async ({a,tab,gateway,queue,context}) => {
  const t = tab(a);
  let now = 1000;
  context.mock.method(Date,'now',()=>now);
  const pending = gateway.handleQueueJoin(t,{puzzleSize:size,searchId:'old'});
  gateway.handleQueueLeave(t,{searchId:'old'});
  await pending;
  assert.equal(t.messages.at(-1).kind,'queue_left');
  assert.equal(queue.getQueueSize(size),0);
  await gateway.handleQueueJoin(t,{puzzleSize:size,searchId:'first'});
  now+=7000;
  gateway.handleQueueLeave(t,{searchId:'first'});
  await gateway.handleQueueJoin(t,{puzzleSize:size,searchId:'second'});
  gateway.handleQueueLeave(t,{searchId:'first'});
  now+=6000;
  await gateway.processQueues();
  assert.equal(queue.getQueueSize(size),1);
  now+=7000;
  await gateway.processQueues();
  assert.equal(queue.getQueueSize(size),0);
  assert.equal(t.messages.at(-1).kind,'queue_fallback');
  assert.equal(t.messages.at(-1).data.searchId,'second');
});

dataTest('Q04 | cancelling during the match insert never starts an invisible game', async ({a,b,tab,gateway,matches,repo}) => {
  const [x,y] = [tab(a),tab(b)];
  await Promise.all([x,y].map(socket => gateway.handleQueueJoin(socket,{puzzleSize:size,searchId:'x'})));
  const insert = matches.createMatch.bind(matches);
  matches.createMatch = async (...args) => {
    gateway.handleQueueLeave(x,{searchId:'x'});
    return insert(...args);
  };
  await gateway.processQueues();
  assert.equal(await repo.Match.countBy({status:'in_progress'}),0);
  assert.equal(x.messages.at(-1).kind,'queue_left');
  assert.equal(y.messages.at(-1).kind,'error');
});

dataTest('Q07 | missing, offline, self and busy direct challenge targets give actionable errors', async ({a,b,tab,gateway}) => {
  const x = tab(a);
  for(const [target, code] of [['NoSuch','TARGET_NOT_FOUND'],['TestTwo','TARGET_OFFLINE'],['TestOne','CANNOT_CHALLENGE_SELF']]) {
    await gateway.handleChallengeCreate(x,{puzzleSize:size,targetUsername:target});
    assert.equal(x.messages.at(-1).data.code,code);
  }
  const y = tab(b);
  await gateway.handleQueueJoin(y,{puzzleSize:size,searchId:'busy'});
  await gateway.handleChallengeCreate(x,{puzzleSize:size,targetUsername:'TestTwo'});
  assert.equal(x.messages.at(-1).data.code,'TARGET_BUSY');
});

dataTest('Q08 | a failed scramble is retried once and releases both players without rating them', async ({a,b,tab,gateway,matches,repo}) => {
  const [x,y] = [tab(a),tab(b)];
  await joinPair(gateway,x,y);
  const id = x.matchId;
  let attempts = 0;
  matches.startRound = async () => { attempts++; throw Error('fixture'); };
  await gateway.startRound(id);
  assert.equal(attempts,2);
  assert.equal((await repo.Match.findOneByOrFail({id})).status,'abandoned');
  for (const s of [x,y]) {
    assert.equal(s.matchId,undefined);
    assert.equal(s.messages.at(-1).kind,'match_unavailable');
    assert.equal(gateway.busy(s.userId),false);
  }
});

dataTest('Q05 | another tab cannot queue during recording setup', async ({a,tab,gateway,solo,queue}) => {
  const x=tab(a), y=tab(a);
  const create = solo.createSession.bind(solo);
  solo.createSession = async (...args) => {
    await gateway.handleQueueJoin(y,{puzzleSize:size,searchId:'pending'});
    return create(...args);
  };
  await gateway.handleSoloStart(x,{puzzleSize:size,identifiedRounds:true});
  assert.ok(x.soloSessionId);
  assert.equal(queue.getQueueSize(size),0);
  assert.equal(y.messages.at(-1).data.code,'QUEUE_ERROR');
});

dataTest('A09 | overlapping posts share one cooldown per account and chat', async ({a, b, tab, gateway, repo}) => {
  const x = tab(a), spare = tab(a), y = tab(b);
  await joinPair(gateway, x, y);
  await repo.User.update(a, {wcaId: '2001TEST01'});
  const posts = [];
  gateway.chatService.saveMessage = async (...args) => {
    posts.push(args);
    return {id: 'post1'};
  };
  const message = {text: 'Good luck!'};
  const results = await Promise.all([x, spare].map(t => gateway.handleChatSend(t, message)));
  assert.equal(posts.length, 1);
  assert.equal(results.filter(r => r.ok).length, 1);
  assert.equal(gateway.handleMatchChatSend(x, message).ok, true);
  assert.equal(gateway.handleMatchChatSend(x, message).ok, false);
  assert.equal(y.messages.filter(m => m.kind === 'match_chat').length, 1);
  assert.equal((await gateway.handleChatSend(y, message)).ok, false);
  assert.equal(posts.length, 1);
});
