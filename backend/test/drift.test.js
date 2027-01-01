const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const drift = require('../services/driftService');
const { MARKET, STORIES, GAME_YEAR_DAYS } = require('../config/game');

describe('market drift', () => {
  const year = (GAME_YEAR_DAYS * 24 * 60 * 60 * 1000) / MARKET.tickMs;

  it('makes up for failures and leaves the expected return', () => {
    const { distressChance, distressDays, distressDrop, failChance } = MARKET.lifecycle;
    const drag = distressChance * GAME_YEAR_DAYS * (failChance + (1 - failChance) * (1 - (1 - distressDrop) ** distressDays));
    const kept = Math.exp(drift.perTick() * year) * (1 - drag);
    assert.ok(Math.abs(kept - (1 + MARKET.returnPercent / 100)) < 1e-9);
  });

  it('pays a bank for the risk of its stories, most at the riskiest', () => {
    const of = (bankStyle) => drift.perTick({ bankStyle, banks: 5 });
    assert.ok(of('aggressive') > of('balanced') && of('balanced') > of('cautious'));
    // One story about this bank, and the drift until the next, come out at the expected return
    const between = (STORIES.beatMs * STORIES.bankEvery * 5) / MARKET.tickMs;
    const kept = Math.exp(of('aggressive') * between) * (1 - 0.2405);
    assert.ok(Math.abs(kept - (1 + MARKET.returnPercent / 100) ** (between / year)) < 1e-9);
  });
});
