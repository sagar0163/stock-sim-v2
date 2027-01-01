const db = require('../db');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const { putIn } = require('./rechargeService');
const { loadPrices, totalValue } = require('./valuationService');

const ACHIEVEMENTS = [
  { id: 'first-trade', icon: '🚀', title: 'First trade', description: 'Complete your first trade', goal: 1, measure: (s) => s.trades },
  { id: 'active-trader', icon: '⚡', title: 'Active trader', description: 'Complete 25 trades', goal: 25, measure: (s) => s.trades },
  { id: 'diversified', icon: '🧺', title: 'Diversified', description: 'Hold 5 different stocks at once', goal: 5, measure: (s) => s.holdings },
  { id: 'explorer', icon: '🧭', title: 'Sector explorer', description: 'Hold stocks from 3 sectors at once', goal: 3, measure: (s) => s.sectors },
  { id: 'winner', icon: '💰', title: 'Winning sale', description: 'Sell shares for more than you paid', goal: 1, measure: (s) => s.winningSales },
  { id: 'in-profit', icon: '📈', title: 'In the green', description: 'Grow your total value by 1%', goal: 1, measure: (s) => s.gainPercent },
  { id: 'ten-percent', icon: '🏆', title: 'Market beater', description: 'Grow your total value by 10%', goal: 10, measure: (s) => s.gainPercent }
];

// Returns every achievement with progress, saving any newly earned ones
const getAchievements = async (userId) => {
  const [user, trades, winningSales, prices, dates] = await Promise.all([
    User.findById(userId),
    Transaction.count("user_id = $1 AND type IN ('buy', 'sell')", [userId]),
    Transaction.count("user_id = $1 AND type = 'sell' AND realized_pnl > 0", [userId]),
    loadPrices(),
    // When the awards that come from the history were earned
    db.rows(`SELECT
        (SELECT min(timestamp) FROM transactions WHERE user_id = $1 AND type IN ('buy', 'sell')) AS "first-trade",
        (SELECT timestamp FROM transactions WHERE user_id = $1 AND type IN ('buy', 'sell')
          ORDER BY timestamp OFFSET 24 LIMIT 1) AS "active-trader",
        (SELECT min(timestamp) FROM transactions WHERE user_id = $1 AND type = 'sell' AND realized_pnl > 0) AS "winner"`,
    [userId])
  ]);

  const invested = await putIn(user);
  const stats = {
    trades,
    winningSales,
    holdings: user.portfolio.length,
    sectors: new Set(user.portfolio.map((p) => prices.get(p.symbol)?.sector).filter(Boolean)).size,
    gainPercent: ((totalValue(user, prices) - invested) / invested) * 100
  };
  const earned = new Map((user.achievements || []).map((a) => [a.id, a.earnedAt]));

  const list = [];
  for (const { measure, ...achievement } of ACHIEVEMENTS) {
    const value = measure(stats);
    if (!earned.has(achievement.id) && value >= achievement.goal) {
      // The others are dated when first seen to be met
      const earnedAt = dates[0][achievement.id] || new Date();
      await db.query(
        'UPDATE users SET achievements = achievements || $2::jsonb WHERE id = $1 AND NOT achievements @> $3::jsonb',
        [userId, JSON.stringify([{ id: achievement.id, earnedAt }]), JSON.stringify([{ id: achievement.id }])]
      );
      earned.set(achievement.id, earnedAt);
    }
    list.push({
      ...achievement,
      progress: earned.has(achievement.id) ? achievement.goal : Math.max(0, Math.min(achievement.goal, Math.floor(value))),
      earnedAt: earned.get(achievement.id) || null
    });
  }
  return list;
};

module.exports = { getAchievements };
