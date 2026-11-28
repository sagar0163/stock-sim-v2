# Stock Simulation Game - API Documentation

## Base URL
```
http://localhost:3000/api
```

## Authentication

All protected routes require Bearer token:
```
Authorization: Bearer <token>
```

Amounts and percentages are JSON numbers. Requests and responses are JSON, and request bodies are limited to 10 KB. Other websites cannot call the API unless listed in `CORS_ORIGINS`.

## Endpoints

### Auth

#### Register
```
POST /api/auth/register
Body: { username, email, password }
Response: 201 { token, user }
Rules: username 3-20 of letters, numbers, . _ - ; password 8 characters to 72 bytes
```

#### Login
```
POST /api/auth/login
Body: { email, password }
Response: { token, user }
```

#### Get Me
```
GET /api/auth/me
Headers: Authorization: Bearer <token>
Response: { id, username, email, role, balance, portfolio, watchlist, resets }
```

### Stocks

#### Get All Stocks
```
GET /api/stocks?sector=Technology&sort=gainers&page=1&limit=20
sort: symbol, price_asc, price_desc, gainers, losers; limit: up to 600
Response: { stocks: [{ symbol, name, price, previousPrice, change, changePercent, dayOpen, volume, sector, spark }], total, totalPages, currentPage }
change and changePercent are measured from the day's open (UTC)
```

#### Get Stock
```
GET /api/stocks/:symbol
Response: { symbol, name, price, change, changePercent, sector, priceHistory: [{ price, timestamp }], ... }
```

#### Search Stocks
```
GET /api/stocks/search/:query
Response: [...]
```

### Portfolio

#### Get Portfolio
```
GET /api/portfolio
Headers: Authorization: Bearer <token>
Response: { portfolio, balance, totalValue, totalInvested, totalPnL, totalPnLPercent,
            dailyPnL, dailyPnLPercent, initialBalance, resetThreshold, canReset }
```

#### Buy Stock
```
POST /api/portfolio/buy
Headers: Authorization: Bearer <token>
Body: { symbol: "AAPL", quantity: 10, requestId? }
quantity: whole number from 1 to 1,000,000
requestId: optional, 8-64 characters; repeating it does not trade again
Response: { message, transaction: { symbol, name, quantity, price, total, realizedPnl }, balance }
Errors: 400 insufficient funds, 409 busy (nothing was saved; try again)
```

#### Sell Stock
```
POST /api/portfolio/sell
Headers: Authorization: Bearer <token>
Body: { symbol: "AAPL", quantity: 5, requestId? }
quantity: whole number from 1 to 1,000,000
requestId: optional, 8-64 characters; repeating it does not trade again
Response: { message, transaction: { symbol, name, quantity, price, total, realizedPnl }, balance }
Errors: 400 insufficient shares, 409 busy (nothing was saved; try again)
```

### Watchlist

#### Get Watchlist
```
GET /api/watchlist
Headers: Authorization: Bearer <token>
Response: { watchlist: [...] }
```

#### Add to Watchlist
```
POST /api/watchlist/:symbol
Headers: Authorization: Bearer <token>
Response: { message, watchlist }
```

#### Remove from Watchlist
```
DELETE /api/watchlist/:symbol
Headers: Authorization: Bearer <token>
```

### Transactions

#### Get Transactions
```
GET /api/transactions?type=buy&symbol=AAPL&from=2026-01-01&to=2026-01-31&page=1&limit=20
Headers: Authorization: Bearer <token>
Response: { transactions, totalPages, currentPage, total }
```

#### Get Summary
```
GET /api/transactions/summary
Headers: Authorization: Bearer <token>
Response: { totalTransactions, totalBought, totalSold, netInvestment, realizedPnl }
```

### Leaderboard

#### Get Leaderboard
```
GET /api/leaderboard?period=all|weekly|daily
Response: { period, players, leaderboard: [{ rank, userId, username, portfolioValue, pnl, pnlPercent, holdings, resets }] }
all ranks by total value; weekly and daily rank by percentage gained. Updated at most every 10 seconds unless someone trades.
```

#### Get My Rank
```
GET /api/leaderboard/my-rank?period=all
Headers: Authorization: Bearer <token>
Response: the player's entry plus totalTrades
```

### Account

#### Achievements
```
GET /api/account/achievements
Headers: Authorization: Bearer <token>
Response: { achievements: [{ id, icon, title, description, goal, progress, earnedAt }] }
```

#### Start Again
```
POST /api/account/reset
Headers: Authorization: Bearer <token>
Body: { confirm: "RESET" }
Response: { message, balance }
Only when total value is below $50,000 (otherwise 403). Deletes holdings and trade history.
```

### Market

#### Status
```
GET /api/market/status
Response: { mode: "simulated" | "live", tickMs, sectors }
```

#### Latest News
```
GET /api/market/news
Response: the 20 newest events, including ended ones
```

#### Get Market Events
```
GET /api/market/events
Response: [...]
```

#### Create Market Event (administrator)
```
POST /api/market/events
Headers: Authorization: Bearer <token>
Body: { title, description, type, sectors, impact, duration }
impact: -20 to 20 (percent); duration: milliseconds, 1 minute to 7 days
Response: the created event (403 for non-administrators)
```

#### End Market Event (administrator)
```
DELETE /api/market/events/:id
Headers: Authorization: Bearer <token>
Response: { message } (403 for non-administrators)
```

#### Get Top Movers
```
GET /api/stocks/movers
Response: { gainers: [...], losers: [...] }
```

#### Get Market Stats
```
GET /api/market/stats
Response: { totalStocks, marketChange, sectors }
```

### Health
```
GET /api/health
Response: 200 { status: "ok", database: "connected" }, or 503
```

## WebSocket Events

Connect to `http://localhost:3000`

### market-update
Emitted after every price update with all stocks (without price history).

### market-event
Emitted when news is published.

## Error Responses

```json
{ "message": "Error description" }
```

Status codes:
- 400 - Invalid input
- 401 - Not signed in
- 403 - Not allowed
- 404 - Not found
- 409 - Conflict; nothing was saved, try again
- 413 - Request body too large
- 429 - Too many requests
- 500 - Server error
