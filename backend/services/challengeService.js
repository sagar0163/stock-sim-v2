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

// This week's challenges with progress, saving any newly done
const getChallenges = async (userId, now = new Date()) => {
  const week = weekStartKey(now);
  const [user, trades, stops, stocks] = await Promise.all([
    User.findById(userId),
    Transaction.find("user_id = $1 AND type IN ('buy', 'sell')", [userId], { order: '"timestamp", id' }),
    Order.count("user_id = $1 AND type = 'stop' AND created_at >= $2", [userId, new Date(`${week}T00:00:00Z`)]),
    Stock.find('', [], { fields: ['symbol', 'sector'] })
  ]);
  const stats = {
    stops,
    sectorOf: new Map(stocks.map((s) => [s.symbol, s.sector])),
    held: heldSince(user.portfolio, trades, now)
  };

  const done = new Set((user.challenges || []).map((c) => `${c.id}:${c.period}`));
  let total = done.size;
  const challenges = [];
  for (const { measure, ...challenge } of CHALLENGES) {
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

module.exports = { getChallenges };
