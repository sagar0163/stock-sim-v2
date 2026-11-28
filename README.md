# Stock Simulation Game

<p align="center">
  <img src="https://img.shields.io/badge/version-2.0.0-blue.svg" alt="Version">
  <img src="https://img.shields.io/badge/node-20+-green.svg" alt="Node">
  <img src="https://img.shields.io/badge/license-MIT-orange.svg" alt="License">
</p>

Virtual stock trading game with real-time market simulation. No real money is involved.

## Features

- 🫧 The Floor: a live market map by sector, with your holdings ringed and news rippling through it
- ✏️ Draw where a price will go in the next minute and score it (points only, kept on your device)
- 📈 Trading with $100,000 of virtual cash: hold to size an order and let go, or type an exact amount and confirm
- 📊 Live prices every 5 seconds, simulated by default or from Finnhub with an API key
- 📰 Market news that moves sectors and expires
- 💼 Portfolio value, daily and total profit and loss, and allocation
- 👥 All-time, weekly and daily leaderboards
- 🏆 Achievements, and a fresh start for players who lose more than half
- ⭐ Watchlist and filterable trade history
- 📱 Works on phones and desktops, in light and dark themes

## Tech Stack

- **Backend**: Node.js, Express, MongoDB (Mongoose), Socket.io
- **Frontend**: Vue.js 3 and plain CSS, served by the backend with no build step

## Quick Start

### Prerequisites

- Node.js 20+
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

# Start the app
npm run dev
```

Open <http://localhost:3000>. The server serves both the web app and the API, so there is nothing else to start.

### Docker

```bash
export JWT_SECRET=$(openssl rand -hex 32)
docker compose up -d --build
docker compose exec backend npm run seed
```

Then open <http://localhost:3000>. The database port is published to this computer only.

### Administrators

Only administrators can create or end market events. Register in the app, then:

```bash
cd backend
npm run admin -- promote you@example.com
```

## Settings

Set these in `backend/.env`, or for Docker in your shell or a `.env` file next to `docker-compose.yml`.

| Variable | Default | Purpose |
|---|---|---|
| `JWT_SECRET` | required | Signs sign-in tokens |
| `MONGODB_URI` | local database | Must point to a replica set |
| `FINNHUB_API_KEY` | empty | Use real prices; without it prices are simulated |
| `AUTO_NEWS` | `true` | Made-up news in simulated mode |
| `CORS_ORIGINS` | empty | Other websites allowed to call the API |
| `TRUST_PROXY` | empty | Number of reverse proxies in front of the app |
| `API_RATE_LIMIT` | `600` | Requests per minute per address |
| `AUTH_RATE_LIMIT` | `20` | Failed sign-ins per 15 minutes per address |

With a free Finnhub key only a few stocks are refreshed on each update, so a large stock list updates slowly.

## Tests

The tests need a MongoDB replica set on `localhost:27017` (or set `MONGODB_TEST_URI`). They use their own databases, named `stocksim_test_*`, and delete them afterwards.

```bash
docker compose up -d --wait mongodb
cd backend
npm test
```

See [API.md](API.md) for the endpoints.

## Default Stocks

20 popular stocks including AAPL, GOOGL, MSFT, AMZN, TSLA, and more, with illustrative starting prices.

## Documentation

- [Business requirements](docs/BRD.md): scope, requirements, known defects and roadmap
- [Specification](SPEC.md)
- [API reference](API.md)
- [Changelog](CHANGELOG.md)

## License

MIT
