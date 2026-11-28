// npm run migrate [-- --dry-run]
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');
const Account = require('../models/Account');
const LedgerEntry = require('../models/LedgerEntry');
const Snapshot = require('../models/Snapshot');
const { migrate } = require('../services/migrationService');

const dollars = (amount) => `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2 })}`;

const run = async () => {
  const args = process.argv.slice(2);
  // A mistyped option must not turn a trial run into a real one
  if (args.some((a) => a !== '--dry-run')) throw new Error('The only option is --dry-run');
  const dryRun = args.includes('--dry-run');

  await connectDB();
  await connectDB.assertTransactionsSupported();
  // Collections must exist before the transaction writes to them
  if (!dryRun) await Promise.all([Account, LedgerEntry, Snapshot].map((model) => model.init()));

  const result = await migrate({ dryRun });
  if (!result) {
    console.log('Nothing to convert.');
    return;
  }
  console.log(dryRun ? 'Trial run: nothing was changed. This would convert:' : 'Converted:');
  console.log(`  players:  ${result.players}`);
  console.log(`  stocks:   ${result.stocks}`);
  console.log(`  cash:     ${dollars(result.cash)}`);
  console.log(`  holdings: ${result.holdings}`);
  for (const p of result.paidOut) {
    console.log(`  paid out in cash (no longer listed): ${p.username}, ${p.symbol}, ${dollars(p.amount)}`);
  }
};

run()
  .catch((error) => {
    console.error(`Conversion failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
