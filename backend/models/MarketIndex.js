const Table = require('../db/table');

// The level of the average of all companies, and the prices it was last worked out from
module.exports = new Table('market_index', { fields: ['_id', 'level', 'prices'], types: { prices: 'json' } });
