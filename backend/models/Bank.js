const Table = require('../db/table');

// A commercial bank. Its money is the ledger account 'lender:<id>', and its shares are the
// stock with the same `symbol`. The margins are how far its deposit rate is below, and its
// loan rate above, the policy rate; `lendsUpTo` is the most it lends, as a share of the value
// of the shares pledged; `owed` is what it has borrowed from the central bank, in cents.
module.exports = new Table('banks', {
  fields: ['_id', 'name', 'symbol', 'style', 'depositMargin', 'loanMargin', 'lendsUpTo', 'openedAt', 'failedAt',
    'owed', 'owedDay', 'repricedDay'],
  defaults: { openedAt: () => new Date(), owed: 0 },
  order: 'seq'
});
