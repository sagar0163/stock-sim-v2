const Table = require('../db/table');

// The yearly rate the money supply grows at, who set it and from what source, and the last
// day money was issued for it. The rate follows India's real GDP growth, which is published
// quarterly, so an administrator enters each new figure.
module.exports = new Table('growth_state', {
  fields: ['_id', 'ratePercent', 'source', 'setAt', 'lastIssuedDay'],
  defaults: { setAt: () => new Date() }
});
