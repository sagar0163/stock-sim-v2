const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Transaction = require('../models/Transaction');
const { auth } = require('../middleware/auth');
const { asyncHandler } = require('../utils/errors');
const { roundMoney } = require('../utils/money');
const validate = require('../utils/validate');
const reasons = require('../services/reasonService');

// Get user's transactions
router.get('/', auth, asyncHandler(async (req, res) => {
  const page = validate.integer(req.query.page, 'page', { min: 1, max: 100000, fallback: 1 });
  const limit = validate.integer(req.query.limit, 'limit', { min: 1, max: 500, fallback: 20 });
  const type = validate.oneOf(req.query.type, 'type', ['buy', 'sell', 'writeoff', 'dividend', 'short', 'cover']);
  const symbol = req.query.symbol ? validate.symbol(req.query.symbol) : undefined;
  const from = validate.date(req.query.from, 'from');
  const to = validate.date(req.query.to, 'to');

  const query = { userId: req.user.id };
  if (type) query.type = type;
  if (symbol) query.symbol = symbol;
  if (from || to) {
    query.timestamp = {};
    if (from) query.timestamp.$gte = from;
    // A plain date such as 2026-01-31 includes the whole of that day
    if (to) query.timestamp.$lt = new Date(to.getTime() + (req.query.to.length === 10 ? 86400000 : 1));
  }

  const [transactions, total] = await Promise.all([
    Transaction.find(query, '-requestId').sort({ timestamp: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    Transaction.countDocuments(query)
  ]);

  res.json({ transactions, total, totalPages: Math.ceil(total / limit), currentPage: page });
}));

// How purchases turned out, by the reason given for them
router.get('/reasons', auth, asyncHandler(async (req, res) => {
  res.json({ reasons: await reasons.review(req.user.id) });
}));

// Get transaction summary
router.get('/summary', auth, asyncHandler(async (req, res) => {
  const groups = await Transaction.aggregate([
    { $match: { userId: new mongoose.Types.ObjectId(req.user.id) } },
    { $group: { _id: '$type', count: { $sum: 1 }, total: { $sum: '$total' }, realized: { $sum: '$realizedPnl' }, fees: { $sum: '$fee' } } }
  ]);
  const find = (type) => groups.find((g) => g._id === type) || { count: 0, total: 0, realized: 0, fees: 0 };
  const buys = find('buy');
  const sells = find('sell');
  const writeoffs = find('writeoff');
  const shorted = find('short');
  const covers = find('cover');

  res.json({
    totalTransactions: buys.count + sells.count,
    totalBought: roundMoney(buys.total),
    totalSold: roundMoney(sells.total),
    netInvestment: roundMoney(buys.total - sells.total),
    realizedPnl: roundMoney(sells.realized + writeoffs.realized + covers.realized),
    fees: roundMoney(buys.fees + sells.fees + shorted.fees + covers.fees),
    dividends: roundMoney(find('dividend').total)
  });
}));

module.exports = router;
