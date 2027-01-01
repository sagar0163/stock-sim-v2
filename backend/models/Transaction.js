const Table = require('../db/table');

// A player's history. `price` is the average price a share before the fee; `total` is what was
// paid or received including it; `realizedPnl` is the profit or loss against the average
// purchase price, on sales. `requestId` is chosen by the client so that a repeated request
// cannot trade twice. Amounts are dollars here and whole cents in the database.
module.exports = new Table('transactions', {
  fields: ['_id', 'userId', 'symbol', 'name', 'type', 'quantity', 'price', 'fee', 'total', 'balanceAfter',
    'realizedPnl', 'reason', 'requestId', 'timestamp'],
  types: { fee: 'money', total: 'money', balanceAfter: 'money', realizedPnl: 'money' },
  defaults: { fee: 0, timestamp: () => new Date() },
  fixed: { __v: 0 }
});
