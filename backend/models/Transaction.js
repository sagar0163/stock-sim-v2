const mongoose = require('mongoose');

const transactionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  symbol: {
    type: String,
    required: true,
    uppercase: true
  },
  name: {
    type: String,
    required: true
  },
  type: {
    type: String,
    required: true,
    enum: ['buy', 'sell', 'writeoff', 'dividend', 'short', 'cover']
  },
  quantity: {
    type: Number,
    required: true,
    min: 0.001
  },
  // The average price per share, before the fee
  price: {
    type: Number,
    required: true
  },
  fee: {
    type: Number,
    default: 0
  },
  // What was paid or received, including the fee
  total: {
    type: Number,
    required: true
  },
  balanceAfter: {
    type: Number,
    required: true
  },
  // Profit or loss against the average purchase price, on sales
  realizedPnl: {
    type: Number
  },
  // Why the player bought, if they said
  reason: {
    type: String
  },
  // Chosen by the client so that a repeated request cannot trade twice
  requestId: {
    type: String
  },
  timestamp: {
    type: Date,
    default: Date.now
  }
});

// Index for queries
transactionSchema.index({ userId: 1, timestamp: -1 });
transactionSchema.index({ userId: 1, symbol: 1 });
transactionSchema.index(
  { userId: 1, requestId: 1 },
  { unique: true, partialFilterExpression: { requestId: { $type: 'string' } } }
);

module.exports = mongoose.model('Transaction', transactionSchema);
