const express = require('express');
const router = express.Router();
const { auth } = require('../middleware/auth');
const recharge = require('../services/rechargeService');
const provider = require('../services/paymentProvider');
const Recharge = require('../models/Recharge');
const { HttpError, asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');

const shown = (r) => ({
  id: String(r._id),
  status: r.status,
  gameDollars: r.gameCents / 100,
  price: r.realCents / 100,
  currency: r.currency,
  paymentId: r.paymentId,
  expiresAt: r.expiresAt,
  paidAt: r.paidAt || null,
  createdAt: r.createdAt
});

// Whether the shop is open and what a $100 costs now
router.get('/', asyncHandler(async (req, res) => {
  res.json(await recharge.status());
}));

// What an order costs, and what the price will be after it
router.get('/quote', asyncHandler(async (req, res) => {
  const amount = req.query.amount === undefined ? undefined : Number(req.query.amount);
  const { gameCents, realCents, factor, factorBefore, factorAfter, ...terms } = await recharge.quote(amount);
  res.json(terms);
}));

// The player's own purchases
router.get('/mine', auth, asyncHandler(async (req, res) => {
  res.json((await recharge.mine(req.user.id)).map(shown));
}));

// Start a purchase. Game dollars arrive only once the payment is confirmed.
router.post('/', auth, asyncHandler(async (req, res) => {
  res.status(201).json(shown(await recharge.create(req.user.id, req.body.amount)));
}));

// The provider tells us how a payment went. The body is signed with a secret we share.
router.post('/webhook', asyncHandler(async (req, res) => {
  provider.verifyWebhook(req.rawBody, req.get('X-Signature'));
  const paymentId = validate.text(req.body.paymentId, 'paymentId', { max: 100 });
  const result = await recharge.settle(paymentId, req.body.status);
  res.json({ status: result.status });
}));

// Pretend to pay, for trying the shop out. Not available in production.
router.post('/:id/test-pay', auth, asyncHandler(async (req, res) => {
  if (!provider.canSimulate()) throw new HttpError(404, 'Not found');
  const order = await Recharge.findOne('id = $1 AND user_id = $2', [validate.objectId(req.params.id), req.user.id]);
  if (!order) throw new HttpError(404, 'Purchase not found');
  res.json(shown(await recharge.settle(order.paymentId, 'succeeded')));
}));

module.exports = router;
