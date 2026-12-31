// Compares a player with someone who put the same money equally into every company and
// then did nothing
const Benchmark = require('../models/Benchmark');
const Stock = require('../models/Stock');
const pricing = require('./pricing');
const { percent } = require('../utils/money');

// Prices with every dividend put back in, so that holding everything counts them too
const currentPrices = async () => (await Stock.find({}, '-_id symbol price totalReturn').lean())
  .map(({ symbol, price, totalReturn }) => ({ symbol, price: price * (totalReturn || 1) }));

// The comparison starts the first time it is asked for: on joining, or after starting again
const startOf = async (userId, value) => {
  const existing = await Benchmark.findOne({ userId }).lean();
  if (existing) return existing;
  return Benchmark.findOneAndUpdate(
    { userId },
    { $setOnInsert: { since: new Date(), value, prices: await currentPrices() } },
    { upsert: true, returnDocument: 'after' }
  ).lean();
};

const compare = async (userId, value) => {
  const start = await startOf(userId, value);
  const now = new Map((await currentPrices()).map((s) => [s.symbol, s.price]));
  const ratios = start.prices
    .filter((s) => s.price > 0 && now.has(s.symbol))
    .map((s) => now.get(s.symbol) / s.price);
  if (!ratios.length || !(start.value > 0)) return null;

  // Buying everything once and selling it now costs the same as it would the player
  const { spread, feeRate } = pricing.costs();
  const growth = ratios.reduce((sum, r) => sum + r, 0) / ratios.length;
  const kept = growth * (1 - spread - 2 * feeRate);

  return {
    since: start.since,
    yourPercent: percent(value - start.value, start.value),
    marketPercent: percent(kept - 1, 1)
  };
};

module.exports = { compare };
