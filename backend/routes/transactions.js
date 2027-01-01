const express = require('express');
const db = require('../db');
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

  const where = [];
  const params = [];
  const only = (condition, value) => {
    params.push(value);
    where.push(`${condition} $${params.length}`);
  };
  only('user_id =', req.user.id);
  if (type) only('type =', type);
  if (symbol) only('symbol =', symbol);
  if (from) only('"timestamp" >=', from);
  // A plain date such as 2026-01-31 includes the whole of that day
  if (to) only('"timestamp" <', new Date(to.getTime() + (req.query.to.length === 10 ? 86400000 : 1)));
  const filter = where.join(' AND ');

  const fields = [...Transaction.columns.keys()].filter((f) => f !== 'requestId');
  const [transactions, total] = await Promise.all([
    Transaction.find(filter, params, { fields, order: '"timestamp" DESC, id DESC', tail: `LIMIT ${limit} OFFSET ${(page - 1) * limit}` }),
    Transaction.count(filter, params)
  ]);

  res.json({ transactions, total, totalPages: Math.ceil(total / limit), currentPage: page });
}));

// How purchases turned out, by the reason given for them
router.get('/reasons', auth, asyncHandler(async (req, res) => {
  res.json({ reasons: await reasons.review(req.user.id) });
}));

// Get transaction summary
router.get('/summary', auth, asyncHandler(async (req, res) => {
  // Added up in cents, so exact
  const groups = (await db.rows(
    `SELECT type, count(*) AS count, sum(total) AS total, coalesce(sum(realized_pnl), 0) AS realized, sum(fee) AS fees
     FROM transactions WHERE user_id = $1 GROUP BY type`, [req.user.id]
  )).map((g) => ({ ...g, total: g.total / 100, realized: g.realized / 100, fees: g.fees / 100 }));
  const find = (type) => groups.find((g) => g.type === type) || { count: 0, total: 0, realized: 0, fees: 0 };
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
