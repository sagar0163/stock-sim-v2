const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Stock = require('../models/Stock');
const pricing = require('../services/pricing');
const { nextResetAt } = require('../services/resetService');
const { auth } = require('../middleware/auth');
const { executeTrade } = require('../services/tradeService');
const valuation = require('../services/valuationService');
const benchmark = require('../services/benchmarkService');
const recharge = require('../services/rechargeService');
const { REASONS } = require('../services/reasonService');
const { RESET_THRESHOLD, ECONOMY } = require('../config/game');
const { HttpError, asyncHandler } = require('../utils/errors');
const { roundMoney, roundPrice, percent, fromCents } = require('../utils/money');
const validate = require('../utils/validate');

// currentValue is what selling the holding now would pay; invested includes buying fees
const describeHolding = (item, stock) => {
  const invested = fromCents(item.cost);
  const avgPrice = roundPrice(invested / item.quantity);
  const currentPrice = stock?.price ?? avgPrice;
  const currentValue = fromCents(valuation.sellValue(item, stock));
  const pnl = roundMoney(currentValue - invested);
  return {
    symbol: item.symbol,
    name: item.name,
    sector: stock?.sector ?? null,
    quantity: item.quantity,
    avgPrice,
    currentPrice,
    halted: stock ? pricing.isHalted(stock) : false,
    currentValue,
    invested,
    pnl,
    pnlPercent: percent(pnl, invested),
    dayChangePercent: stock?.changePercent ?? 0
  };
};

// Get user's portfolio
router.get('/', auth, asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id);
  const [prices, putIn] = await Promise.all([
    valuation.loadPrices([...user.portfolio, ...(user.shorts || [])].map((p) => p.symbol)),
    // Money bought in the shop was put in, not earned
    recharge.putIn(user)
  ]);

  const portfolio = user.portfolio.map((item) => describeHolding(item, prices.get(item.symbol)));
  const totalValue = valuation.totalValue(user, prices);
  const [baseline, comparison] = await Promise.all([
    valuation.todaysBaseline(user._id, totalValue),
    benchmark.compare(user._id, totalValue)
  ]);
  const totalPnL = roundMoney(totalValue - putIn);
  const dailyPnL = roundMoney(totalValue - baseline);

  const wait = nextResetAt(user);

  res.json({
    portfolio,
    shorts: (user.shorts || []).map((item) => valuation.describeShort(item, prices.get(item.symbol))),
    balance: fromCents(user.cash),
    savings: fromCents((user.savings || []).reduce((sum, s) => sum + s.cents, 0)),
    debt: fromCents(user.loan?.cents || 0),
    totalValue,
    totalInvested: roundMoney(portfolio.reduce((sum, p) => sum + p.invested, 0)),
    totalPnL,
    totalPnLPercent: percent(totalPnL, putIn),
    dailyPnL,
    dailyPnLPercent: percent(dailyPnL, baseline),
    // The money put in: the starting money and any bought. Gains are measured from this.
    initialBalance: putIn,
    resetThreshold: RESET_THRESHOLD,
    canReset: totalValue < RESET_THRESHOLD && !wait,
    nextResetAt: wait,
    positionLimit: pricing.isLive() ? null : ECONOMY.positionLimit,
    comparison
  });
}));

// The most a buyer will pay, or the least a seller will accept
const worstTotalOf = (value) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e12) {
    throw new HttpError(400, 'worstTotal must be an amount in dollars');
  }
  return value;
};

// Buy from, or sell to, the market maker
const trade = (side) => asyncHandler(async (req, res) => {
  const symbol = validate.symbol(req.body.symbol);
  const quantity = validate.quantity(req.body.quantity);
  const requestId = validate.optionalText(req.body.requestId, 'requestId', { min: 8, max: 64 });

  const worstTotal = worstTotalOf(req.body.worstTotal);
  // An empty choice is no reason
  const reason = validate.oneOf(req.body.reason || undefined, 'reason', REASONS);

  const { transaction, balance } = await executeTrade(req.user.id, { symbol, side, quantity, requestId, reason, worstTotal });

  res.json({
    message: side === 'buy' ? 'Purchase successful' : 'Sale successful',
    transaction: {
      symbol: transaction.symbol,
      name: transaction.name,
      quantity: transaction.quantity,
      price: transaction.price,
      fee: transaction.fee,
      total: transaction.total,
      realizedPnl: transaction.realizedPnl
    },
    balance
  });
});

router.post('/buy', auth, trade('buy'));
router.post('/sell', auth, trade('sell'));

// Get user's stock (specific holding)
router.get('/:symbol', auth, asyncHandler(async (req, res) => {
  const symbol = validate.symbol(req.params.symbol);
  const [user, stock] = await Promise.all([
    User.findById(req.user.id),
    Stock.findOne('symbol = $1', [symbol], { fields: Stock.withoutHistory })
  ]);
  if (!stock) {
    throw new HttpError(404, 'Stock not found');
  }
  const holding = user.portfolio.find((p) => p.symbol === symbol);
  if (!holding) {
    return res.json({ owned: false, message: 'You do not own this stock' });
  }
  res.json({ owned: true, ...describeHolding(holding, stock) });
}));

module.exports = router;
