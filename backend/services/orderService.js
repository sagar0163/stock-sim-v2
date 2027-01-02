// Limit and stop-loss orders: stored until the price reaches them
const Order = require('../models/Order');
const Stock = require('../models/Stock');
const User = require('../models/User');
const { executeTrade } = require('./tradeService');
const pricing = require('./pricing');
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
    Stock.findOne('symbol = $1', [symbol], { fields: ['symbol', 'name', 'price'] }),
    User.findById(userId),
    Order.count("user_id = $1 AND status = 'open'", [userId])
  ]);
  if (!stock) throw new HttpError(404, 'Stock not found');
  if (open >= MAX_OPEN) throw new HttpError(400, `You can have at most ${MAX_OPEN} waiting orders`);
  if (type === 'stop' && side !== 'sell') throw new HttpError(400, 'A stop-loss order can only sell');
  if (side === 'sell') {
    const pledged = user.loan?.symbol === symbol ? user.loan.quantity : 0;
    const held = roundShares((user.portfolio.find((p) => p.symbol === symbol)?.quantity || 0) - pledged);
    if (!(held >= quantity)) throw new HttpError(400, 'Insufficient shares');
    // Shares already promised to other waiting sell orders cannot be promised twice
    const promised = (await Order.find("user_id = $1 AND symbol = $2 AND side = 'sell' AND status = 'open'", [userId, symbol]))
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
  return Order.insert({ userId, symbol, name: stock.name, side, type, quantity, price });
};

const cancel = async (userId, id) => {
  const [order] = await Order.update(
    "id = $1 AND user_id = $2 AND status = 'open'", [String(id).toLowerCase(), String(userId)],
    { status: 'cancelled', closedAt: new Date() }
  );
  if (!order) throw new HttpError(404, 'No waiting order with that id');
  return order;
};

// Thrown to abandon a trade whose order was cancelled while it was being made
const GONE = new Error('Order is no longer open');

const WAITING = "id = $1 AND status = 'open'";

const fill = async (order) => {
  try {
    await executeTrade(order.userId, {
      symbol: order.symbol,
      side: order.side,
      quantity: order.quantity,
      accept: acceptable(order),
      // Closed in the same database transaction as the trade, so it cannot happen twice
      onFill: async (transaction) => {
        const filled = await Order.update(WAITING, [order._id],
          { status: 'filled', filledPrice: transaction.price, closedAt: new Date() });
        if (!filled.length) throw GONE;
      }
    });
    return true;
  } catch (error) {
    // A stopped price or stopped market passes, so the order keeps waiting. Anything the
    // player lacks (cash, shares, room under the limit) ends it.
    if (error.status === 400 || error.status === 404) {
      await Order.update(WAITING, [order._id], { status: 'failed', reason: error.message, closedAt: new Date() });
    } else if (error !== GONE && error.status !== 409 && error.status !== 503) {
      console.error(`Error filling order ${order._id}:`, error);
    }
    return false;
  }
};

// Carries out every waiting order whose price has been reached, oldest first
const run = async () => {
  const open = await Order.find("status = 'open'", [], { order: 'created_at, id' });
  if (!open.length) return 0;
  const fields = ['symbol', 'price', 'ref', 'k', 'issued', 'makerShares'];
  const stocks = await Stock.find('symbol = ANY($1)', [open.map((o) => o.symbol)], { fields });
  const bySymbol = new Map(stocks.map((s) => [s.symbol, s]));

  let filled = 0;
  for (const order of open) {
    const shown = bySymbol.get(order.symbol);
    if (shown && !reached(order, roundMoney(shown.price))) continue;
    // A limit the shown price has reached, but the spread and the order's own effect have not,
    // would be refused: seen here without opening a trade for it on every tick
    if (shown && !pricing.isLive() && !acceptable(order)(pricing.quote(shown, order.side, order.quantity))) continue;
    if (!await fill(order)) continue;
    filled += 1;
    // This trade moved the price, which later orders must see
    bySymbol.set(order.symbol, await Stock.findOne('symbol = $1', [order.symbol], { fields }));
  }
  return filled;
};

module.exports = { place, cancel, run };
