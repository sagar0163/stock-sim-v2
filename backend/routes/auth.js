const express = require('express');
const router = express.Router();
const User = require('../models/User');
const { generateToken, auth } = require('../middleware/auth');
const { authLimiter } = require('../middleware/security');
const { HttpError, asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');
const valuation = require('../services/valuationService');

const publicUser = (user) => ({
  id: user._id,
  username: user.username,
  email: user.email,
  role: user.role,
  balance: user.balance,
  portfolio: user.portfolio,
  watchlist: user.watchlist,
  resets: user.resets
});

// Register
router.post('/register', authLimiter(), asyncHandler(async (req, res) => {
  const username = validate.username(req.body.username);
  const email = validate.email(req.body.email);
  const password = validate.newPassword(req.body.password);

  if (await User.exists({ $or: [{ email }, { username }] })) {
    throw new HttpError(400, 'That username or email is already registered');
  }

  const user = await User.create({ username, email, password });
  await valuation.todaysBaseline(user._id, user.balance);
  valuation.clearCache();

  res.status(201).json({ token: generateToken(user._id), user: publicUser(user) });
}));

// Login
router.post('/login', authLimiter(), asyncHandler(async (req, res) => {
  // Looser than registration so that older accounts can still sign in
  const email = validate.text(req.body.email, 'Email', { max: 254 }).toLowerCase();
  const { password } = req.body;
  if (typeof password !== 'string' || !password) {
    throw new HttpError(400, 'Password is required');
  }

  const user = await User.findOne({ email });
  if (!user || !(await user.comparePassword(password))) {
    throw new HttpError(400, 'Invalid credentials');
  }

  res.json({ token: generateToken(user._id), user: publicUser(user) });
}));

// Get current user
router.get('/me', auth, asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id);
  res.json(publicUser(user));
}));

module.exports = router;
