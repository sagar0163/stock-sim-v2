const mongoose = require('mongoose');

// The price multiplier when the day began. The price may not move far from it in one day, so
// that one large order cannot swing it.
const rechargeStateSchema = new mongoose.Schema({
  _id: { type: String, default: 'state' },
  day: { type: String, required: true },
  openFactor: { type: Number, required: true }
}, { versionKey: false });

module.exports = mongoose.model('RechargeState', rechargeStateSchema);
