require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const Stock = require('../models/Stock');
const User = require('../models/User');
const pricing = require('../services/pricing');
const { roundMoney } = require('../utils/money');

// Sets new prices, keeping the day's change figures and the market maker's figures in step.
// With `reprice`, the effect of orders on the price is also re-based on the new price.
const setPrices = async (filter, priceFor, { reprice = false, clearHistory = false } = {}) => {
  const stocks = await Stock.find(filter, '-priceHistory').lean();
  if (!stocks.length) return;
  await Stock.bulkWrite(stocks.map((stock) => {
    const price = pricing.priceOf(priceFor(stock));
    const dayOpen = reprice ? price : stock.dayOpen;
    const change = roundMoney(price - dayOpen);
    const k = reprice ? pricing.impactFor(price) : stock.k;
    return {
      updateOne: {
        filter: { _id: stock._id },
        update: {
          price,
          previousPrice: reprice ? price : stock.price,
          dayOpen,
          change,
          changePercent: dayOpen > 0 ? roundMoney((change / dayOpen) * 100) : 0,
          ...(pricing.isListed(stock) && { k, ref: pricing.refFor(price, k, pricing.netSold(stock)) }),
          ...(clearHistory && { priceHistory: [] })
        }
      }
    };
  }));
};

const scalePrices = (filter, factor) => setPrices(filter, (stock) => stock.price * factor);

const commands = {
  'list': async () => {
    const stocks = await Stock.find({}, 'symbol name price changePercent sector');
    console.log('\n📈 Market Status:');
    console.log('='.repeat(60));
    stocks.forEach(s => {
      const change = s.changePercent >= 0 ? '+' : '';
      console.log(`${s.symbol.padEnd(8)} $${s.price.toFixed(2).padEnd(10)} ${change}${s.changePercent}%  ${s.sector}`);
    });
    console.log('='.repeat(60));
  },
  
  'reset': async () => {
    await setPrices({}, () => 100, { reprice: true, clearHistory: true });
    console.log('✅ All stock prices reset to $100');
  },
  
  'crash': async () => {
    await scalePrices({}, 0.8);
    console.log('📉 Market crashed! All prices down 20%');
  },
  
  'boom': async () => {
    await scalePrices({}, 1.2);
    console.log('📈 Market boom! All prices up 20%');
  },
  
  'promote': async (email) => {
    const result = await User.updateOne({ email: email.toLowerCase() }, { role: 'admin' });
    if (result.matchedCount === 0) {
      console.error(`❌ No user with email ${email}`);
      process.exitCode = 1;
      return;
    }
    console.log(`✅ ${email} is now an administrator`);
  },
  
  'sector': async (sector, change) => {
    await scalePrices({ sector }, 1 + change);
    console.log(`✅ ${sector} sector adjusted by ${change * 100}%`);
  }
};

const run = async () => {
  await connectDB();
  
  const cmd = process.argv[2];
  const arg1 = process.argv[3];
  const arg2 = process.argv[4];
  
  if (commands[cmd]) {
    if (cmd === 'sector' && arg1 && arg2) {
      await commands[cmd](arg1, parseFloat(arg2));
    } else if (cmd === 'sector') {
      console.log('Usage: node admin.js sector <sector_name> <change_percent>');
      console.log('Example: node admin.js sector Technology 0.1');
    } else if (cmd === 'promote' && arg1) {
      await commands[cmd](arg1);
    } else if (cmd === 'promote') {
      console.log('Usage: node admin.js promote <email>');
    } else {
      await commands[cmd]();
    }
  } else {
    console.log('Available commands:');
    console.log('  node admin.js list          - Show all stocks');
    console.log('  node admin.js reset         - Reset all prices to $100');
    console.log('  node admin.js crash         - Crash market (-20%)');
    console.log('  node admin.js boom          - Boom market (+20%)');
    console.log('  node admin.js sector <s> <c> - Adjust sector by %');
    console.log('  node admin.js promote <email> - Make a user an administrator');
  }
  
  process.exit();
};

run();
