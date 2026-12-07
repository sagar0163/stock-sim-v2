// Daily price history, and the average of all companies to compare a price with
const DailyBar = require('../models/DailyBar');
const MarketIndex = require('../models/MarketIndex');
const Stock = require('../models/Stock');
const pricing = require('./pricing');
const { MARKET } = require('../config/game');
const { roundMoney } = require('../utils/money');

const INDEX = '*';
const START_LEVEL = 100;
const BATCH = 5000;

const currentPrices = () => Stock.find({}, '-_id symbol sector price').lean();

const addPrice = (symbol, date, price) => ({
  updateOne: {
    filter: { symbol, date },
    update: { $setOnInsert: { open: price }, $max: { high: price }, $min: { low: price }, $set: { close: price } },
    upsert: true
  }
});

const saveIndex = (level, stocks) => MarketIndex.updateOne(
  { _id: 'market' },
  { level, prices: stocks.map(({ symbol, price }) => ({ symbol, price })) },
  { upsert: true }
);

// Adds the present prices to today's bars. The average moves by the mean of the companies'
// moves since it was last worked out, so adding or removing a company does not make it jump.
const record = async (date = pricing.dayKey()) => {
  const stocks = await currentPrices();
  if (!stocks.length) return;
  const index = await MarketIndex.findById('market').lean();
  const before = new Map((index?.prices || []).map((s) => [s.symbol, s.price]));
  const moves = stocks.filter((s) => before.get(s.symbol) > 0).map((s) => s.price / before.get(s.symbol));
  const move = moves.length ? moves.reduce((sum, m) => sum + m, 0) / moves.length : 1;
  const level = (index?.level || START_LEVEL) * move;

  await DailyBar.bulkWrite(
    [...stocks.map((s) => addPrice(s.symbol, date, s.price)), addPrice(INDEX, date, level)],
    { ordered: false }
  );
  await saveIndex(level, stocks);
};

// Invents a past for a simulated market that has none, working backwards from today's prices.
// Real prices are never invented.
const backfill = async (shocks, days = MARKET.backfillDays) => {
  if (pricing.isLive() || await DailyBar.exists({})) return 0;
  const stocks = await currentPrices();
  if (!stocks.length) return 0;

  const volatility = MARKET.tickVolatility * Math.sqrt((24 * 60 * 60 * 1000) / MARKET.tickMs);
  const closes = stocks.map((s) => s.price);
  let level = START_LEVEL;
  let rows = [];
  const flush = async () => {
    if (rows.length) await DailyBar.insertMany(rows, { lean: true, ordered: false });
    rows = [];
  };
  const bar = (symbol, date, open, close) => {
    const reach = () => Math.abs(Math.random() - Math.random()) * volatility;
    return {
      symbol, date, open, close,
      high: roundMoney(Math.max(open, close) * (1 + reach())),
      low: roundMoney(Math.min(open, close) * (1 - reach()))
    };
  };

  for (let ago = 1; ago <= days; ago++) {
    const date = pricing.dayKey(new Date(Date.now() - ago * 24 * 60 * 60 * 1000));
    const shockFor = shocks();
    let total = 0;
    stocks.forEach((stock, i) => {
      const close = closes[i];
      const move = Math.max(0.8, Math.min(1.2, 1 + volatility * shockFor(stock.sector)));
      const open = Math.max(0.01, roundMoney(close / move));
      rows.push(bar(stock.symbol, date, open, close));
      total += close / open;
      closes[i] = open;
    });
    const open = level / (total / stocks.length);
    rows.push(bar(INDEX, date, open, level));
    level = open;
    if (rows.length >= BATCH) await flush();
  }
  await flush();
  // Today's average carries on from yesterday's close
  const yesterday = stocks.map((s) => ({ symbol: s.symbol, price: s.price }));
  await saveIndex(START_LEVEL, yesterday);
  return days;
};

// A company's last `days` days, oldest first, each with the average of all companies
const series = async (symbol, days) => {
  const latest = (of) => DailyBar.find({ symbol: of }, '-_id -symbol').sort({ date: -1 }).limit(days).lean();
  const [bars, index] = await Promise.all([latest(symbol), latest(INDEX)]);
  const levels = new Map(index.map((b) => [b.date, b.close]));
  return bars.reverse().map((b) => ({ ...b, market: levels.get(b.date) ?? null }));
};

module.exports = { record, backfill, series };
