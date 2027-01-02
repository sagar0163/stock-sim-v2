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

Amounts and percentages are JSON numbers. Shares can be split into thousandths. Requests and responses are JSON, and request bodies are limited to 10 KB. Other websites cannot call the API unless listed in `CORS_ORIGINS`.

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

#### Daily History
```
GET /api/stocks/:symbol/daily?days=365
days: 2 to 365
Response: [{ date, open, high, low, close, market }], oldest first, one per day (UTC)
market: the level of the average of all companies that day, for comparison
```

#### Get All Stocks
```
GET /api/stocks?sector=Technology&sort=gainers&page=1&limit=20
sort: symbol, price_asc, price_desc, gainers, losers; limit: up to 600
Response: { stocks: [{ symbol, name, price, previousPrice, change, changePercent, dayOpen, dayDate, volume, sector, k, halted, spark }], total, totalPages, currentPage }
change and changePercent are measured from the day's open (UTC)
k: how far one share moves the price, used to estimate an order
status: "active", or "distressed" while a company is under a cloud and may fail
halted: the price reached the daily limit, so the company cannot be traded until the next day
```

#### Get Quote
```
GET /api/stocks/:symbol/quote?side=buy&quantity=10
side: buy (default) or sell; quantity: default 1
Response: { symbol, side, quantity, price, averagePrice, fee, total, priceAfter, halted }
total: what the order would pay (buy) or receive (sell) now, including the fee
Account limits are checked only when the order is placed.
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
            dailyPnL, dailyPnLPercent, initialBalance, resetThreshold, canReset,
            nextResetAt, positionLimit, comparison }
comparison: { since, yourPercent, marketPercent } or null. marketPercent is the result of putting
            the same money equally into every company at `since` and selling now, after costs.
            `since` is the first time you loaded your portfolio, or after starting again.
portfolio: [{ symbol, name, sector, quantity, avgPrice, currentPrice, halted, currentValue,
              invested, pnl, pnlPercent, dayChangePercent }]
currentValue: what selling the holding now would pay; invested and avgPrice include buying fees
totalValue: cash plus the currentValue of every holding
nextResetAt: when the weekly wait ends, or null
positionLimit: the most you can put into one company, or null with real prices
```

#### Buy Stock
```
POST /api/portfolio/buy
Headers: Authorization: Bearer <token>
Body: { symbol: "AAPL", quantity: 10, reason?, requestId?, worstTotal? }
quantity: from 0.001 to 1,000,000 shares, with up to three decimals
requestId: optional, 8-64 characters; repeating it does not trade again
reason: optional, why you are buying: news, results, trend, value or guess
worstTotal: optional, the most you will pay in dollars, including the fee
Response: { message, transaction: { symbol, name, quantity, price, fee, total, realizedPnl }, balance }
price: average per share before the fee; total: amount paid, including the fee
Errors: 400 insufficient funds, over the position limit, or not enough shares for sale
        409 halted, would cross the daily limit, total above worstTotal, or busy (nothing was saved)
        503 trading is stopped while the accounts are checked
```

#### Sell Stock
```
Orders that wait for a price (Authorization required):
  GET /api/orders            { open: [...], closed: [last 10] }
  POST /api/orders           { symbol, side, type: "limit" | "stop", quantity, price }
  DELETE /api/orders/:id     cancels a waiting order
  GET /api/account/challenges   this week's challenges
  GET /api/transactions/reasons   how your purchases turned out, by the reason given
  GET /api/market/calendar   which companies report results next, and what is expected
  GET /api/short             short positions, the rules, and whether it is open to you
  POST /api/short/open       { symbol, quantity, acceptRisk: true }   opens after 5 trades
  POST /api/short/cover      { symbol }   buys back the whole position
limit: the average per share, before the fee, is never worse than price
stop: sells only; once the price is at or below price, sells at whatever is offered
Cash is not set aside: an order that cannot be paid for when its price comes is marked failed.
Shares are: waiting sell orders cannot together cover more shares than you hold, pledged shares
cannot take one, and shares covered by one cannot be pledged for a loan. At most 20 can wait. Starting again removes them.

POST /api/portfolio/sell
Headers: Authorization: Bearer <token>
Body: { symbol: "AAPL", quantity: 5, requestId?, worstTotal? }
quantity: from 0.001 to 1,000,000 shares, with up to three decimals
requestId: optional, 8-64 characters; repeating it does not trade again
worstTotal: optional, the least you will accept in dollars, after the fee
Response: { message, transaction: { symbol, name, quantity, price, fee, total, realizedPnl }, balance }
price: average per share before the fee; total: amount received, after the fee
Errors: 400 insufficient shares
        409 halted, would cross the daily limit, total below worstTotal, or busy (nothing was saved)
        503 trading is stopped while the accounts are checked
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
Response: { totalTransactions, totalBought, totalSold, netInvestment, realizedPnl, fees }
realizedPnl includes shares written off when a company fails
```

### Leaderboard

