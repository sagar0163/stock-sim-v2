// Limit and stop-loss orders: stored until the price reaches them
const Order = require('../models/Order');
const Stock = require('../models/Stock');
const User = require('../models/User');
const valuation = require('./valuationService');
const { executeTrade } = require('./tradeService');
const { HttpError } = require('../utils/errors');
const { roundMoney, toCents } = require('../utils/money');
const { roundShares } = require('../utils/shares');

const MAX_OPEN = 20;

// Has the shown price reached the order's price?
const reached = ({ type, side, price }, market) => {
  if (type === 'stop') return market <= price;
  return side === 'buy' ? market <= price : market >= price;
};

// A limit also covers the spread and the order's own effect on the price: the average
// paid or received for each share must be no worse than the limit
const acceptable = (order) => (terms) => {
  if (order.type === 'stop') return true;
  const limit = Math.round(toCents(order.price) * order.quantity);
  return order.side === 'buy' ? terms.gross <= limit : terms.gross >= limit;
};

const place = async (userId, { symbol, side, type, quantity, price }) => {
  const [stock, user, open] = await Promise.all([
    Stock.findOne({ symbol }, 'symbol name price').lean(),
    User.findById(userId, 'portfolio cash loan').lean(),
    Order.countDocuments({ userId, status: 'open' })
  ]);
  if (!stock) throw new HttpError(404, 'Stock not found');
  if (open >= MAX_OPEN) throw new HttpError(400, `You can have at most ${MAX_OPEN} waiting orders`);
  if (type === 'stop' && side !== 'sell') throw new HttpError(400, 'A stop-loss order can only sell');
  if (side === 'sell') {
    const pledged = user.loan?.symbol === symbol ? user.loan.quantity : 0;
    const held = roundShares((user.portfolio.find((p) => p.symbol === symbol)?.quantity || 0) - pledged);
    if (!(held >= quantity)) throw new HttpError(400, 'Insufficient shares');
    // Shares already promised to other waiting sell orders cannot be promised twice
    const promised = (await Order.find({ userId, symbol, side: 'sell', status: 'open' }, 'quantity').lean())
      .reduce((sum, o) => sum + o.quantity, 0);
    if (promised + quantity > held + 1e-9) {
      throw new HttpError(400, `Your other waiting orders already cover ${promised} of your ${held} shares`);
    }
  }
  if (side === 'buy' && toCents(price) * quantity > user.cash) {
    throw new HttpError(400, `You need $${((toCents(price) * quantity) / 100).toFixed(2)} to buy this at your limit, and you have $${(user.cash / 100).toFixed(2)}`);
  }
  if (type === 'stop' && price >= stock.price) {
    throw new HttpError(400, 'A stop-loss price must be below the present price');
  }
  return Order.create({ userId, symbol, name: stock.name, side, type, quantity, price });
};

const cancel = async (userId, id) => {
  const order = await Order.findOneAndUpdate(
    { _id: id, userId, status: 'open' },
    { status: 'cancelled', closedAt: new Date() },
    { returnDocument: 'after' }
  ).lean();
  if (!order) throw new HttpError(404, 'No waiting order with that id');
  return order;
};

// Thrown to abandon a trade whose order was cancelled while it was being made
const GONE = new Error('Order is no longer open');

const fill = async (order) => {
  try {
    await executeTrade(order.userId, {
      symbol: order.symbol,
      side: order.side,
      quantity: order.quantity,
      accept: acceptable(order),
      // Closed in the same database transaction as the trade, so it cannot happen twice
      onFill: async (session, transaction) => {
        const result = await Order.updateOne(
          { _id: order._id, status: 'open' },
          { status: 'filled', filledPrice: transaction.price, closedAt: new Date() },
          { session }
        );
        if (!result.matchedCount) throw GONE;
      }
    });
    return true;
  } catch (error) {
    // A stopped price or stopped market passes, so the order keeps waiting. Anything the
    // player lacks (cash, shares, room under the limit) ends it.
    if (error.status === 400 || error.status === 404) {
      await Order.updateOne(
        { _id: order._id, status: 'open' },
        { status: 'failed', reason: error.message, closedAt: new Date() }
      );
    } else if (error !== GONE && error.status !== 409 && error.status !== 503) {
      console.error(`Error filling order ${order._id}:`, error);
    }
    return false;
  }
};

// Carries out every waiting order whose price has been reached, oldest first
const run = async () => {
  const open = await Order.find({ status: 'open' }).sort({ createdAt: 1 }).lean();
  if (!open.length) return 0;
  const stocks = await Stock.find({ symbol: { $in: open.map((o) => o.symbol) } }, 'symbol price').lean();
  const prices = new Map(stocks.map((s) => [s.symbol, roundMoney(s.price)]));

  let filled = 0;
  for (const order of open) {
    if (prices.has(order.symbol) && !reached(order, prices.get(order.symbol))) continue;
    if (!await fill(order)) continue;
    filled += 1;
    // This trade moved the price, which later orders must see
    const stock = await Stock.findOne({ symbol: order.symbol }, 'price').lean();
    prices.set(order.symbol, stock.price);
  }
  if (filled) valuation.clearCache();
  return filled;
};

module.exports = { place, cancel, run };
