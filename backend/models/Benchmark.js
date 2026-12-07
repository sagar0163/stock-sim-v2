const mongoose = require('mongoose');

// Where a player and the market stood when the comparison between them began
const benchmarkSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  since: { type: Date, default: Date.now },
  // The player's total value then, in dollars
  value: { type: Number, required: true },
  // A list, not a map: symbols such as BRK.B cannot be used as database keys
  prices: [{ _id: false, symbol: String, price: Number }]
});

module.exports = mongoose.model('Benchmark', benchmarkSchema);
