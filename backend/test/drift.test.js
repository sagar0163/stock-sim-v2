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

  it('pulls a price gently towards what the company earns', () => {
    const at = (price) => drift.perTick({ stock: { price, sector: 'Technology', results: { expected: 1, past: [] } } }) * year;
    const plain = drift.perTick() * year;
    // Technology is usually 30 times a year's profit of 4
    assert.ok(Math.abs(at(120) - plain) < 1e-9);
    assert.ok(at(60) > plain && at(240) < plain);
    assert.ok(Math.abs(at(1) - plain - 0.06) < 1e-9 && Math.abs(at(9999) - plain + 0.06) < 1e-9);
  });

  it('is given the results of each company by the market tick', () => {
    const source = require('node:fs').readFileSync(require.resolve('../services/marketSimulator'), 'utf8');
    assert.match(source, /PRICE_FIELDS = \[[^\]]*'results'/);
  });
});
