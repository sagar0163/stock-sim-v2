const mongoose = require('mongoose');

// The level of the average of all companies, and the prices it was last worked out from
const marketIndexSchema = new mongoose.Schema({
  _id: String,
  level: { type: Number, required: true },
  prices: [{ _id: false, symbol: String, price: Number }]
}, { versionKey: false });

module.exports = mongoose.model('MarketIndex', marketIndexSchema);
