const mongoose = require('mongoose');

// A player's total value at the start of a day, for the daily and weekly tables
const snapshotSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  date: { type: String, required: true },
  value: { type: Number, required: true }
});

snapshotSchema.index({ userId: 1, date: 1 }, { unique: true });
snapshotSchema.index({ date: 1 });

module.exports = mongoose.model('Snapshot', snapshotSchema);
