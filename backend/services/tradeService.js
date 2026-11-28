const mongoose = require('mongoose');
const User = require('../models/User');
const Transaction = require('../models/Transaction');
const { HttpError } = require('../utils/errors');
const { roundMoney } = require('../utils/money');

// Applies a buy to the user and returns the transaction record
const applyBuy = (user, stock, quantity) => {
  const total = roundMoney(stock.price * quantity);
  if (user.balance < total) {
    throw new HttpError(400, 'Insufficient funds');
  }
  user.balance = roundMoney(user.balance - total);

  const holding = user.portfolio.find((p) => p.symbol === stock.symbol);
  if (holding) {
    const shares = holding.quantity + quantity;
    holding.avgPrice = (holding.avgPrice * holding.quantity + total) / shares;
    holding.quantity = shares;
  } else {
    user.portfolio.push({ symbol: stock.symbol, name: stock.name, quantity, avgPrice: stock.price });
  }
  return { type: 'buy', total };
};

const applySell = (user, stock, quantity) => {
  const holding = user.portfolio.find((p) => p.symbol === stock.symbol);
  if (!holding || holding.quantity < quantity) {
    throw new HttpError(400, 'Insufficient shares');
  }
  const total = roundMoney(stock.price * quantity);
  const realizedPnl = roundMoney(total - holding.avgPrice * quantity);
  user.balance = roundMoney(user.balance + total);

  holding.quantity -= quantity;
  if (holding.quantity === 0) {
    user.portfolio = user.portfolio.filter((p) => p.symbol !== stock.symbol);
  }
  return { type: 'sell', total, realizedPnl };
};

const replay = (transaction, order) => {
  if (transaction.symbol !== order.stock.symbol || transaction.type !== order.side || transaction.quantity !== order.quantity) {
    throw new HttpError(409, 'This request id was already used for a different order');
  }
  return { transaction, balance: transaction.balanceAfter, replayed: true };
};

// Saves the player's cash and holdings together with the transaction record, or neither.
// MongoDB runs the callback again after a write conflict, so it only changes
// documents it loads itself: no responses, events or other side effects.
const executeTrade = async (userId, order) => {
  const { stock, side, quantity, requestId } = order;
  const apply = side === 'buy' ? applyBuy : applySell;
  let result;

  const attempt = () => mongoose.connection.transaction(async (session) => {
    if (requestId) {
      const earlier = await Transaction.findOne({ userId, requestId }).session(session);
      if (earlier) {
        result = replay(earlier, order);
        return;
      }
    }

    const user = await User.findById(userId).session(session);
    if (!user) {
      throw new HttpError(404, 'User not found');
    }

    const record = apply(user, stock, quantity);
    const transaction = new Transaction({
      ...record,
      requestId,
      userId: user._id,
      symbol: stock.symbol,
      name: stock.name,
      quantity,
      price: stock.price,
      balanceAfter: user.balance
    });

    await user.save({ session });
    await transaction.save({ session });

    result = { transaction, balance: user.balance, replayed: false };
  });

  try {
    await attempt();
  } catch (error) {
    // Two copies of one request arrived together and the other one won
    if (error.code !== 11000 || !requestId) throw error;
    await attempt();
  }

  return result;
};

module.exports = { executeTrade };
