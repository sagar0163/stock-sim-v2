# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

- The interface is reworked around five places that are the same on every device: Floor, Market, Portfolio, Learn and Ranks. Watchlist and News are part of Market, History and Banks part of Portfolio, and the shop, currency and sign-out are in the account menu. Old addresses still work.
- A company opens on its facts before the order. An order to buy shows the rise it needs to break even, what a usual day does to it, and how much of the player's money it is. Short selling is a side of the same ticket, with what it makes or loses at other prices and a confirm step.
- The Floor shows the gap to the market beside net worth and always names one next step. New players get a five-step first day in place of the slide show. Lessons already learned can be read again, and a page explains every word the game uses.
- Balance: shares now drift up (about 9% a game year expected, with good and bad years), companies run into trouble a quarter as often, and every one-sided story has a mirror twin, so no sector wins from stories on average. Bank shares earn extra for the risk of their stories.
- Fixed: a dropped database connection no longer stops the server; one failing part of a market tick no longer stops the rest; a failure can no longer lose a day's company events or a story; local data files are left out of the Docker image; `make clean` keeps the database; lint fails on a broken file.
- Failed companies now count in the market comparison and index. Added `make backup` and `make restore`.
- Fixed: trade awards are dated when earned, not when first viewed; average prices are rounded; refusing to pledge shares that a waiting sell order covers now says so; the API docs list the buy reasons and say which shares orders set aside.
- Bot traders hold more companies, do not buy back what they sold within a day, and sell a company in trouble (except those without a plan). Trend followers let gains run behind a stop that follows the price up.
- Bot traders now take gains, and one that holds all the companies it means to sometimes swaps its weakest for another, so they keep trading. Long-term holders only take large gains.
- Bot traders look at the market five times as often, and more often while they hold nothing, so a new market is not left without trades.
- PostgreSQL replaces MongoDB. Set `DATABASE_URL` instead of `MONGODB_URI` (tests: `TEST_DATABASE_URL`). A game stored in MongoDB is not converted.
- Fixed: a transaction that the database ran again could give a new account its starting money twice.

## [3.0.0] - Unreleased

**Upgrading:** back up the database, stop the server and run `npm run migrate` once. See "Upgrading from 2.0" in the README.

### Added
- Banks can fail. Stories about a bank give warning signs, some of them false. On failure the central bank protects savings up to a limit, loans move to another bank, the shares are written off, and a new bank is licensed if fewer than four are left.
- Saving with and borrowing from the banks (the **Banks** screen): loans are made against shares, which cannot be sold until repaid; too large a fall brings a warning and then a sale. Savings and debts count in your total value.
- Five competing commercial banks, capitalised from the vault and listed as stocks, with deposit and loan rates that follow the policy rate (`GET /api/market/banks`). They do not fail by chance.
- A central bank policy rate (starting at 6%), shown with the money figures and at `GET /api/market/central-bank`. It moves by 0.25 only when a rates story ends.
- News told as stories in four parts over a few days: a hint, a report, a distraction and an ending. Some hints come to nothing. Prices move to the average of the endings still possible, so no clue is free money. `STORIES=false` turns them off; `STORY_BEAT_MS` sets the time between parts (a day by default).
- Waiting orders are checked when placed: a limit buy needs the cash for its full cost at the limit, and shares already promised to other waiting sell orders cannot be promised again. A missing `quantity` is named in the error.
- A closed economy: a central bank holds all the money in a fixed supply, a treasury issues shares, a market maker is the other side of every trade, and every movement is recorded in a double-entry ledger.
- Orders move prices. Order forms and held buttons show what you will pay or receive, the fee and the price afterwards.
- A "Where the money is" summary on the leaderboard, and `GET /api/market/economy`.
- `GET /api/stocks/:symbol/quote`, and an optional `worstTotal` that refuses an order if the price has moved too far.
- A check every minute that stops trading if the accounts do not add up.
- `npm run migrate` to convert accounts from 2.0, with a `--dry-run` option.
- On phones, tapping a company opens a trade sheet, and a "Buy or sell" bar stays on screen.
- A three-step walkthrough on a player's first visit, also under "How to play".
- Updated `engine.io`, `ws` and `socket.io-adapter` for denial-of-service advisories.
- Help for learners: a note after each trade, an explanation under each headline, tap-to-explain terms, and a comparison with holding every company (`comparison` in `GET /api/portfolio`).

