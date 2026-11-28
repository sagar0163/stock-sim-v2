# Changelog

All notable changes to this project will be documented in this file.

## [2.0.0] - Unreleased

### Added
- The Floor, the new home screen: a market map by sector, one-minute price predictions you draw or call up or down, hold-to-trade buttons, and your money shown to scale. Predictions earn points only and are stored in the browser.
- Price charts, a market news feed with expiring events, achievements, daily and weekly leaderboards, and a fresh start for players below $50,000.
- Confirmation step for orders typed into the order form (on the Floor, letting go of a held button places the order); repeated requests with the same `requestId` trade once.
- Automated tests, and `GET /api/health` that reports database problems.

### Changed
- **Breaking:** the API returns amounts as numbers.
- The web app was rebuilt for phones and desktops and is served by the backend on port 3000. It loads no third-party scripts.
- Prices move gently and at random, with no pull towards any level. A price that moves 20% from the day's open stops until the next day. Change is measured from that open.
- Prices come from Finnhub only when `FINNHUB_API_KEY` is set.
- MongoDB must run as a replica set; the server refuses to start otherwise. Docker Compose sets one up and publishes the database to the local computer only.
- Node.js 20 or later is required. The container runs on Node.js 24 as a non-root user.
- CI fails when linting or tests fail.

### Security
- Creating and ending market events requires the administrator role.
- Removed the JWT secret from `docker-compose.yml` and `.env.example`; the previously published values are refused.
- Input validation, sign-in and request rate limits, security headers, and cross-site requests refused by default.
- Passwords need at least 8 characters.
- Updated dependencies.

### Fixed
- A failure during a buy or sell could change cash and holdings without recording the transaction.
- Live updates reset the market search and sector filter, and the trade window showed old prices.
- Fractional share orders, invalid page numbers and some search text caused errors or were accepted.
- Watchlist changes could fail during a trade.
- Web UI failed at startup because `addToWatchlist` was undefined.
- Market screen was missing from the navigation.
- Balance, watchlist and history did not load after reload or sign-in.
- Total P&L was wrong (a new player showed -100,000).
- `/api/stocks/movers` was unreachable.
- Admin script had a syntax error.
- S&P 500 fetch read the wrong column, and seeding could leave the market empty.

## [1.0.0] - 2026-02-22

### Added
- Core backend with Node.js and Express.
- MongoDB models for Users, Stocks, Transactions, and Market Events.
- Authentication system with JWT.
- Market simulation service with real-time updates via Socket.io.
- Portfolio management (Buy/Sell logic).
- Leaderboard system.
- Watchlist functionality.
- Vue.js 3 frontend with a responsive dashboard.
- Real-time market price feed in the UI.
- Project specification and API documentation.
- Docker and Docker-compose support.
- Initial seed data for 20 major stocks.
