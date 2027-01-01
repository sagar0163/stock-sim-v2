// Short goals, each with a lesson: one that changes daily and two that last a week. They pay a
// badge and no money, so there is nothing to gain from extra accounts.
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Order = require('../models/Order');
const Stock = require('../models/Stock');
const { dayKey, weekStartKey } = require('./valuationService');

const DAY_MS = 24 * 60 * 60 * 1000;

const DAILY = [
  {
    id: 'say-why', title: 'Know your reason', goal: 1,
    description: 'Buy shares today for a reason that is not a guess',
    lesson: 'If you cannot say why you bought, you cannot tell when you were wrong.',
    measure: (s) => s.todayBuys.filter((t) => t.reason && t.reason !== 'guess').length
  },
  {
    id: 'two-sectors', title: 'Not all in one basket', goal: 2,
    description: 'Buy from two different sectors today',
    lesson: 'Companies in one sector tend to fall together.',
    measure: (s) => new Set(s.todayBuys.map((t) => s.sectorOf.get(t.symbol))).size
  },
  {
    id: 'plan-exit', title: 'Plan the way out', goal: 1,
    description: 'Place a stop-loss order today',
    lesson: 'Deciding in advance what you will lose is easier than deciding while you lose it.',
    measure: (s) => s.stopsToday
  },
  {
    id: 'homework', title: 'Do your homework', goal: 1,
    description: 'Buy today because of company results or a low price for its profit',
    lesson: 'A price only means something next to what the company earns.',
    measure: (s) => s.todayBuys.filter((t) => t.reason === 'results' || t.reason === 'value').length
  }
];

const WEEKLY = [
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
  }
];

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

// Today's and this week's challenges with progress, saving any newly done
const getChallenges = async (userId, now = new Date()) => {
  const startOfDay = new Date(`${dayKey(now)}T00:00:00Z`);
  const [user, trades, stopsToday, stocks] = await Promise.all([
    User.findById(userId, 'portfolio challenges').lean(),
    Transaction.find({ userId, type: { $in: ['buy', 'sell'] } }, 'symbol type quantity reason timestamp')
      .sort({ timestamp: 1, _id: 1 }).lean(),
    Order.countDocuments({ userId, type: 'stop', createdAt: { $gte: startOfDay } }),
    Stock.find({}, 'symbol sector').lean()
  ]);
  const stats = {
    stopsToday,
    sectorOf: new Map(stocks.map((s) => [s.symbol, s.sector])),
    todayBuys: trades.filter((t) => t.type === 'buy' && t.timestamp >= startOfDay),
    held: heldSince(user.portfolio, trades, now)
  };

  const done = new Set((user.challenges || []).map((c) => `${c.id}:${c.period}`));
  let total = done.size;
  const today = DAILY[Math.floor(now.getTime() / DAY_MS) % DAILY.length];
  const current = [
    { ...today, every: 'day', period: dayKey(now) },
    ...WEEKLY.map((c) => ({ ...c, every: 'week', period: weekStartKey(now) }))
  ];

  const challenges = [];
  for (const { measure, period, ...challenge } of current) {
    const key = `${challenge.id}:${period}`;
    const value = measure(stats);
    if (!done.has(key) && value >= challenge.goal) {
      const saved = await User.updateOne(
        { _id: userId, challenges: { $not: { $elemMatch: { id: challenge.id, period } } } },
        { $push: { challenges: { id: challenge.id, period } } }
      );
      total += saved.modifiedCount;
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

module.exports = { getChallenges };
