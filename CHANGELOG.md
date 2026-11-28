# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Changed
- MongoDB must run as a replica set; the server refuses to start otherwise. Docker Compose sets one up.

### Security
- Creating and ending market events requires the administrator role.
- Removed the JWT secret from `docker-compose.yml` and `.env.example`; the previously published values are refused.

### Fixed
- A failure during a buy or sell could change cash and holdings without recording the transaction.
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
