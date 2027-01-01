const Table = require('../db/table');

// The central bank's published rules. Its money is the 'bank' account. `rate` is the policy
// rate, in percent a year.
module.exports = new Table('central_bank', { fields: ['_id', 'rate', 'history'], types: { history: 'json' } });
