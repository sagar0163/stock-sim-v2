const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const t = require('./helpers');
const economy = require('../services/economyService');
const LESSONS = require('../services/lessons');

describe('paid lessons', () => {
  before(() => t.start('lessons'));
  after(() => t.stop());

  const status = (p) => t.request('/api/lessons', { token: p.token });
  const answer = (p, lesson, choice) => t.request('/api/lessons/answer', { method: 'POST', token: p.token, body: { lesson, choice } });

  it('pays once a day for a right answer, after a first trade, and not as a gain', async () => {
    const player = await t.register();
    const [first, second] = LESSONS;
    assert.equal((await status(player)).body.locked, 'trade');
    assert.equal((await answer(player, first.id, first.answer)).status, 403);
    await t.request('/api/portfolio/buy', { method: 'POST', token: player.token, body: { symbol: 'AAPL', quantity: 1 } });

    const open = (await status(player)).body;
    assert.equal(open.lesson.id, first.id);
    assert.equal(open.lesson.answer, undefined);
    const before = (await t.request('/api/portfolio', { token: player.token })).body;

    const right = await answer(player, first.id, first.answer);
    assert.equal(right.body.paid, 5000);
    const now = (await t.request('/api/portfolio', { token: player.token })).body;
    assert.equal(now.balance, before.balance + 5000);
    assert.equal(now.totalPnL, before.totalPnL);

    // What was learned can be read again, and nothing else is given away
    assert.deepEqual(open.learned, []);
    assert.deepEqual((await status(player)).body.learned,
      [{ id: first.id, title: first.title, question: first.question, answer: first.options[first.answer], why: first.why }]);

    assert.equal((await answer(player, second.id, second.answer)).status, 403);
    assert.equal((await answer(player, first.id, first.answer)).status, 400);
    await economy.check();
    assert.ok(!economy.problem, String(economy.problem));
  });

  it('pays nothing for a wrong answer and keeps the right one hidden', async () => {
    const player = await t.register();
    await t.request('/api/portfolio/buy', { method: 'POST', token: player.token, body: { symbol: 'AAPL', quantity: 1 } });
    const wrong = await answer(player, LESSONS[0].id, (LESSONS[0].answer + 1) % 3);
    assert.deepEqual(wrong.body, { correct: false, paid: 0, why: null, hint: LESSONS[0].hint });
    assert.ok(LESSONS.every((l) => l.hint && !l.hint.includes(l.options[l.answer])));
    const after = (await status(player)).body;
    assert.equal(after.locked, 'tomorrow');
    assert.deepEqual(after.learned, []);
  });
});