- Charts for 1 month, 3 months and 1 year, with the average of all companies, and `GET /api/stocks/:symbol/daily`. A simulated market with no history is given an invented year.
- Limit and stop-loss orders that wait for a price, listed under Portfolio, and `/api/orders`.
- New companies list from time to time, and a company can come under a cloud and then fail: its shares are written off (a "written off" entry in history), open orders on it end and it leaves the market. Companies show `status` ("active" or "distressed") in `GET /api/stocks`. Failures and listings only happen in simulated mode, once a day, and can be turned off with `LIFECYCLE=false`.
- Fractional shares, down to a thousandth of a share. The ledger and the accounts check compare share balances to the thousandth. An order worth less than a cent is refused.
- The money supply grows daily by a public rule: the bank issues a share of the supply into its vault at a yearly rate that follows India's GDP growth, set by an administrator from each quarterly figure (`GET`/`PUT /api/market/growth`). The first day only starts the count.
- Bot traders in a simulated market: 15 accounts funded from the vault, with five styles: trend followers with stop-losses, value investors, long-term holders, news followers and random traders. Each keeps to a few companies and some cash, and trades a few times a day at most. A bot grows careful as it loses; below a quarter of its starting money it goes bust, sells up, returns the rest to the vault and is replaced some days later. They trade under the same rules and costs as players and move prices. All of them together can hold so little of one company that they move its price by less than a round trip costs, so they cannot be milked. They are not on the leaderboard, and the economy summary shows them separately (`bots`, `heldByBots`). Turn them off with `BOTS=false`.
- A recharge shop: a player buys game dollars with real money and the bank pays them out of its vault, so nothing is created. The price follows supply and demand: it is set by what is left in the vault and rises without limit as it empties, with no cap on an order or a day, and each order shows the price after it. Game dollars arrive only when the payment provider confirms (a signed webhook); a refund takes back the cash the player still holds. Only a test provider exists, so no real money moves. Money a player buys is counted as money put in, not as a gain, on the leaderboard, the portfolio, the comparison and the awards. `GET /api/recharge`, `GET /api/recharge/quote`, `POST /api/recharge`, and a Shop screen.
- A central bank vault holds a fixed money supply, and players start with $100 (set by `GAME_SCALE`, default 0.001; the amounts in the rules below are for 1). New players, the market maker and resets are paid from it, and sign-ups or sales are refused if it runs out. A market that had a treasury is upgraded on start, with no change to money in circulation.

### Changed
- Simulated companies move partly together, as a market and by sector, and swing about 2% a day instead of about 6%.
- **Breaking:** money is stored in whole cents, and 2.0 databases must be converted.
- **Breaking:** trading in simulated mode costs a 0.2% spread and a 0.1% fee on each side.
- A player can put at most $200,000 into one company.
- A company that reaches the 20% daily limit cannot be bought or sold until the next day.
- Holdings and total value are measured as what selling now would pay.
- Starting again is limited to once a week.
- The trade panel is shorter: company results and the dividend share one line to open, the button for the next step stays in view, and the reason for buying is asked on the confirmation.
- Awards are split into lessons, challenges and badges, and the leaderboard opens with the top 20.
- A page that fails to load says so and offers to try again, instead of looking empty. Repeated messages no longer pile up.
- Price charts cover at least 1% of the price and show prices at the side, so a tiny move looks tiny. The chart says when a move is smaller than the cost of trading.
- The portfolio bar includes savings and money locked for shorts, with any debt listed under it. The note after a purchase gives the real cost of that order, and a held button orders at least $5 where possible.
- `npm run seed` only works on a database whose market has not opened.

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
