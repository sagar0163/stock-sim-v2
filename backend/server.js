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

const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');
const connectDB = require('./config/db');
const marketSimulator = require('./services/marketSimulator');

// Import routes
const authRoutes = require('./routes/auth');
const stockRoutes = require('./routes/stocks');
const portfolioRoutes = require('./routes/portfolio');
const watchlistRoutes = require('./routes/watchlist');
const transactionRoutes = require('./routes/transactions');
const leaderboardRoutes = require('./routes/leaderboard');
const marketRoutes = require('./routes/market');

const app = express();
const server = http.createServer(app);

// Socket.IO setup
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

// Middleware
app.use(cors());
app.use(express.json());

// Database
connectDB()
  .then(connectDB.assertTransactionsSupported)
  .catch((error) => {
    console.error(`FATAL ERROR: ${error.message}`);
    process.exit(1);
  });

// Initialize market
marketSimulator.initialize().then(() => {
  marketSimulator.setSocketIO(io);
  marketSimulator.start(5000); // Update every 5 seconds
});

// Initialize leaderboard updates
const { startLeaderboardCron } = require('./services/leaderboardService');
startLeaderboardCron();

// Routes
app.use('/api/auth', authRoutes);
app.use('/api/stocks', stockRoutes);
app.use('/api/portfolio', portfolioRoutes);
app.use('/api/watchlist', watchlistRoutes);
app.use('/api/transactions', transactionRoutes);
app.use('/api/leaderboard', leaderboardRoutes);
app.use('/api/market', marketRoutes);

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Socket.IO connection
io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);
  
  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

module.exports = { app, server, io };
