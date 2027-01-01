const Table = require('../db/table');

// Where a player and the market stood when the comparison between them began. `value` is the
// player's total value then.
module.exports = new Table('benchmarks', {
  fields: ['userId', 'since', 'value', 'prices'],
  key: ['userId'],
  types: { value: 'money', prices: 'json' },
  defaults: { since: () => new Date() }
});
