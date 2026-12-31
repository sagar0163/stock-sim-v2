const express = require('express');
const router = express.Router();
const Transaction = require('../models/Transaction');
const { auth } = require('../middleware/auth');
const valuation = require('../services/valuationService');
const { HttpError, asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');

const periodOf = (req) => validate.oneOf(req.query.period, 'period', ['all', 'daily', 'weekly'], 'all');

// Get leaderboard
router.get('/', asyncHandler(async (req, res) => {
  const period = periodOf(req);
  const ranked = valuation.rank(await valuation.getStandings(), period);
  res.json({ period, players: ranked.length, leaderboard: ranked.slice(0, 100) });
}));

// Get user's rank
router.get('/my-rank', auth, asyncHandler(async (req, res) => {
  const period = periodOf(req);
  const find = async () => valuation.rank(await valuation.getStandings(), period).find((e) => e.userId === req.user.id);
  let entry = await find();
  if (!entry) {
    valuation.clearCache();
    entry = await find();
  }
  if (!entry) {
    throw new HttpError(404, 'Ranking not available yet');
  }
  res.json({ ...entry, period, totalTrades: await Transaction.countDocuments({ userId: req.user.id, type: { $in: ['buy', 'sell'] } }) });
}));

module.exports = router;
