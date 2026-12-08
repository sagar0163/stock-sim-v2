const mongoose = require('mongoose');

// An order that waits for a price. Immediate orders are not stored here.
const orderSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  symbol: { type: String, required: true },
  name: { type: String, required: true },
  side: { type: String, enum: ['buy', 'sell'], required: true },
  // limit: only at this price or better. stop: sell at whatever is offered once the price falls this far.
  type: { type: String, enum: ['limit', 'stop'], required: true },
  quantity: { type: Number, required: true, min: 0.001 },
  // Dollars per share
  price: { type: Number, required: true },
  status: { type: String, enum: ['open', 'filled', 'cancelled', 'failed'], default: 'open' },
  // Why a failed order could not be carried out
  reason: String,
  // The average price per share it traded at, before the fee
  filledPrice: Number,
  createdAt: { type: Date, default: Date.now },
  closedAt: Date
});

orderSchema.index({ status: 1, createdAt: 1 });
orderSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('Order', orderSchema);
