const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Stock = require('../models/Stock');
const { auth } = require('../middleware/auth');
const { LIST_FIELDS } = require('../services/marketSimulator');
const pricing = require('../services/pricing');
const { HttpError, asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');

// Get user's watchlist
router.get('/', auth, asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id, 'watchlist').lean();
  const watchlist = await Stock.find({ symbol: { $in: user.watchlist } }, LIST_FIELDS).sort({ symbol: 1 }).lean();
  res.json({ watchlist: watchlist.map(pricing.listing) });
}));

// Changes are single atomic updates, so they cannot collide with a trade on the same account
const changeWatchlist = (filter, update, conflictMessage) => async (userId) => {
  const user = await User.findOneAndUpdate({ _id: userId, ...filter }, update, { returnDocument: 'after', projection: 'watchlist' });
  if (!user) {
    throw new HttpError(400, conflictMessage);
  }
  return user.watchlist;
};

// Add to watchlist
router.post('/:symbol', auth, asyncHandler(async (req, res) => {
  const symbol = validate.symbol(req.params.symbol);
  if (!(await Stock.exists({ symbol }))) {
    throw new HttpError(404, 'Stock not found');
  }
  const add = changeWatchlist({ watchlist: { $ne: symbol } }, { $push: { watchlist: symbol } }, 'Stock already in watchlist');
  res.json({ message: 'Added to watchlist', watchlist: await add(req.user.id) });
}));

// Remove from watchlist
router.delete('/:symbol', auth, asyncHandler(async (req, res) => {
  const symbol = validate.symbol(req.params.symbol);
  const remove = changeWatchlist({ watchlist: symbol }, { $pull: { watchlist: symbol } }, 'Stock not in watchlist');
  res.json({ message: 'Removed from watchlist', watchlist: await remove(req.user.id) });
}));

module.exports = router;
