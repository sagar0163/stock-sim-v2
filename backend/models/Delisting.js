const Table = require('../db/table');

// A company that has left the market, and why. Its symbol is not used again.
module.exports = new Table('delistings', {
  fields: ['_id', 'symbol', 'name', 'sector', 'reason', 'lastPrice', 'holders', 'sharesWrittenOff', 'at'],
  defaults: { at: () => new Date() }
});
