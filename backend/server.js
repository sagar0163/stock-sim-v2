require('dotenv').config();

if (!process.env.JWT_SECRET) {
  console.error("FATAL ERROR: process.env.JWT_SECRET is not defined.");
  process.exit(1);
}

// These values were committed to the public repository, so anyone can forge tokens with them.
if (['stockgame_secret_key_2024', 'stockgame_super_secret_key_2024'].includes(process.env.JWT_SECRET)) {
  console.error("FATAL ERROR: JWT_SECRET is a publicly known value. Generate a new one.");
  process.exit(1);
}

const http = require('http');
const mongoose = require('mongoose');
const { Server } = require('socket.io');
const createApp = require('./app');
const connectDB = require('./config/db');
const { allowedOrigins } = require('./middleware/security');
const Stock = require('./models/Stock');
const Transaction = require('./models/Transaction');
const Snapshot = require('./models/Snapshot');
const marketSimulator = require('./services/marketSimulator');
const history = require('./services/historyService');
const DailyBar = require('./models/DailyBar');
const Account = require('./models/Account');
const LedgerEntry = require('./models/LedgerEntry');
const economy = require('./services/economyService');
const banks = require('./services/bankService');
const { ECONOMY } = require('./config/game');
const { recordSnapshots } = require('./services/valuationService');

const SNAPSHOT_INTERVAL_MS = 5 * 60 * 1000;

const start = async () => {
  await connectDB();
  await connectDB.assertTransactionsSupported();
  // The unique indexes must exist before the first request
  await Promise.all([Transaction.init(), Snapshot.init(), Account.init(), LedgerEntry.init(), DailyBar.init()]);
  // Stops here if accounts from an older version have not been converted
  await economy.open();
  await banks.open();
  await economy.check();

  const server = http.createServer(createApp());
  const io = new Server(server, {
    cors: { origin: allowedOrigins(), methods: ['GET', 'POST'] },
    // Price updates repeat the same names, so they compress to under a quarter. No memory is
    // kept for each connection between messages, and small messages are sent as they are.
    // It costs some memory at peak: SOCKET_COMPRESSION=false turns it off on a small server.
    perMessageDeflate: process.env.SOCKET_COMPRESSION !== 'false' && {
      threshold: 1024,
      serverNoContextTakeover: true,
      serverMaxWindowBits: 13,
      zlibDeflateOptions: { level: 3, memLevel: 7 }
    }
  });

  const count = await Stock.countDocuments();
  console.log(count ? `Market initialized with ${count} stocks` : 'No stocks found in DB, please run "npm run seed"');
  const invented = await history.backfill(marketSimulator.shocks);
  if (invented) console.log(`Created ${invented} days of price history`);
  marketSimulator.setSocketIO(io);
  marketSimulator.start();

  const snapshot = () => recordSnapshots().catch((error) => console.error('Error recording values:', error));
  snapshot();
  const snapshotTimer = setInterval(snapshot, SNAPSHOT_INTERVAL_MS);

  // Also lists any stocks added while the server is running
  const checkTimer = setInterval(() => {
    economy.open()
      .then(() => banks.open())
      .then(() => economy.check())
      .catch((error) => console.error('Error checking the economy:', error));
  }, ECONOMY.checkIntervalMs);

  const port = process.env.PORT || 3000;
  // HOST=127.0.0.1 keeps the game to this computer
  server.listen(port, process.env.HOST || undefined, () => console.log(`Server running: http://localhost:${port}`));

  const shutdown = () => {
    marketSimulator.stop();
    clearInterval(snapshotTimer);
    clearInterval(checkTimer);
    io.close(() => mongoose.disconnect().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
};

start().catch((error) => {
  console.error(`FATAL ERROR: ${error.message}`);
  process.exit(1);
});
