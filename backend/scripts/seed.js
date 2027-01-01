require('dotenv').config();
const db = require('../db');
const Stock = require('../models/Stock');
const LedgerEntry = require('../models/LedgerEntry');
const economy = require('../services/economyService');
const { normalizeSector } = require('../config/game');
const fs = require('fs');
const path = require('path');

const seedDB = async () => {
  try {
    await db.connect();

    // Replacing the companies would leave players holding shares that no longer exist
    if (await LedgerEntry.exists()) {
      throw new Error('The market is already open, so its stocks cannot be replaced. To start over, drop the database first.');
    }
    if (await economy.needsMigration()) {
      throw new Error('Existing accounts need converting first. Run "npm run migrate".');
    }
    
    // Use the fetched S&P 500 list if present, otherwise the bundled default stocks
    const sp500Path = path.join(__dirname, '../data/sp500.json');
    const defaultPath = path.join(__dirname, '../seed-data/default-stocks.json');
    const sourcePath = fs.existsSync(sp500Path) ? sp500Path : defaultPath;
    const STOCKS = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
    console.log(`Loading stocks from ${path.relative(process.cwd(), sourcePath)}`);

    // Add new stocks with initial history
    const stocksWithHistory = STOCKS.map(s => {
      // Default starting price to 100 if unknown, else use what's there
      const basePrice = s.price || 100;
      return {
        symbol: s.symbol,
        name: s.name,
        sector: normalizeSector(s.sector),
        marketCap: s.marketCap || 'Unknown',
        description: s.description || s.name,
        price: basePrice,
        previousPrice: basePrice,
        dayOpen: basePrice,
        dayDate: new Date().toISOString().slice(0, 10),
        priceHistory: Array.from({ length: 20 }, (_, i) => ({
          // A short gentle path that ends at the starting price
          price: Math.round(basePrice * (1 + (Math.random() - 0.5) * 0.004) * 100) / 100,
          timestamp: new Date(Date.now() - (20 - i) * 60000)
        }))
      };
    });

    // Validate everything first so that bad data never leaves the market empty
    stocksWithHistory.forEach(s => Stock.check(s));

    await db.transaction(async () => {
      await Stock.delete();
      for (const stock of stocksWithHistory) await Stock.insert(stock);
    });
    console.log('🗑️  Replaced existing stocks');
    console.log(`✅ Successfully seeded ${STOCKS.length} stocks!`);
    await economy.open();
    console.log('🏦 Market opened');
    await db.disconnect();
    process.exit(0);
  } catch (error) {
    console.error('❌ Error seeding database:', error.message);
    process.exit(1);
  }
};

seedDB();
