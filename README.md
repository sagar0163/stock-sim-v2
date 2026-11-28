# Stock Simulation Game

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.0-blue.svg" alt="Version">
  <img src="https://img.shields.io/badge/node-18+-green.svg" alt="Node">
  <img src="https://img.shields.io/badge/license-MIT-orange.svg" alt="License">
</p>

Virtual stock trading game with real-time market simulation.

## Features

- 📈 Virtual Trading - Buy and sell stocks with $100,000 virtual cash
- 📊 Real-time Prices - Live price updates every 5 seconds
- 👥 Leaderboards - Compete with other traders
- 💼 Portfolio Tracking - Monitor your holdings and P&L
- ⭐ Watchlist - Track favorite stocks
- 📜 Transaction History - Review all your trades

## Tech Stack

- **Backend**: Node.js, Express, MongoDB, Socket.io
- **Frontend**: Vue.js 3, TailwindCSS
- **Real-time**: Socket.io for live price updates

## Quick Start

### Prerequisites

- Node.js 18+
- MongoDB 6+ running as a replica set (local or Atlas)

### MongoDB replica set

Buying and selling use MongoDB transactions, so the server does not start against a standalone MongoDB. Pick one:

- **Docker:** `docker compose up -d mongodb` starts a single-node replica set.
- **Local `mongod`:** start it with `--replSet rs0` (or set `replication.replSetName: rs0` in `mongod.conf` and restart), then run `mongosh --eval "rs.initiate()"` once. Existing data is kept.
- **Atlas:** clusters are already replica sets.

### Installation

```bash
# Clone the repo
git clone https://github.com/sagar0163/stock-sim-v2.git
cd stock-sim-v2

# Install backend dependencies
cd backend
npm install
cp .env.example .env
# Edit .env: set your MongoDB URI and JWT_SECRET (openssl rand -hex 32)

# Load stocks (20 defaults). This replaces any stocks already in the database.
# For the S&P 500 instead, run `npm run fetch-sp500` first.
npm run seed

# Start backend
npm run dev
```

### Running

```bash
# Backend runs on http://localhost:3000

# Open frontend
# Simply open frontend/index.html in browser
# Or serve it:
cd frontend
npx serve .
```

### Docker

```bash
export JWT_SECRET=$(openssl rand -hex 32)
docker compose up -d
docker compose exec backend npm run seed
```

### Administrators

Only administrators can create or end market events. Register in the app, then:

```bash
cd backend
npm run admin -- promote you@example.com
```

## API Endpoints

### Auth
- POST /api/auth/register
- POST /api/auth/login
- GET /api/auth/me

### Stocks
- GET /api/stocks
- GET /api/stocks/:symbol
- GET /api/stocks/search/:query

### Portfolio
- GET /api/portfolio
- POST /api/portfolio/buy
- POST /api/portfolio/sell

### Leaderboard
- GET /api/leaderboard

## Default Stocks

20 popular stocks including AAPL, GOOGL, MSFT, AMZN, TSLA, and more, with illustrative starting prices.

## Documentation

- [Business requirements](docs/BRD.md): scope, requirements, known defects and roadmap
- [Specification](SPEC.md)
- [API reference](API.md)
- [Changelog](CHANGELOG.md)

## License

MIT
