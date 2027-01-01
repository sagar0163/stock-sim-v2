// Why players bought, and how those purchases turned out. Shares of one company are one pot, so
// what a sale earned or lost is shared between the reasons in proportion to the shares each brought.
const Transaction = require('../models/Transaction');
const { roundMoney } = require('../utils/money');

const REASONS = ['news', 'results', 'trend', 'value', 'guess'];

const review = async (userId) => {
  const rows = await Transaction.find(
    { userId, type: { $in: ['buy', 'sell', 'writeoff'] } }, 'symbol type quantity realizedPnl reason'
  ).sort({ timestamp: 1, _id: 1 }).lean();

  const pots = new Map(); // symbol -> { reason: shares }
  const totals = new Map();
  const totalOf = (reason) => totals.get(reason)
    || totals.set(reason, { reason, buys: 0, sales: 0, wins: 0, pnl: 0 }).get(reason);

  for (const row of rows) {
    const pot = pots.get(row.symbol) || pots.set(row.symbol, {}).get(row.symbol);
    if (row.type === 'buy') {
      const reason = row.reason || 'none';
      pot[reason] = (pot[reason] || 0) + row.quantity;
      totalOf(reason).buys += 1;
      continue;
    }
    const held = Object.values(pot).reduce((sum, q) => sum + q, 0);
    if (!(held > 0)) continue;
    const sold = Math.min(1, row.quantity / held);
    for (const [reason, quantity] of Object.entries(pot)) {
      if (quantity < 0.0005) continue;
      const total = totalOf(reason);
      const pnl = (row.realizedPnl || 0) * (quantity / held);
      total.sales += 1;
      total.wins += pnl > 0 ? 1 : 0;
      total.pnl += pnl;
      pot[reason] = quantity * (1 - sold);
    }
  }
  return [...totals.values()].map((t) => ({ ...t, pnl: roundMoney(t.pnl) }));
};

module.exports = { REASONS, review };