#### Get Leaderboard
```
GET /api/leaderboard?period=all|weekly|daily
Response: { period, players, leaderboard: [{ rank, userId, username, portfolioValue, pnl, pnlPercent, holdings, resets }] }
All periods rank by percentage gained; money bought in the shop is not a gain. Updated at most every 10 seconds unless someone trades.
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
Only when total value is below half the starting money, and once in 7 days (otherwise 403). Sells your holdings to
the market maker, returns your cash to the bank's vault, pays the starting money from it and deletes trade history.
409 if a company you hold is halted or selling would cross its daily limit.
```

### Market

#### Status
```
GET /api/market/status
Response: { mode: "simulated" | "live", tickMs, sectors, costs: { spread, feeRate } }
costs are fractions (0.002 = 0.2%), and zero with real prices
```

#### Economy
```
GET /api/market/economy
Response: { totalSupply, growthPercent, moneyInCirculation, heldByBank, heldByPlayers, heldByMarketMaker, feesCollected, players, heldByBots, bots }
totalSupply: all the money there is, set once; the bank holds what players and the market maker do not
```

#### Money supply growth
```
GET /api/market/growth
Response: { ratePercent, source, setAt, lastIssuedDay, dailyIssue, limits: { min, max, maxStep } }
PUT /api/market/growth   (administrator)
Body: { ratePercent, source }
```
The bank issues `supply x ratePercent / 100 / 365` into its vault once a day (UTC), from the second day, as a `supply` ledger entry. The rate follows India's real GDP growth, published quarterly: an administrator enters each new figure with its source. It must be from 0 to 10 percent and can change by at most 0.5 points at a time. The starting 6.5 is a placeholder. Turn issuing off with `GROWTH=false`.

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

### Banks

#### Central bank and commercial banks
```
GET /api/market/central-bank
Response: { policyRate, lendingRate, reservePercent, step, minRate, maxRate, history }
GET /api/market/banks
Response: [{ id, name, symbol, style, depositRate, loanRate, lendsUpToPercent, cash }]
GET /api/bank
Response: { banks, loanLimits: { min, max, warnAtPercent, sellToPercent } }
```
The policy rate moves by 0.25 only when a rates story ends. A bank short of cash to pay savers borrows from the central bank at the lending rate, and repays when it can. A bank's rates are its margins around it. Rates are percent a year.

#### Saving and borrowing (signed in)
```
GET  /api/bank/me
Response: { cash, savings: [{ bank, amount }], loan: null | { bank, symbol, quantity, debt, pledgedValue, usedPercent, warnedAt } }
POST /api/bank/deposit    Body: { bank, amount }
POST /api/bank/withdraw   Body: { bank, amount }
POST /api/bank/borrow     Body: { bank, symbol, quantity, amount }
POST /api/bank/repay      Body: { amount }
```
Each answers with the same shape as `/me`. Amounts are dollars with up to two decimals. One loan at a time; the pledged shares cannot be sold until it is repaid. The first day's interest is charged when borrowing; savings earn after a full day. Above 70% of the pledged value the player is warned, and after an hour shares are sold to bring the loan back to 50%.

If a bank fails, the central bank protects savings up to a limit, the rest is shared from what is left, loans move to another bank and the bank's shares are written off.

### Recharge
```
GET /api/recharge
Response: { mode, open, currency, per100, limits: { min }, canSimulate }

GET /api/recharge/quote?amount=50
Response: { gameDollars, price, currency, per100Now, per100After }

GET /api/recharge/mine          (player)
POST /api/recharge              (player)
Body: { amount }
Response: { id, status: "pending", gameDollars, price, paymentId, expiresAt }

POST /api/recharge/webhook      (the payment provider)
Header: X-Signature = HMAC-SHA256 of the raw body, in hex, with PAYMENT_WEBHOOK_SECRET
Body: { paymentId, status: "succeeded" | "failed" | "refunded" }

POST /api/recharge/:id/test-pay (player, test provider, needs ALLOW_TEST_PAYMENTS=true, never in production)
```
A player buys game dollars with real money. The bank pays them out of its vault, so no money is created. The price is set by what is left in the vault: a game dollar costs `baseRate x (reference vault / vault)`, so it doubles when half the vault is gone. There is no cap on an order or a day. An order pays for the whole stretch of price it moves through, so splitting it saves nothing, and the vault cannot be emptied because the price grows without limit as it nears empty. Money returning to the vault (fees, resets, growth) brings the price down. Game dollars are credited only when the provider confirms the payment, and a repeated confirmation does nothing. A refund takes back the cash the player still holds; what they already spent stays with them and is recorded as `shortfallCents`. If the vault can no longer fund a paid order it becomes `refund_due`.

Only a test provider exists (`PAYMENT_PROVIDER=test`, the default); any other value refuses purchases with 501. The test button works outside production only, so in production a payment must come through the signed webhook. Set `PAYMENT_WEBHOOK_SECRET` to turn the webhook on. Before real money is taken, the owner needs a payment account, a refund policy and terms reviewed by a lawyer, tax registration and age checks.

### Health
```
GET /api/health
Response: 200 { status: "ok", database: "connected", economy: "balanced", timestamp }
503 if the database is disconnected or the accounts do not add up (economy: "unbalanced")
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

## Lessons

`GET /api/lessons` (player) gives the next question. `learned` lists the lessons this player has already answered rightly, each with its answer and reason. `POST /api/lessons/answer` with `{ lesson, choice }` answers it: one try a day, after a first trade.
