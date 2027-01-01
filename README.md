# Stock Simulation Game

<p align="center">
  <img src="https://img.shields.io/badge/version-3.0.0-blue.svg" alt="Version">
  <img src="https://img.shields.io/badge/node-26+-green.svg" alt="Node">
  <img src="https://img.shields.io/badge/license-MIT-orange.svg" alt="License">
</p>

Virtual stock trading game with real-time market simulation. No real money is involved.

## Features

- 🫧 The Floor: a live market map by sector, with your holdings ringed and news rippling through it
- ✏️ Draw where a price will go in the next minute and score it (points only, kept on your device)
- 📈 Trading with $100 of virtual cash: hold to size an order and let go, or type an exact amount and confirm
- 📊 Live prices every 5 seconds, simulated by default or from Finnhub with an API key
- 🏦 A closed economy: the money supply is fixed and held by a central bank, trades are made with a market maker, and orders move prices
- 📰 Market news that moves sectors and expires
- 💼 Portfolio value, daily and total profit and loss, and allocation
- 👥 All-time, weekly and daily leaderboards
- 🏆 Achievements, and a fresh start, at most once a week, for players who lose more than half
- ⭐ Watchlist and filterable trade history
- 📱 Works on phones and desktops, in light and dark themes

## Tech Stack

- **Backend**: Node.js, Express, MongoDB (Mongoose), Socket.io
- **Frontend**: Vue.js 3 and plain CSS, served by the backend with no build step

## Quick Start

### Prerequisites

- Node.js 26+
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

# Load stocks (20 defaults) and open the market. Only for a new database.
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

### Upgrading MongoDB

Docker Compose now runs MongoDB 8. It cannot open data written by MongoDB 6 directly. To keep an existing game, change the image to `mongo:7`, start it, run `db.adminCommand({ setFeatureCompatibilityVersion: '7.0', confirm: true })` in `mongosh`, then change the image back to `mongo:8`. To start afresh instead, remove the volume with `docker compose down -v`, which deletes all game data.

## Upgrading from 2.0

Version 3 stores money differently, so existing accounts have to be converted once. The server and `npm run seed` refuse to run on a database that has not been converted. **Do not seed an existing database**: your stocks stay as they are.

Conversion keeps accounts, cash (rounded to the cent), holdings and what was paid for them, history, achievements, watchlists and prices. Holdings in companies that are no longer listed are paid out in cash at cost. Daily and weekly leaderboards start again, and holdings are now valued at what selling them would pay, so total values drop slightly. It all happens in one database transaction, so it either completes or changes nothing.

Stop the server first, and back up the database. Then, from `backend/`:

```bash
mongodump --uri="mongodb://localhost:27017/stockgame?directConnection=true" --archive=../../stockgame-backup.archive
npm install
npm run migrate -- --dry-run   # reports what would be converted
npm run migrate
npm start
```

With Docker:

```bash
docker compose build
docker compose stop backend
docker compose exec -T mongodb mongodump --db stockgame --archive > ../stockgame-backup.archive
docker compose run --rm backend npm run migrate -- --dry-run
docker compose run --rm backend npm run migrate
docker compose up -d
```

To go back to 2.0, stop the server, drop the database (restoring over it would leave the new collections behind), restore the backup with `mongorestore --archive`, and run the old version.

## The economy

- A **central bank** holds a fixed money supply of $110,000 (a $100,000 vault plus the market maker's $10,000), and a **treasury** issues shares. New players get $100 from the vault; the supply grows only by a public daily rule that follows India's GDP growth (about 6.5% a year to start), set by an administrator from each quarterly figure. If the vault runs out, new sign-ups and sales the market maker cannot pay for are refused. A **market maker** starts with $10,000 and $5,000 of each company's shares, and is the other side of every trade.
- Fifteen **bot traders**, funded from the vault, keep a quiet market moving: long-term holders, value investors who go by price to earnings, trend followers with stop-losses, news followers who react hours late, and some who trade on a whim. They trade a few times a day at most, see only what players see, and grow careful as they lose. One left with less than a quarter of its money goes bust: it sells up, the rest goes back to the vault, a headline says what went wrong, and a new bot takes its place some days later. Their holdings are capped so that trading against them cannot pay, and they are not on the leaderboard. `BOTS=false` turns them off.
- A **game year is 28 real days** (`GAME_YEAR_DAYS`). Money growth and bank interest run on it.
- Companies pay a **dividend** every quarter of a game year (a week), from the central bank's vault. The price drops by the same amount, so buying just before is not free money.
- **Lessons**: one question a day on the Awards screen pays a little from the central bank, once per lesson. It counts as money put in, not as a gain.
- **Capacity**: with the standard money supply the vault funds about 1,000 new players, after which sign-up is refused. `backend/scripts/load.js` load tests a server on a throwaway database.
- Some news comes as a **story** in four parts over three days: a hint, a report, a distraction and an ending. Not every hint comes true, and prices move as each part is published, so reading a clue well shows where the risk lies without being free money. `STORIES=false` turns stories off; `STORY_BEAT_MS` shortens the time between parts for trying them out.
- A **central bank** publishes a policy rate, and five invented **commercial banks** compete around it. You can save with them for interest or borrow against your shares; pledged shares cannot be sold until you repay, and if they fall too far the bank warns you and then sells some. The banks are listed on the market like any company. A bank can fail: news gives warning signs first, and only savings up to a limit are protected.
- A **recharge shop** sells game dollars for real money (a test provider only, no real money moves yet). The bank pays them out of its vault, so nothing is created. The price follows supply and demand, with no cap: it rises without limit as the vault empties. Money a player buys counts as money put in, not as a gain, on the leaderboard. Game dollars never turn back into real money.
- Every movement is a balanced entry in a ledger, in whole cents. The server checks every minute that nothing has been created or lost. If the check fails, trading stops and `/api/health` reports it.
- **Orders move prices.** Buying raises a price and selling lowers it: an order worth 100 times the starting money moves it by about 0.2%. Splitting an order does not make it cheaper.
- **Trading costs** a 0.2% gap between the buying and selling price, plus a 0.1% fee on each side. Fees return to the bank.
- A player can put at most $200 into one company.
- A price that moves 20% from the day's open halts trading in that company until the next day (UTC). Orders that would cross the limit are refused.
- With real prices (`FINNHUB_API_KEY`), orders have no price effect, costs, limit or halt.

Run only one server process against a database: trades and price updates are queued inside it.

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
| `SOCKET_COMPRESSION` | `true` | Compresses live price updates; `false` saves memory on a small server |
| `API_RATE_LIMIT` | `600` | Requests per minute per address |
| `AUTH_RATE_LIMIT` | `20` | Failed sign-ins per 15 minutes per address |
| `REGISTER_RATE_LIMIT` | `10` | New accounts per hour per address |
| `HOST` | all | Set to `127.0.0.1` to keep the game to this computer |
| `ALLOW_TEST_PAYMENTS` | off | `true` shows the pretend payment button (never in production) |

With a free Finnhub key only a few stocks are refreshed on each update, so a large stock list updates slowly.

## Bot players

A swarm of ordinary accounts that trade, save, borrow and leave orders, against a game on this computer:

```bash
cd backend
npm run swarm -- --bots 25 --url http://localhost:3000
```

Start the game with `REGISTER_RATE_LIMIT` of at least the number of bots and an `API_RATE_LIMIT` above the swarm's `--rate` (240 requests a minute by default).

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
