# Stock Simulation Game - Technical Specification

## Project Overview
- **Name**: Stock Simulation Game
- **Type**: Trading simulation webapp
- **Core Functionality**: Virtual stock trading platform where users buy/sell stocks with fake money, compete on leaderboards, and experience simulated market dynamics
- **Target Users**: Aspiring traders, finance students, casual gamers

## Tech Stack
- **Backend**: Node.js + Express.js + PostgreSQL
- **Frontend**: Vue.js 3 + plain CSS, served by the backend
- **Real-time**: Socket.io for live price updates
- **Auth**: JWT tokens

## Data Models

The shapes below are the objects the code works with. How they are stored (tables, constraints and indexes) is in `backend/db/schema.sql`. Ids are 24-character hex strings.

### User
```javascript
{
  username: String,
  email: String,
  password: String (hashed),
  cash: Number,           // Virtual cash in whole cents (starts at $100)
  portfolio: [{
    symbol: String,
    quantity: Number,
    cost: Number          // Paid for these shares, in cents, including fees
  }],
  watchlist: [String],
  lastResetAt: Date,
  createdAt: Date
}
```

### Stock
```javascript
{
  symbol: String,         // e.g., "AAPL"
  name: String,          // e.g., "Apple Inc."
  price: Number,
  previousPrice: Number,
  change: Number,         // Daily change %
  volume: Number,
  sector: String,
  ref: Number,            // Reference price, moved by chance and news
  k: Number,              // How far one share moves the price
  issued: Number,         // Shares issued by the treasury
  makerShares: Number,    // Shares held by the market maker
  priceHistory: [{
    price: Number,
    timestamp: Date
  }]
}
```

### Transaction
```javascript
{
  userId: String,
  symbol: String,
  type: String,          // "buy" or "sell"
  quantity: Number,
  price: Number,
  total: Number,         // Paid or received, including the fee
  fee: Number,
  timestamp: Date
}
```

### Account (the bank, the supply, the treasury and the market maker)
```javascript
{
  _id: String,           // "bank" (vault), "supply" (negative: all money created), "treasury" (shares only) or "maker"
  cents: Number,
  fees: Number           // Fees collected, in cents
}
```

### LedgerEntry (never changed once written)
```javascript
{
  kind: String,          // issue, grant, trade, topup, reset or convert
  postings: [{ account: String, cents: Number, symbol: String, shares: Number }],  // each balances to zero
  userId: String,
  requestId: String,
  createdAt: Date
}
```

### MarketEvent
```javascript
{
  title: String,
  description: String,
  impact: Object,        // How it affects different sectors
  startTime: Date,
  endTime: Date,
  active: Boolean
}
```

## Core Features

### 1. Authentication
- User registration
- Login with JWT
- Session management

### 2. Dashboard
- Portfolio value overview
- Daily P&L
- Top movers
- Market news feed

### 3. Stock Market
- Real-time price updates (simulated)
- Stock search
- Filter by sector
- Price charts

### 4. Trading
- Buy stocks (market order)
- Sell stocks
- Order confirmation
- Insufficient funds checks

### 5. Portfolio
- Holdings list
- Individual stock performance
- Total value calculation
- P&L per position

### 6. Watchlist
- Add/remove stocks
- Quick buy from watchlist

### 7. Transaction History
- All buy/sell orders
- Filter by type/date

### 8. Leaderboard
- Top traders by portfolio value
- Daily/Weekly/All-time

### 9. Market Simulation
- Random price fluctuations
- Sector-specific trends
- Market events (news)
- AI traders (optional)

### 10. Economy
- A central bank holds a fixed money supply and a treasury issues shares; a market maker is the other side of every trade
- Price = reference price × e^(k × shares the market maker has sold)
- 0.2% spread and a 0.1% fee on each side; at most $200 into one company
- A 20% move from the day's open halts a company until the next day
- With real prices there are no costs, price effects, limits or halts

## UI/UX Design

### Color Palette
- **Primary**: `#0ea5e9` (sky blue - finance vibes)
- **Success**: `#10b981` (green - gains)
- **Danger**: `#ef4444` (red - losses)
- **Background**: `#0f172a` (dark slate)
- **Surface**: `#1e293b` (card background)
- **Text**: `#f1f5f9`

### Layout
- Sidebar navigation
- Main content area with grid
- Responsive design

### Components
- Stock cards with sparkline charts
- Portfolio donut chart
- Price ticker
- Trade modal
- Leaderboard table

## API Endpoints

### Auth
- POST /api/auth/register
- POST /api/auth/login
- GET /api/auth/me

### Stocks
- GET /api/stocks (list all)
- GET /api/stocks/:symbol (details)
- GET /api/stocks/search?q=...

### Portfolio
- GET /api/portfolio
- POST /api/portfolio/buy
- POST /api/portfolio/sell

### Watchlist
- GET /api/watchlist
- POST /api/watchlist/:symbol
- DELETE /api/watchlist/:symbol

### Transactions
- GET /api/transactions

### Leaderboard
- GET /api/leaderboard

### Market
- GET /api/market/events
- POST /api/market/events (admin)

## Acceptance Criteria
1. Users can register and login
2. Users start with $100 virtual cash
3. Stock prices update in real-time
4. Users can buy/sell stocks
5. Portfolio value updates correctly
6. Transaction history is tracked
7. Leaderboard shows top traders
8. Market events affect prices
9. Responsive UI works on mobile
