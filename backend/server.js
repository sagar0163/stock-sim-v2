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
const { recordSnapshots } = require('./services/valuationService');

const SNAPSHOT_INTERVAL_MS = 5 * 60 * 1000;

const start = async () => {
  await connectDB();
  await connectDB.assertTransactionsSupported();
  // The unique indexes must exist before the first request
  await Promise.all([Transaction.init(), Snapshot.init()]);

  const server = http.createServer(createApp());
  const io = new Server(server, { cors: { origin: allowedOrigins(), methods: ['GET', 'POST'] } });

  const count = await Stock.countDocuments();
  console.log(count ? `Market initialized with ${count} stocks` : 'No stocks found in DB, please run "npm run seed"');
  marketSimulator.setSocketIO(io);
  marketSimulator.start();

  const snapshot = () => recordSnapshots().catch((error) => console.error('Error recording values:', error));
  snapshot();
  const snapshotTimer = setInterval(snapshot, SNAPSHOT_INTERVAL_MS);

  const port = process.env.PORT || 3000;
  server.listen(port, () => console.log(`Server running: http://localhost:${port}`));

  const shutdown = () => {
    marketSimulator.stop();
    clearInterval(snapshotTimer);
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
