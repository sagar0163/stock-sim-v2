const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Stock = require('../models/Stock');
const { auth } = require('../middleware/auth');
const { executeTrade } = require('../services/tradeService');
const valuation = require('../services/valuationService');
const { STARTING_BALANCE, RESET_THRESHOLD } = require('../config/game');
const { HttpError, asyncHandler } = require('../utils/errors');
const { roundMoney, percent } = require('../utils/money');
const validate = require('../utils/validate');

const describeHolding = (item, stock) => {
  const currentPrice = stock?.price ?? item.avgPrice;
  const currentValue = roundMoney(currentPrice * item.quantity);
  const invested = roundMoney(item.avgPrice * item.quantity);
  const pnl = roundMoney(currentValue - invested);
  return {
    symbol: item.symbol,
    name: item.name,
    sector: stock?.sector ?? null,
    quantity: item.quantity,
    avgPrice: item.avgPrice,
    currentPrice,
    currentValue,
    invested,
    pnl,
    pnlPercent: percent(pnl, invested),
    dayChangePercent: stock?.changePercent ?? 0
  };
};

// Get user's portfolio
router.get('/', auth, asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).lean();
  const prices = await valuation.loadPrices(user.portfolio.map((p) => p.symbol));

  const portfolio = user.portfolio.map((item) => describeHolding(item, prices.get(item.symbol)));
  const totalValue = valuation.totalValue(user, prices);
  const baseline = await valuation.todaysBaseline(user._id, totalValue);
  const totalPnL = roundMoney(totalValue - STARTING_BALANCE);
  const dailyPnL = roundMoney(totalValue - baseline);

  res.json({
    portfolio,
    balance: user.balance,
    totalValue,
    totalInvested: roundMoney(portfolio.reduce((sum, p) => sum + p.invested, 0)),
    totalPnL,
    totalPnLPercent: percent(totalPnL, STARTING_BALANCE),
    dailyPnL,
    dailyPnLPercent: percent(dailyPnL, baseline),
    initialBalance: STARTING_BALANCE,
    resetThreshold: RESET_THRESHOLD,
    canReset: totalValue < RESET_THRESHOLD
  });
}));

// Buy or sell at the server's current price
const trade = (side) => asyncHandler(async (req, res) => {
  const symbol = validate.symbol(req.body.symbol);
  const quantity = validate.quantity(req.body.quantity);
  const requestId = validate.optionalText(req.body.requestId, 'requestId', { min: 8, max: 64 });

  const stock = await Stock.findOne({ symbol }, 'symbol name price').lean();
  if (!stock) {
    throw new HttpError(404, 'Stock not found');
  }

  const { transaction, balance } = await executeTrade(req.user.id, { stock, side, quantity, requestId });
  valuation.clearCache();

  res.json({
    message: side === 'buy' ? 'Purchase successful' : 'Sale successful',
    transaction: {
      symbol: transaction.symbol,
      name: transaction.name,
      quantity: transaction.quantity,
      price: transaction.price,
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
    User.findById(req.user.id, 'portfolio').lean(),
    Stock.findOne({ symbol }, 'symbol price changePercent sector').lean()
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
