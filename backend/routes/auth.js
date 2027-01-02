const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const router = express.Router();
const User = require('../models/User');
const { generateToken, auth } = require('../middleware/auth');
const { loginLimiter, authLimiter, registerLimiter } = require('../middleware/security');
const { HttpError, asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');
const valuation = require('../services/valuationService');
const ledger = require('../services/ledger');
const { STARTING_BALANCE } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { toCents, fromCents, roundPrice } = require('../utils/money');

const NO_ACCOUNT_HASH = bcrypt.hashSync('no account has this password', 10);

const publicUser = (user) => ({
  id: user._id,
  username: user.username,
  email: user.email,
  role: user.role,
  balance: fromCents(user.cash),
  portfolio: user.portfolio.map(({ symbol, name, quantity, cost }) => (
    { symbol, name, quantity, avgPrice: roundPrice(fromCents(cost) / quantity) }
  )),
  watchlist: user.watchlist,
  resets: user.resets
});

// Register
router.post('/register', registerLimiter(), asyncHandler(async (req, res) => {
  const username = validate.username(req.body.username);
  const email = validate.email(req.body.email);
  const password = validate.newPassword(req.body.password);

  if (await User.table.exists('email = $1 OR username = $2', [email, username])) {
    throw new HttpError(400, 'That username or email is already registered');
  }

  // Hashing is slow, so it is done before joining the queue that all trades wait in
  const hash = await User.hashPassword(password);

  // The account and its starting money are saved together. The account is made inside the
  // transaction: one that had the money added already would get it again on a second attempt.
  const user = await exclusive(() => db.transaction(async () => {
    const added = await User.insert({ username, email, password: hash, moneyDue: true });
    await ledger.grant(added, toCents(STARTING_BALANCE), 'grant');
    return User.save(added);
  }));
  await valuation.todaysBaseline(user._id, STARTING_BALANCE);
  valuation.clearCache();

  res.status(201).json({ token: generateToken(user._id), user: publicUser(user) });
}));

// Login
router.post('/login', loginLimiter(), authLimiter(), asyncHandler(async (req, res) => {
  // Looser than registration so that older accounts can still sign in
  const email = validate.text(req.body.email, 'Email', { max: 254 }).toLowerCase();
  const { password } = req.body;
  if (typeof password !== 'string' || !password) {
    throw new HttpError(400, 'Password is required');
  }

  // PostgreSQL cannot hold a NUL character, so no account has one
  const [user] = email.includes('\0') ? [] : await User.find('email = $1', [email]);
  // An unknown address takes as long to refuse as a wrong password
  const matches = user ? await User.comparePassword(user, password) : await bcrypt.compare(password, NO_ACCOUNT_HASH);
  if (!user || !matches) {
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
