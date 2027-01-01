const Table = require('../db/table');

// A story being told over several days. How it ends is chosen when it starts and kept here,
// on the server only: nothing may send a story to the browser. `targets` is what each sector
// stands to gain (or lose) if the story comes true, as a multiple of its size.
module.exports = new Table('stories', {
  fields: ['_id', 'template', 'targets', 'bank', 'name', 'outcome', 'signal', 'step', 'nextAt', 'done', 'createdAt'],
  types: { targets: 'json' },
  defaults: { step: 0, done: false, createdAt: () => new Date() },
  order: 'id'
});
