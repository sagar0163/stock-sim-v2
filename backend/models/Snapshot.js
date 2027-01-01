const Table = require('../db/table');

// A player's total value at the start of a day, for the daily and weekly tables
module.exports = new Table('snapshots', {
  fields: ['userId', 'date', 'value'],
  key: ['userId', 'date'],
  types: { value: 'money' }
});
