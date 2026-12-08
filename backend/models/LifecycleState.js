const mongoose = require('mongoose');

// Remembers the last day the market's listings and failures were looked at, so that
// restarting the server does not run the day again
const lifecycleStateSchema = new mongoose.Schema({
  _id: { type: String, default: 'state' },
  day: { type: String, default: '' }
}, { versionKey: false });

module.exports = mongoose.model('LifecycleState', lifecycleStateSchema);
