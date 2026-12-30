// npm run test:play. Exercise real rendering, keyboard turns, HTTP and Socket.IO.
const test = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { DEFAULT_KEYBINDINGS, RANKED_HUMAN_WAIT_MS, WINS_NEEDED } = require('@plus2/shared');
const { fixture } = require('./fixture.cjs');

const click = (page, name) => page.getByRole('button', {name, exact: typeof name === 'string'}).click();
const visible = (page, text) => page.getByText(text, {exact: true}).first().waitFor();
const ready = page => page.locator('.turn-key:enabled').first().waitFor();
async function giveUp(page) {
  await click(page, 'Give up this solve');
  await click(page, 'Mark DNF');
}

// Solve each random scramble using normal keys. Don't wait for the last turn
// animation before pressing Space. That timing used to produce a false DNF.
async function solve(page, { start = 0, stop } = {}) {
  const scramble = await page.locator('.scramble-text').first().textContent();
  const moves = scramble.trim().split(/\s+/).reverse().slice(start, stop);
  for (const [i, move] of moves.entries()) {
    const inverse = move.endsWith('2') ? move : move.endsWith("'") ? move.slice(0, -1) : move + "'";
    const [key] = Object.entries(DEFAULT_KEYBINDINGS).find(([, turn]) => turn === inverse);
    await page.keyboard.press(key);
    if (i < moves.length - 1) await wait(55);
  }
  if (!stop) await page.keyboard.press('Space');
}

