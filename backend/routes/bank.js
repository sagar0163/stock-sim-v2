const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const banks = require('../services/bankService');
const loans = require('../services/loanService');
const valuation = require('../services/valuationService');
const { BANKING } = require('../config/game');
const { asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');
const { toCents } = require('../utils/money');

router.get('/', asyncHandler(async (req, res) => {
  res.json({
    banks: await banks.offers(),
    loanLimits: {
      min: BANKING.minLoan, max: BANKING.maxLoan,
      warnAtPercent: BANKING.warnAt * 100, sellToPercent: BANKING.restoreTo * 100
    }
  });
}));

router.get('/me', auth, asyncHandler(async (req, res) => {
  res.json(await loans.mine(req.user.id));
}));

// Every action answers with what the player now has saved and owes
const action = (work) => [auth, asyncHandler(async (req, res) => {
  await work(req.user.id, req.body, toCents(validate.amount(req.body.amount)));
  valuation.clearCache();
  res.json(await loans.mine(req.user.id));
})];

router.post('/deposit', action((id, body, cents) => loans.deposit(id, validate.text(body.bank, 'bank'), cents)));
router.post('/withdraw', action((id, body, cents) => loans.withdraw(id, validate.text(body.bank, 'bank'), cents)));
router.post('/repay', action((id, body, cents) => loans.repay(id, cents)));
router.post('/borrow', action((id, body, cents) => loans.borrow(id, {
  bank: validate.text(body.bank, 'bank'),
  symbol: validate.symbol(body.symbol),
  quantity: validate.quantity(body.quantity),
  cents
})));

module.exports = router;
