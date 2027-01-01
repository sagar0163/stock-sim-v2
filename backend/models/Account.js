const Table = require('../db/table');

// The game's own accounts. 'supply' is negative and only changes when money is created, so
// its size is all the money there is. 'bank' is the central bank's vault and can never be
// negative. 'treasury' only issues shares. Shares held by these accounts are recorded on each Stock.
// `fees` are those the bank has taken back, in cents.
module.exports = new Table('accounts', { fields: ['_id', 'cents', 'fees'], defaults: { cents: 0, fees: 0 } });