test('Plus2 in Chromium', {timeout: 240000}, async suite => {
  const {pageFor, account, origin} = await fixture(suite);

  await suite.test('learn on a phone, solve, review and keep the previous attempt', async t => {
    const page = await pageFor(t, null, '/');
    await page.getByRole('link', {name: 'Try three turns'}).click();
    for (const face of ['R', 'U', 'F']) await click(page, 'Turn ' + face);
    await visible(page, 'That’s a solve.');
    await page.getByRole('button', {name: 'Free practice'}).last().click();
    await click(page, /Start solve/);
    await ready(page);
    await solve(page);
    await visible(page, 'Solve complete');
    await click(page, 'Review');
    await click(page, 'Step forward');
    const slider = page.getByLabel('Replay move');
    await wait(200);
    assert.equal(await slider.inputValue(), '1');
    await click(page, 'End');
    assert.equal(await slider.inputValue(), await slider.getAttribute('max'));
    await page.keyboard.press('Escape');
    await click(page, 'Next solve');
    await ready(page);
    await giveUp(page);
    await visible(page, 'Did not finish');
    await click(page, 'Delete');
    assert.equal(await page.getByRole('button', {name: 'Review'}).count(), 0);
    assert.equal(await page.getByRole('button', {name: 'Replay'}).count(), 1);

    await page.route('**/cstimer/twistynnn.js', route => route.abort(), {times: 1});
    await page.goto(origin + '/zen');
    await visible(page, 'Cube failed to load');
    assert.ok(await page.getByRole('button', {name: /Start solve/}).isDisabled());
    await click(page, 'Retry cube');
    await page.locator('canvas').first().waitFor();
  });

  await suite.test('practice race, recover a mistaken turn, win and restart as a guest', async t => {
    const page = await pageFor(t, null, '/zen/race');
    const suggested = page.locator('.turn-key[aria-current="step"]');
    await click(page, 'Start practice race');
    for (let round = 1; round <= WINS_NEEDED; round++) {
      await ready(page);
      if (round === 1) {
        const original = await suggested.getAttribute('aria-label');
        await page.keyboard.press('t');
        await suggested.and(page.getByRole('button', {name: "Turn x'", exact: true})).click();
        await suggested.and(page.getByRole('button', {name: original, exact: true})).waitFor();
        assert.equal(await suggested.getAttribute('aria-label'), original);
      }
      for (let i = 0; i < 4; i++) await suggested.click();
      if (round < WINS_NEEDED) {
        await visible(page, 'Round won');
        await click(page, 'Next round');
      }
    }
    await visible(page, 'You beat the bot!');
    await click(page, 'Race again');
    await visible(page, 'Round 1');
    await click(page, 'End race');
    await page.getByLabel('Highlight the next turn').uncheck();
    await click(page, '3 seconds');
    await click(page, 'Start practice race');
    await ready(page);
    assert.equal(await suggested.count(), 0);
    await click(page, 'Turn R');
    await visible(page, 'Round lost');
  });

  await suite.test('queue, reload, finish, replay, rematch and find someone new', async t => {
    const [a, b] = await Promise.all(['Cubed', 'Tempo'].map(account));
    const p = await pageFor(t, a, '/dashboard', {width: 1360, height: 900});
    const q = await pageFor(t, b);
    await click(q, 'Find a race');
    await q.received('queue_joined');
    const duplicate = await pageFor(t, b);
    await click(duplicate, 'Find a race');
    await duplicate.getByText(/active game|another tab/).first().waitFor();
    await duplicate.close();
    await click(p, 'Find a race');
    const game = await p.received('match_found');

    let cursor = 0, other = 0;
    for (let n = 1; n <= WINS_NEEDED; n++) {
      const round = await p.received('round_start', cursor);
      assert.equal(round.round, n);
      assert.equal((await q.received('round_start', other)).scramble, round.scramble);
      await Promise.all([ready(p), ready(q)]);
      if (n === 1) {
        const draft = q.getByRole('textbox', {name: 'Message'});
        await draft.fill('Good luck!');
        await click(q, 'Send');
        assert.equal((await p.received('match_chat')).text, 'Good luck!');
        await draft.fill('A second message');
        await click(q, 'Send');
        await q.getByText(/Give it a moment/).waitFor();
        assert.equal(await draft.inputValue(), 'A second message');

        await solve(p, {stop: 4});
        await wait(350);
        const before = p.mark();
        await p.reload();
        const resumed = await p.received('round_start', before);
        assert.equal(resumed.solveId, round.solveId);
        assert.equal(resumed.myMoves.length, 4);
        await ready(p);
        await visible(p, '4 turns');
      }
      await giveUp(q);
      await visible(q, 'DNF');
      if (n === 2) {
        const before = q.mark();
        await q.reload();
        assert.equal((await q.received('my_solve_time', before)).timeMs, null);
        await visible(q, 'DNF');
        assert.equal(await q.locator('.turn-key').count(), 0);
      }
      await solve(p, {start: n === 1 ? 4 : 0});
      const score = await p.received('solve_result', cursor);
      assert.equal(score.winner, 'you');
      assert.equal(score.scores.you, n);
      assert.ok(score.yourTime > 0);
      await q.received('solve_result', other);
      cursor = p.mark();
      other = q.mark();
    }
    await visible(p, 'You won!');
    await visible(q, 'You lost');
    const review = await pageFor(t, null, '/match/' + game.matchId + '/replay');
    await review.locator('.replay-cube canvas').first().waitFor();
    await click(review, 'Step forward');
    assert.equal(await review.getByLabel('Replay move').inputValue(), '1');
    await click(review, /Round 2/);
    assert.equal(await review.getByLabel('Replay move').inputValue(), '0');
    await review.close();

    await click(p, 'Rematch');
    await click(q, 'Accept rematch');
    const rematch = await p.received('match_found', cursor);
    assert.notEqual(rematch.matchId, game.matchId);
    assert.equal(rematch.opponent.id, b.user.id);
    await ready(p);
    await click(q, 'Resign');
    await click(q, 'Resign race');
    await visible(p, 'Opponent resigned');
    await visible(q, 'You resigned');
    const next = p.mark();
    await p.getByRole('link', {name: 'New opponent'}).click();
    const first = await p.received('queue_joined', next);
    await wait(2500);
    await click(p, 'Cancel search');
    const restart = p.mark();
    await click(p, 'Find a race');
    const second = await p.received('queue_joined', restart);
    assert.notEqual(first.searchId, second.searchId);
    const start = Date.now();
    await p.received('queue_fallback', restart, RANKED_HUMAN_WAIT_MS + 3000);
    assert.ok(Date.now() - start >= RANKED_HUMAN_WAIT_MS - 350);
    await visible(p, 'No opponent available');
  });

  await suite.test('record five solves, race the recording and handle a draw', async t => {
    const owner = await account('Recorder');
    const racer = await account('Racer');
    const p = await pageFor(t, owner, '/solo?auto=1');
    for (let i = 1; i <= 5; i++) {
      await ready(p);
      const from = p.mark();
      if (i === 1) await solve(p);
      else await giveUp(p);
      const result = await p.received('solo_solve_result', from);
      assert.equal(result.round, i);
      if (i === 1) assert.ok(result.timeMs > 0);
      if (i < 5) await click(p, 'Next solve');
    }
    await visible(p, 'Recording complete');
    const link = '/solo/race?auto=1&opponent=' + owner.user.id;
    const q = await pageFor(t, racer, link);
    for (let i = 1; i <= 5; i++) {
      await ready(q);
      const from = q.mark();
      if (i === 2) await solve(q);
      else await giveUp(q);
      const result = await q.received('ghost_race_solve_result', from);
      assert.equal(result.round, i);
      if (i === 2) assert.ok(result.userTime > 0);
      if (i === 3) assert.equal(result.outcome, 'draw');
      if (i < 5) await click(q, 'Next round');
    }
    assert.equal((await q.received('ghost_race_end')).outcome, 'draw');
    await visible(q, 'Race drawn');
    await q.goto(origin + link);
    await visible(q, 'Race unavailable');
  });
});
