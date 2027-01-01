const express = require('express');
const router = express.Router();
const shorts = require('../services/shortService');
const valuation = require('../services/valuationService');
const User = require('../models/User');
const { SHORT } = require('../config/game');
const { auth } = require('../middleware/auth');
const { HttpError, asyncHandler } = require('../utils/errors');
const { fromCents } = require('../utils/money');
const validate = require('../utils/validate');

const requestIdOf = (value) => validate.optionalText(value, 'requestId', { min: 8, max: 64 });

const answer = (res, message, { transaction, balance }) => res.json({
  message,
  transaction: {
    symbol: transaction.symbol,
    quantity: transaction.quantity,
    price: transaction.price,
    fee: transaction.fee,
    total: transaction.total,
    realizedPnl: transaction.realizedPnl
  },
  balance
});

// The player's short positions, the rules, and whether they are open to this player yet
router.get('/', auth, asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id, 'shorts').lean();
  const [made, prices] = await Promise.all([
    shorts.tradesMade(req.user.id),
    valuation.loadPrices((user.shorts || []).map((s) => s.symbol))
  ]);
  res.json({
    unlocked: made >= SHORT.unlockTrades,
    tradesMade: made,
    tradesNeeded: SHORT.unlockTrades,
    marginPercent: SHORT.margin * 100,
    feePercent: SHORT.feePercent,
    positions: (user.shorts || []).map((item) => valuation.describeShort(item, prices.get(item.symbol)))
  });
}));

router.post('/open', auth, asyncHandler(async (req, res) => {
  // The loss has no ceiling, so each order says that the player knows
  if (req.body.acceptRisk !== true) {
    throw new HttpError(400, 'Confirm that you can lose more than you put up (acceptRisk: true)');
  }
  const result = await shorts.open(req.user.id, {
    symbol: validate.symbol(req.body.symbol),
    quantity: validate.quantity(req.body.quantity),
    requestId: requestIdOf(req.body.requestId)
  });
  answer(res, 'Sold short', result);
}));

router.post('/cover', auth, asyncHandler(async (req, res) => {
  const result = await shorts.cover(req.user.id, {
    symbol: validate.symbol(req.body.symbol),
    requestId: requestIdOf(req.body.requestId)
  });
  answer(res, 'Bought back', result);
}));

module.exports = router;
