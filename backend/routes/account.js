const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const Snapshot = require('../models/Snapshot');
const { auth } = require('../middleware/auth');
const valuation = require('../services/valuationService');
const { getAchievements } = require('../services/achievementService');
const { STARTING_BALANCE, RESET_THRESHOLD } = require('../config/game');
const { HttpError, asyncHandler } = require('../utils/errors');

router.get('/achievements', auth, asyncHandler(async (req, res) => {
  res.json({ achievements: await getAchievements(req.user.id) });
}));

// Start again with the starting cash. Only for players who have lost most of it.
router.post('/reset', auth, asyncHandler(async (req, res) => {
  if (req.body.confirm !== 'RESET') {
    throw new HttpError(400, 'Send confirm: "RESET" to start again');
  }
  const prices = await valuation.loadPrices();

  await mongoose.connection.transaction(async (session) => {
    const user = await User.findById(req.user.id).session(session);
    if (valuation.totalValue(user, prices) >= RESET_THRESHOLD) {
      throw new HttpError(403, `You can start again once your total value is below $${RESET_THRESHOLD.toLocaleString('en-US')}`);
    }
    user.balance = STARTING_BALANCE;
    user.portfolio = [];
    user.resets += 1;
    await user.save({ session });
    await Transaction.deleteMany({ userId: user._id }, { session });
    await Snapshot.deleteMany({ userId: user._id }, { session });
    await Snapshot.create([{ userId: user._id, date: valuation.dayKey(), value: STARTING_BALANCE }], { session });
  });
  valuation.clearCache();

  res.json({ message: 'Your account has been reset', balance: STARTING_BALANCE });
}));

module.exports = router;
