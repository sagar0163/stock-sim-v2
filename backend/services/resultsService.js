// Quarterly results. Every company reports on a known day what it sold and earned a share,
// against what the market expected. The price moves on the difference, not on the figure: good
// results that were expected change nothing. The surprise is as likely to be bad as good, so
// holding through results, or selling short before them, gains nothing on average.
const db = require('../db');
const Stock = require('../models/Stock');
const MarketEvent = require('../models/MarketEvent');
const pricing = require('./pricing');
const { RESULTS, GAME_YEAR_DAYS } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { roundMoney } = require('../utils/money');

const DAY_MS = 24 * 60 * 60 * 1000;
const everyDays = () => Math.max(1, Math.round(GAME_YEAR_DAYS / 4));
// Companies report on different days of the quarter
const offsetOf = (symbol) => [...symbol].reduce((sum, c) => sum * 7 + c.charCodeAt(0), 0) % everyDays();
const periodOf = (symbol, now) => Math.floor((Math.floor(now / DAY_MS) + offsetOf(symbol)) / everyDays());
const round = (value) => Math.round(value * 10000) / 10000;

// A number with an average of 0 and a spread of about 1
const bell = (random) => random() + random() + random() + random() + random() + random() + random() + random()
  + random() + random() + random() + random() - 6;

const nextDateOf = (symbol, now) => pricing.dayKey(new Date(((periodOf(symbol, now) + 1) * everyDays() - offsetOf(symbol)) * DAY_MS));

// A year's profit a share: the last four reports, filled up with what is expected
const yearProfit = ({ expected, past = [] }) => past.slice(-4).reduce((sum, r) => sum + r.profit, 0)
  + expected * (4 - Math.min(4, past.length));
// The price to a year's profit that is usual for a sector
const usualRatio = (sector) => RESULTS.priceToEarnings[sector] ?? RESULTS.usualPriceToEarnings;

// What the company window says about results
const describe = (stock, now = Date.now()) => {
  const { expected, margin, past = [] } = stock.results || {};
  if (!expected) return null;
  const year = yearProfit(stock.results);
  return {
    nextDate: nextDateOf(stock.symbol, now),
    expectedProfit: expected,
    expectedSales: round(expected / margin),
    priceToEarnings: year > 0 ? Math.round((stock.price / year) * 10) / 10 : null,
    usualPriceToEarnings: usualRatio(stock.sector),
    past: past.slice(-4).reverse()
  };
};

const report = (symbol, period, now, random) => exclusive(() => db.transaction(async () => {
  const stock = await Stock.findOne('symbol = $1', [symbol], { fields: Stock.withoutHistory });
  if (!stock || !pricing.isListed(stock) || stock.results?.period >= period) return null;

  // A company seen for the first time only gets its expectation and starts its count
  if (!stock.results?.expected) {
    const ratio = usualRatio(stock.sector);
    await Stock.updateById(stock._id, {
      results: {
        period,
        expected: round((stock.price / ratio / 4) * (0.8 + random() * 0.4)),
        margin: round(0.08 + random() * 0.17),
        past: []
      }
    });
    return null;
  }
  // A stopped price cannot take the news, so the report waits for the next day
  if (pricing.isHalted(stock)) return null;

  const { expected, margin, past = [] } = stock.results;
  const surprise = Math.max(-2.5, Math.min(2.5, bell(random))) * RESULTS.surpriseSpread;
  const profit = round(expected * (1 + surprise));
  const move = surprise * RESULTS.priceShare;

  const date = pricing.dayKey();
  const dayOpen = pricing.openOf(stock, date);
  const { upper, lower } = pricing.limits(dayOpen);
  const price = Math.max(lower, Math.min(upper, pricing.priceOf(pricing.midOf(stock) * (1 + move))));
  const movePercent = roundMoney((price / stock.price - 1) * 100);
  const change = roundMoney(price - dayOpen);

  await Stock.updateById(stock._id, {
    price,
    previousPrice: stock.price,
    ref: pricing.refFor(price, stock.k, pricing.netSold(stock)),
    dayOpen,
    dayDate: date,
    change,
    changePercent: roundMoney((change / dayOpen) * 100),
    results: {
      period,
      margin,
      expected: round(profit * (1 + RESULTS.growth)),
      past: [...past, { date, sales: round(profit / margin), profit, expected, movePercent }].slice(-8)
    }
  });

  const verdict = Math.abs(surprise) < 0.02 ? 'as expected' : surprise > 0 ? 'better than expected' : 'worse than expected';
  await MarketEvent.insert({
    title: `${stock.name} (${symbol}) results ${verdict}`,
    description: `Profit a share was $${profit.toFixed(2)} against $${expected.toFixed(2)} expected. The price moved ${movePercent}% as the figures came out.`,
    type: verdict === 'as expected' ? 'neutral' : surprise > 0 ? 'positive' : 'negative',
    sectors: [stock.sector],
    impact: Math.max(-20, Math.min(20, movePercent)),
    source: 'auto',
    endTime: new Date(now + DAY_MS)
  });
  return movePercent;
}));

// Publishes whatever has fallen due. After days off, a company reports once, not once for each.
const maybeRun = async (now = Date.now(), random = Math.random) => {
  if (pricing.isLive() || process.env.RESULTS === 'false') return;
  const stocks = await Stock.find("ref > 0 AND status <> 'distressed'", [], { fields: ['symbol', 'results'] });
  for (const { symbol, results } of stocks) {
    const period = periodOf(symbol, now);
    if (results?.period === undefined || results.period < period) await report(symbol, period, now, random);
  }
};

// Who reports when, soonest first
const calendar = async (now = Date.now()) => {
  const stocks = await Stock.find("results->'expected' IS NOT NULL", [], { fields: ['symbol', 'name', 'results'] });
  return stocks
    .map((s) => ({ symbol: s.symbol, name: s.name, date: nextDateOf(s.symbol, now), expectedProfit: s.results.expected }))
    .sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol));
};

module.exports = { maybeRun, describe, calendar, periodOf, yearProfit, usualRatio };
