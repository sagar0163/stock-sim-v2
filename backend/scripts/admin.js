require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const Stock = require('../models/Stock');
const User = require('../models/User');

// Changes prices and keeps the day's change figures in step, to whole cents
const scalePrices = (filter, factor) => Stock.updateMany(filter, [
  { $set: { previousPrice: '$price', price: { $max: [0.01, { $round: [{ $multiply: ['$price', factor] }, 2] }] } } },
  { $set: { change: { $round: [{ $subtract: ['$price', '$dayOpen'] }, 2] } } },
  { $set: { changePercent: { $cond: [{ $gt: ['$dayOpen', 0] }, { $round: [{ $multiply: [{ $divide: ['$change', '$dayOpen'] }, 100] }, 2] }, 0] } } }
]);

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
    await Stock.updateMany({}, {
      price: 100,
      previousPrice: 100,
      dayOpen: 100,
      change: 0,
      changePercent: 0,
      priceHistory: []
    });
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
