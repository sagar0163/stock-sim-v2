const db = require('../db');
const User = require('../models/User');
const Stock = require('../models/Stock');
const Snapshot = require('../models/Snapshot');
const pricing = require('./pricing');
const recharge = require('./rechargeService');
const { STARTING_BALANCE, SHORT } = require('../config/game');
const { roundMoney, percent, toCents, fromCents } = require('../utils/money');

const CACHE_MS = 10000;

const { dayKey } = pricing;

// Weeks start on Monday (UTC)
const weekStartKey = (now = new Date()) => {
  const monday = new Date(now);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return dayKey(monday);
};

const PRICE_FIELDS = ['symbol', 'price', 'changePercent', 'sector', 'dayOpen', 'dayDate', 'ref', 'k', 'issued', 'makerShares'];

const loadPrices = async (symbols) => {
  const stocks = await Stock.find(symbols ? 'symbol = ANY($1)' : '', symbols ? [symbols] : [], { fields: PRICE_FIELDS });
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

// The value each player had when today and this week began: their first snapshot since then.
// New players began with the starting cash.
const openingValues = async (today, weekKey) => new Map((await db.rows(
  `SELECT user_id,
     (array_agg(value ORDER BY date))[1] AS weekly,
     (array_agg(value ORDER BY date) FILTER (WHERE date >= $1))[1] AS daily
   FROM snapshots WHERE date >= $2 GROUP BY user_id`, [today, weekKey]
)).map((row) => [row.user_id, {
  daily: row.daily === null ? null : fromCents(row.daily),
  weekly: fromCents(row.weekly)
}]));

// Records today's opening value for every player who does not have one yet
const recordSnapshots = async () => {
  const date = dayKey();
  const users = await User.find(
    "role <> 'bot' AND NOT EXISTS (SELECT 1 FROM snapshots s WHERE s.user_id = users.id AND s.date = $1)", [date]
  );
  if (!users.length) return 0;

  const prices = await loadPrices();
  await db.query(
    `INSERT INTO snapshots (user_id, date, value)
     SELECT user_id, $1, value FROM unnest($2::text[], $3::bigint[]) AS s(user_id, value)
     ON CONFLICT (user_id, date) DO NOTHING`,
    [date, users.map((u) => u._id), users.map((u) => toCents(totalValue(u, prices)))]
  );
  return users.length;
};

const todaysBaseline = async (userId, value) => {
  const date = dayKey();
  await Snapshot.insert({ userId, date, value }, { conflict: '(user_id, date) DO NOTHING' });
  return (await Snapshot.findOne('user_id = $1 AND date = $2', [userId, date])).value;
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
  const [users, prices, openings, traders] = await Promise.all([
    User.find("role <> 'bot'"),
    loadPrices(),
    openingValues(dayKey(), weekKey),
    db.rows("SELECT DISTINCT user_id FROM transactions WHERE type IN ('buy', 'sell')")
  ]);
  const traded = new Set(traders.map((t) => String(t.user_id)));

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
      traded: traded.has(String(user._id)),
      memberSince: user.createdAt
    };
    const baselines = {
      all: STARTING_BALANCE + fromCents(deposited.get(String(user._id)) || 0),
      daily: openings.get(user._id)?.daily ?? value,
      weekly: openings.get(user._id)?.weekly ?? value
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
    // Someone who has never traded has made no decisions to rank, so comes after those who have
    .sort((a, b) => (b.traded - a.traded) || (b.periods[period].pnlPercent - a.periods[period].pnlPercent)
      || b.portfolioValue - a.portfolioValue
      || a.memberSince - b.memberSince)
    .map(({ periods, ...entry }, index) => ({ ...entry, ...periods[period], rank: index + 1 }));
  return done[period];
};

module.exports = {
  getStandings, rank, recordSnapshots, todaysBaseline, loadPrices, totalValue, sellValue, shortValue, describeShort,
  clearCache, dayKey, weekStartKey
};
