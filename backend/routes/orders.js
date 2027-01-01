const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const orders = require('../services/orderService');
const { auth } = require('../middleware/auth');
const { asyncHandler } = require('../utils/errors');
const validate = require('../utils/validate');
const { roundMoney } = require('../utils/money');

const dollarPrice = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0.01 || value > 1e7) {
    validate.fail('price must be an amount in dollars');
  }
  return roundMoney(value);
};

// Waiting orders, and the latest ones that have finished
router.get('/', auth, asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const fields = [...Order.columns.keys()].filter((f) => f !== 'userId');
  const [open, closed] = await Promise.all([
    Order.find("user_id = $1 AND status = 'open'", [userId], { fields, order: 'created_at DESC, id DESC' }),
    Order.find("user_id = $1 AND status <> 'open'", [userId], { fields, order: 'closed_at DESC NULLS LAST, id DESC', tail: 'LIMIT 10' })
  ]);
  res.json({ open, closed });
}));

router.post('/', auth, asyncHandler(async (req, res) => {
  const order = await orders.place(req.user.id, {
    symbol: validate.symbol(req.body.symbol),
    side: validate.oneOf(req.body.side, 'side', ['buy', 'sell'], 'buy'),
    type: validate.oneOf(req.body.type, 'type', ['limit', 'stop'], 'limit'),
    quantity: validate.quantity(req.body.quantity),
    price: dollarPrice(req.body.price)
  });
  res.status(201).json({ message: 'Order placed', id: order._id });
}));

router.delete('/:id', auth, asyncHandler(async (req, res) => {
  await orders.cancel(req.user.id, validate.objectId(req.params.id));
  res.json({ message: 'Order cancelled' });
}));

module.exports = router;
