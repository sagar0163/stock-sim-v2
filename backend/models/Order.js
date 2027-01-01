const Table = require('../db/table');

// An order that waits for a price. Immediate orders are not stored here. limit: only at this
// price or better. stop: sell at whatever is offered once the price falls this far. `price` is
// dollars a share; `filledPrice` is the average it traded at, before the fee.
module.exports = new Table('orders', {
  fields: ['_id', 'userId', 'symbol', 'name', 'side', 'type', 'quantity', 'price', 'status', 'reason',
    'filledPrice', 'createdAt', 'closedAt'],
  defaults: { status: 'open', createdAt: () => new Date() }
});
