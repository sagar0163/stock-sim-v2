const express = require('express');
const router = express.Router();
const db = require('../db');
const User = require('../models/User');
const Stock = require('../models/Stock');
const { auth } = require('../middleware/auth');
const { LIST_FIELDS } = require('../services/marketSimulator');
const pricing = require('../services/pricing');
const { HttpError, asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');

// Get user's watchlist
router.get('/', auth, asyncHandler(async (req, res) => {
  const user = await User.row(req.user.id, { fields: ['watchlist'] });
  const watchlist = await Stock.find('symbol = ANY($1)', [user.watchlist], { fields: LIST_FIELDS.split(' '), order: 'symbol' });
  res.json({ watchlist: watchlist.map(({ __v, ...stock }) => pricing.listing(stock)) });
}));

// Changes are single atomic updates, so they cannot collide with a trade on the same account
const changeWatchlist = (change, condition, conflictMessage) => async (userId, symbol) => {
  const [user] = await db.rows(
    `UPDATE users SET watchlist = ${change} WHERE id = $1 AND ${condition} RETURNING watchlist`, [userId, symbol]
  );
  if (!user) {
    throw new HttpError(400, conflictMessage);
  }
  return user.watchlist;
};

// Add to watchlist
router.post('/:symbol', auth, asyncHandler(async (req, res) => {
  const symbol = validate.symbol(req.params.symbol);
  if (!(await Stock.exists('symbol = $1', [symbol]))) {
    throw new HttpError(404, 'Stock not found');
  }
  const add = changeWatchlist('array_append(watchlist, $2)', 'NOT $2 = ANY(watchlist)', 'Stock already in watchlist');
  res.json({ message: 'Added to watchlist', watchlist: await add(req.user.id, symbol) });
}));

// Remove from watchlist
router.delete('/:symbol', auth, asyncHandler(async (req, res) => {
  const symbol = validate.symbol(req.params.symbol);
  const remove = changeWatchlist('array_remove(watchlist, $2)', '$2 = ANY(watchlist)', 'Stock not in watchlist');
  res.json({ message: 'Removed from watchlist', watchlist: await remove(req.user.id, symbol) });
}));

module.exports = router;
