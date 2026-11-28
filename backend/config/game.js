// Virtual cash every new player starts with; P&L is measured against it.
const STARTING_BALANCE = 100000;

// Allowed stock sectors: the app's original names plus the remaining GICS sectors.
const SECTORS = [
  'Technology', 'Finance', 'Healthcare', 'Energy', 'Retail', 'Automotive', 'Entertainment', 'Telecom',
  'Industrials', 'Materials', 'Utilities', 'Real Estate',
  'Consumer Discretionary', 'Consumer Staples', 'Communication Services'
];

// GICS names that mean the same as an existing sector.
const SECTOR_ALIASES = {
  'Information Technology': 'Technology',
  'Financials': 'Finance',
  'Health Care': 'Healthcare'
};

const normalizeSector = (sector) => SECTOR_ALIASES[sector] || sector;

module.exports = { STARTING_BALANCE, SECTORS, normalizeSector };
