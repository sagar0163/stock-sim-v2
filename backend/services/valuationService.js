const User = require('../models/User');
const Stock = require('../models/Stock');
const Snapshot = require('../models/Snapshot');
const pricing = require('./pricing');
const recharge = require('./rechargeService');
const { STARTING_BALANCE, SHORT } = require('../config/game');
const { roundMoney, percent, fromCents } = require('../utils/money');

const CACHE_MS = 10000;

const { dayKey } = pricing;

// Weeks start on Monday (UTC)
const weekStartKey = (now = new Date()) => {
  const monday = new Date(now);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return dayKey(monday);
};

const loadPrices = async (symbols) => {
  const filter = symbols ? { symbol: { $in: symbols } } : {};
  const stocks = await Stock.find(filter, 'symbol price changePercent sector dayOpen dayDate ref k issued makerShares').lean();
  return new Map(stocks.map((s) => [s.symbol, s]));
};

// What a holding would fetch if sold to the market maker now, in cents
const sellValue = (item, stock) => (stock ? pricing.quote(stock, 'sell', item.quantity).total : item.cost);

// What closing a short would leave the player: the locked money less the cost of buying back
const shortValue = (item, stock) => (stock ? item.held - pricing.quote(stock, 'buy', item.quantity).total : item.held);

// One short position as the player is shown it
const describeShort = (item, stock) => {
  const value = shortValue(item, stock);
  const pnl = fromCents(value - item.margin);
  return {
    symbol: item.symbol,
    name: item.name,
    quantity: item.quantity,
    currentPrice: stock?.price ?? 0,
    locked: fromCents(item.held),
    putUp: fromCents(item.margin),
    value: fromCents(value),
    pnl,
    pnlPercent: percent(pnl, fromCents(item.margin)),
    // Roughly where the shares are bought back for the player
    closesAtPrice: Math.round(item.held / SHORT.callAt / item.quantity) / 100
  };
};

// Cash, savings and what every holding would fetch now, less any debt, in dollars
const totalValue = (user, prices) => fromCents(user.portfolio.reduce(
  (sum, item) => sum + sellValue(item, prices.get(item.symbol)),
  (user.shorts || []).reduce((sum, s) => sum + shortValue(s, prices.get(s.symbol)), 0) + user.cash + (user.savings || []).reduce((sum, s) => sum + s.cents, 0) - (user.loan?.cents || 0)
));

// The value a player had when the period began. New players began with the starting cash.
const baselineFor = (snapshots, userId, fromKey) => {
  const list = snapshots.get(String(userId));
  const first = list?.find((s) => s.date >= fromKey);
  return first ? first.value : null;
};

// Records today's opening value for every player who does not have one yet
const recordSnapshots = async () => {
  const date = dayKey();
  const have = new Set((await Snapshot.find({ date }, 'userId').lean()).map((s) => String(s.userId)));
  const users = (await User.find({ role: { $ne: 'bot' } }, 'cash portfolio savings loan shorts').lean()).filter((u) => !have.has(String(u._id)));
  if (!users.length) return 0;

  const prices = await loadPrices();
  await Snapshot.bulkWrite(users.map((user) => ({
    updateOne: {
      filter: { userId: user._id, date },
      update: { $setOnInsert: { value: totalValue(user, prices) } },
      upsert: true
    }
  })), { ordered: false });
  return users.length;
};

const todaysBaseline = async (userId, value) => {
  const snapshot = await Snapshot.findOneAndUpdate(
    { userId, date: dayKey() },
    { $setOnInsert: { value } },
    { upsert: true, returnDocument: 'after' }
  ).lean();
  return snapshot.value;
};

// The day everyone's opening value was last filled in. New players get theirs on signing up,
// and the server also records on a timer, so the rankings need not look every time.
let recorded = null;

const computeStandings = async () => {
  if (recorded !== dayKey()) {
    await recordSnapshots();
    recorded = dayKey();
  }
  const weekKey = weekStartKey();
  const [users, prices, history] = await Promise.all([
    User.find({ role: { $ne: 'bot' } }, 'username cash portfolio savings loan shorts resets createdAt lastResetAt lessonCents').lean(),
    loadPrices(),
    Snapshot.find({ date: { $gte: weekKey } }).sort({ date: 1 }).lean()
  ]);

  const snapshots = new Map();
  for (const s of history) {
    const key = String(s.userId);
    if (!snapshots.has(key)) snapshots.set(key, []);
    snapshots.get(key).push(s);
  }

  // Money a player bought is not a gain, so it is added to what they started with
  const deposited = await recharge.deposits(users);

  return users.map((user) => {
    const value = totalValue(user, prices);
    const entry = {
      userId: String(user._id),
      username: user.username,
      portfolioValue: value,
      holdings: user.portfolio.length,
      resets: user.resets || 0,
      memberSince: user.createdAt
    };
    const baselines = {
      all: STARTING_BALANCE + fromCents(deposited.get(String(user._id)) || 0),
      daily: baselineFor(snapshots, user._id, dayKey()) ?? value,
      weekly: baselineFor(snapshots, user._id, weekKey) ?? value
    };
    entry.periods = Object.fromEntries(Object.entries(baselines).map(([period, base]) => {
      const pnl = roundMoney(value - base);
      return [period, { pnl, pnlPercent: percent(pnl, base) }];
    }));
    return entry;
  });
};

let cache = null;

const getStandings = () => {
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const promise = computeStandings();
    cache = { at: Date.now(), promise };
    promise.catch(() => { cache = null; });
  }
  return cache.promise;
};

// Call when the list of players changes
const clearCache = () => { cache = null; };

// Every table ranks by the percentage gained on the money put in, which includes any bought in the shop
const ranked = new WeakMap();

// Sorted once for each set of standings, however many players ask
const rank = (standings, period) => {
  if (!ranked.has(standings)) ranked.set(standings, {});
  const done = ranked.get(standings);
  done[period] ||= [...standings]
    .sort((a, b) => (b.periods[period].pnlPercent - a.periods[period].pnlPercent)
      || b.portfolioValue - a.portfolioValue
      || a.memberSince - b.memberSince)
    .map(({ periods, ...entry }, index) => ({ ...entry, ...periods[period], rank: index + 1 }));
  return done[period];
};

module.exports = {
  getStandings, rank, recordSnapshots, todaysBaseline, loadPrices, totalValue, sellValue, shortValue, describeShort,
  clearCache, dayKey, weekStartKey
};
