// Weekly goals, each with a lesson. None of them asks for a purchase, so that no one trades just to
// finish one. They pay a badge and no money, so there is nothing to gain from extra accounts.
const db = require('../db');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Order = require('../models/Order');
const Stock = require('../models/Stock');
const { weekStartKey } = require('./valuationService');

const DAY_MS = 24 * 60 * 60 * 1000;

const CHALLENGES = [
  {
    id: 'plan-exit', title: 'Plan the way out', goal: 1,
    description: 'Place a stop-loss order on shares you hold',
    lesson: 'Deciding in advance what you will lose is easier than deciding while you lose it.',
    measure: (s) => s.stops
  },
  {
    id: 'three-sectors', title: 'Spread out', goal: 3,
    description: 'Hold companies from three sectors for a full day',
    lesson: 'Spreading money out limits what one bad piece of news can take.',
    measure: (s) => new Set(s.held.filter((h) => h.age >= DAY_MS).map((h) => s.sectorOf.get(h.symbol))).size
  },
  {
    id: 'patience', title: 'Patience', goal: 3,
    description: 'Keep one company for three days without selling any of it',
    lesson: 'Every trade costs a fee and the spread. Waiting costs nothing.',
    measure: (s) => Math.floor(Math.max(0, ...s.held.map((h) => h.unsold)) / DAY_MS)
  },
  {
    id: 'name-price', title: 'Name your price', goal: 1,
    description: 'Place a limit order to buy or sell',
    lesson: 'A limit order lets you decide the price in calm, instead of taking what is offered.',
    measure: (s) => s.limits
  },
  {
    id: 'rainy-day', title: 'Keep something safe', goal: 1,
    description: 'Have money saved at a bank',
    lesson: 'Money you may need soon does not belong in shares, which can be down on the day you need it.',
    measure: (s) => s.savings
  },
  {
    id: 'homework', title: 'Look before you leap', goal: 5,
    description: 'Watch five companies',
    lesson: 'Following a company for a while before buying shows how much its price moves on its own.',
    measure: (s) => s.watching
  },
  {
    id: 'income', title: 'Paid to wait', goal: 1,
    description: 'Receive a dividend',
    lesson: 'Part of what shares earn is paid out in cash, whatever the price does that day.',
    measure: (s) => s.dividends
  },
  {
    id: 'no-big-bet', title: 'No big bet', goal: 3,
    description: 'Hold three companies, none of them more than half of what your shares cost',
    lesson: 'Three names are not much spread if nearly all the money is in one.',
    measure: (s) => (s.biggestShare <= 0.5 ? s.held.length : Math.min(2, s.held.length))
  },
  {
    id: 'sit-still', title: 'Sit still', goal: 2,
    description: 'Hold shares and make no trade for two days',
    lesson: 'Doing nothing is a decision too, and often a cheap one.',
    measure: (s) => (s.held.length ? Math.floor(s.idle / DAY_MS) : 0)
  }
];

// Three a week, a different three each week for three weeks
const SETS = [
  ['plan-exit', 'three-sectors', 'patience'],
  ['name-price', 'rainy-day', 'no-big-bet'],
  ['homework', 'income', 'sit-still']
];
const forWeek = (week) => {
  const number = Math.floor(Date.parse(`${week}T00:00:00Z`) / (7 * DAY_MS));
  return SETS[number % SETS.length].map((id) => CHALLENGES.find((c) => c.id === id));
};

// Shares still held: how long since the first of them was bought, and since any were sold
const heldSince = (portfolio, trades, now) => portfolio.map(({ symbol }) => {
  let first = null;
  let sold = null;
  let quantity = 0;
  for (const t of trades) {
    if (t.symbol !== symbol) continue;
    if (t.type === 'buy') {
      first ??= t.timestamp;
      quantity += t.quantity;
    } else {
      sold = t.timestamp;
      quantity -= t.quantity;
      if (quantity < 0.0005) first = null;
    }
  }
  const age = first ? now - first : 0;
  return { symbol, age, unsold: first ? Math.min(age, sold ? now - sold : age) : 0 };
});

// This week's challenges with progress, saving any newly done
const getChallenges = async (userId, now = new Date()) => {
  const week = weekStartKey(now);
  const since = new Date(`${week}T00:00:00Z`);
  const [user, trades, stops, limits, dividends, stocks] = await Promise.all([
    User.findById(userId),
    Transaction.find("user_id = $1 AND type IN ('buy', 'sell')", [userId], { order: '"timestamp", id' }),
    Order.count("user_id = $1 AND type = 'stop' AND created_at >= $2", [userId, since]),
    Order.count("user_id = $1 AND type = 'limit' AND created_at >= $2", [userId, since]),
    Transaction.find("user_id = $1 AND type = 'dividend' AND \"timestamp\" >= $2", [userId, since]),
    Stock.find('', [], { fields: ['symbol', 'sector'] })
  ]);
  const costs = user.portfolio.map((p) => p.quantity * p.avgPrice);
  const spent = costs.reduce((sum, c) => sum + c, 0);
  const lastTrade = trades.at(-1)?.timestamp;
  const stats = {
    stops,
    limits,
    dividends: dividends.length,
    savings: (user.savings || []).length,
    watching: (user.watchlist || []).length,
    biggestShare: spent ? Math.max(...costs) / spent : 1,
    idle: lastTrade ? now - lastTrade : 0,
    sectorOf: new Map(stocks.map((s) => [s.symbol, s.sector])),
    held: heldSince(user.portfolio, trades, now)
  };

  const done = new Set((user.challenges || []).map((c) => `${c.id}:${c.period}`));
  let total = done.size;
  const challenges = [];
  for (const { measure, ...challenge } of forWeek(week)) {
    const period = week;
    const key = `${challenge.id}:${period}`;
    const value = measure(stats);
    if (!done.has(key) && value >= challenge.goal) {
      const item = JSON.stringify([{ id: challenge.id, period }]);
      const saved = await db.query(
        'UPDATE users SET challenges = challenges || $2::jsonb WHERE id = $1 AND NOT challenges @> $2::jsonb', [userId, item]
      );
      total += saved.rowCount;
      done.add(key);
    }
    challenges.push({
      ...challenge,
      done: done.has(key),
      progress: done.has(key) ? challenge.goal : Math.max(0, Math.min(challenge.goal, value))
    });
  }
  return { challenges, completed: total };
};

module.exports = { getChallenges, forWeek };
