const mongoose = require('mongoose');
const User = require('../models/User');
const Transaction = require('../models/Transaction');

// A trade the rules do not allow, such as buying without enough cash
class TradeError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'TradeError';
    this.status = status;
  }
}

// Saves the player's cash and holdings together with the transaction record, or neither.
// `apply(user)` changes the user and returns the fields of the transaction record.
// MongoDB runs the callback again after a write conflict, so it must only change
// the documents it is given: no responses, events or other side effects.
const executeTrade = async (userId, apply) => {
  let result;

  await mongoose.connection.transaction(async (session) => {
    const user = await User.findById(userId).session(session);
    if (!user) {
      throw new TradeError('User not found', 404);
    }

    const record = apply(user);
    const transaction = new Transaction({
      ...record,
      userId: user._id,
      balanceAfter: user.balance
    });

    await user.save({ session });
    await transaction.save({ session });

    result = { transaction, balance: user.balance };
  });

  return result;
};

module.exports = { executeTrade, TradeError };
