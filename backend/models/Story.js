const mongoose = require('mongoose');

// A story being told over several days. How it ends is chosen when it starts and kept here,
// on the server only: nothing may send a story to the browser.
const storySchema = new mongoose.Schema({
  template: { type: String, required: true },
  // What each sector stands to gain (or lose) if the story comes true, as a multiple of its size
  targets: [{ _id: false, sector: String, symbol: String, weight: Number }],
  // Set for a story about one bank
  bank: String,
  name: String,
  outcome: { type: String, required: true },
  signal: { type: String, enum: ['strong', 'weak'], required: true },
  // How many beats have been published
  step: { type: Number, default: 0 },
  nextAt: { type: Date, required: true },
  done: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now }
});

storySchema.index({ done: 1, nextAt: 1 });

module.exports = mongoose.model('Story', storySchema);
