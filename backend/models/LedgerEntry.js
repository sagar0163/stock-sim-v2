const Table = require('../db/table');

// One movement of money or shares. Entries are only ever added, and each one balances:
// its cents add up to zero, and so do the shares of every symbol. A posting's account is
// 'bank', 'supply', 'treasury' (shares only), 'maker', 'lender:<bank>' or a player's id.
module.exports = new Table('ledger_entries', {
  fields: ['_id', 'kind', 'postings', 'userId', 'requestId', 'createdAt'],
  types: { postings: 'json' },
  defaults: { createdAt: () => new Date() },
  order: 'id'
});
