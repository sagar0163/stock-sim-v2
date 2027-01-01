const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const valuation = require('../services/valuationService');
const { reset } = require('../services/resetService');
const { getAchievements } = require('../services/achievementService');
const { getChallenges } = require('../services/challengeService');
const { STARTING_BALANCE } = require('../config/game');
const { HttpError, asyncHandler } = require('../utils/errors');

router.get('/achievements', auth, asyncHandler(async (req, res) => {
  res.json({ achievements: await getAchievements(req.user.id) });
}));

router.get('/challenges', auth, asyncHandler(async (req, res) => {
  res.json(await getChallenges(req.user.id));
}));

// Start again with the starting cash. Only for players who have lost most of it.
router.post('/reset', auth, asyncHandler(async (req, res) => {
  if (req.body.confirm !== 'RESET') {
    throw new HttpError(400, 'Send confirm: "RESET" to start again');
  }
  await reset(req.user.id);
  valuation.clearCache();

  res.json({ message: 'Your account has been reset', balance: STARTING_BALANCE });
}));

module.exports = router;
