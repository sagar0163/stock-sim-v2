const Table = require('../db/table');

// Remembers the last day the market's listings and failures were looked at, so that
// restarting the server does not run the day again
module.exports = new Table('lifecycle_state', { fields: ['_id', 'day'] });
