const mongoose = require('mongoose');
const User = require('../models/User');
const Stock = require('../models/Stock');
const Transaction = require('../models/Transaction');
const Snapshot = require('../models/Snapshot');
const Benchmark = require('../models/Benchmark');
const Order = require('../models/Order');
const ledger = require('./ledger');
const loans = require('./loanService');
const economy = require('./economyService');
const valuation = require('./valuationService');
const { review, fill, loadStock } = require('./tradeService');
const { closeShort } = require('./shortService');
const { STARTING_BALANCE, RESET_THRESHOLD, ECONOMY } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { toCents, fromCents } = require('../utils/money');

// When the player may next start again, or null if the waiting time has passed
const nextResetAt = (user, now = Date.now()) => {
  const at = user.lastResetAt ? user.lastResetAt.getTime() + ECONOMY.resetWaitMs : 0;
  return at > now ? new Date(at) : null;
};

// Sells everything to the market maker, returns the cash to the bank and issues the
// starting money again
const reset = (userId) => exclusive(() => mongoose.connection.transaction(async (session) => {
  economy.assertSound();
  const user = await User.findById(userId).session(session);
  const stocks = await Stock.find({ symbol: { $in: [...user.portfolio, ...user.shorts].map((p) => p.symbol) } }, '-priceHistory')
    .session(session).lean();
  if (valuation.totalValue(user, new Map(stocks.map((s) => [s.symbol, s]))) >= RESET_THRESHOLD) {
    throw new HttpError(403, `You can start again once your total value is below $${RESET_THRESHOLD.toLocaleString('en-US')}`);
  }
  const wait = nextResetAt(user);
  if (wait) {
    throw new HttpError(403, `You can start again once a week. Next: ${wait.toISOString().slice(0, 10)}`);
  }

  await loans.close(user, session);

  for (const { symbol } of [...user.shorts]) await closeShort({ user, symbol, session });

  for (const { symbol, quantity } of [...user.portfolio]) {
    const stock = await loadStock(symbol, session);
    const terms = review(user, stock, 'sell', quantity);
    await fill({ user, stock, side: 'sell', quantity, terms, session });
  }

  const returned = user.cash;
  user.cash = 0;
  await ledger.post({
    kind: 'reset',
    userId: user._id,
    postings: [{ account: String(user._id), cents: -returned }, { account: 'bank', cents: returned }]
  }, session);
  await ledger.grant(user, toCents(STARTING_BALANCE), 'reset', session);
  user.resets += 1;
  user.lessonCents = 0;
  user.lastResetAt = new Date();
  await user.save({ session });

  await Transaction.deleteMany({ userId: user._id }, { session });
  await Snapshot.deleteMany({ userId: user._id }, { session });
  await Benchmark.deleteMany({ userId: user._id }, { session });
  await Order.deleteMany({ userId: user._id }, { session });
  await Snapshot.create([{ userId: user._id, date: valuation.dayKey(), value: fromCents(user.cash) }], { session });
}));

module.exports = { reset, nextResetAt };
