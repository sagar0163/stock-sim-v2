# Business Requirements Document: Stock Simulation Game

| | |
|---|---|
| Version | 1.0 (draft) |
| Date | 2026-11-28 |
| Owner | Sagar Jadhav |
| Baseline code | `main` at commit `f856cb0` (2026-09-18) |
| Status | Draft. Decisions in section 13 are open |

## 1. Baseline

`stock-sim-v2` is the baseline: the most developed full-stack version of the game, with a Node/Express/MongoDB backend, a single-page Vue UI, a spec and an API document. Earlier prototypes were reviewed. The original planning notes in [stock-simulation-game](https://github.com/sagar0163/stock-simulation-game) are the source of the liquidity pool requirement (FR-19).

## 2. Executive summary

The product is a virtual stock trading game: players get virtual cash, trade stocks at changing prices, and compete on a leaderboard. No real money is involved.

The baseline has most of the backend features in outline but was **not usable at the baseline commit**. The web UI failed during startup, there was no way to open the market screen, profit and loss was calculated wrongly, any logged-in player could move market prices, and there were no tests. These blockers (apart from tests) are addressed in section 8. The first release must also close the remaining gaps before adding features.

Recommendation: **stay on Node.js and convert to TypeScript**. See section 10.

## 3. Business objectives

| ID | Objective | Proposed measure |
|---|---|---|
| BO-1 | Let beginners practise trading without financial risk | A new player completes a first trade within 3 minutes of registering |
| BO-2 | Keep play fair and trustworthy | Zero ledger mismatches; no player can alter prices except by game rules |
| BO-3 | Give a reason to return | Leaderboard, challenges, market events live; 7-day return rate tracked |
| BO-4 | Serve as a portfolio-quality project | CI runs real tests; one-command setup works from the README |

The measures are proposals. None is defined in the existing documents.

## 4. Users

| Role | Needs |
|---|---|
| Player (beginner, finance student, casual gamer) | Register, trade, track results, compete |
| Administrator | Create market events, reset or adjust the market, moderate players |
| Guest | Browse prices and the leaderboard |

## 5. Scope

**In scope for release 1:** web app, accounts, market data and simulation, buy and sell at market price, portfolio, watchlist, history, leaderboard, administrator-controlled market events, responsive layout.

**Later phases:** liquidity pool economy, AI traders, challenges and XP, mobile app.

**Out of scope:** real-money trading, payments, brokerage connections, investment advice.

## 6. Business rules

| ID | Rule |
|---|---|
| BR-1 | A new player starts with 100,000 in virtual cash |
| BR-2 | Quantity is a positive whole number |
| BR-3 | A buy needs enough cash; a sell needs enough shares. No short selling or margin |
| BR-4 | A trade executes at the server's current price; the client never supplies a price |
| BR-5 | Cash, holdings and the transaction record change together or not at all |
| BR-6 | Money is stored as exact values (integer minor units or decimal), never floating point |
| BR-7 | Total value = cash + sum of (quantity × current price). Total P&L = total value − starting capital − later top-ups |
| BR-8 | Only administrators can create or end market events |
| BR-9 | Each symbol uses one price source at a time, live or simulated. The UI shows which |

## 7. Functional requirements

Status: **Done** works by code reading, **Partial** incomplete or defective, **Missing** not built. Priority: P0 blocks release, P1 release 1, P2 later.

| ID | Requirement | Pri | Status | Gap |
|---|---|---|---|---|
| FR-01 | Register, log in, log out | P0 | Partial | API exists; UI fails at startup (D-01) |
| FR-02 | Restore session on reload | P0 | Partial | UI never calls `/auth/me`; balance shows zero |
| FR-03 | Roles: player and administrator | P0 | Missing | |
| FR-04 | List, search, filter and sort stocks | P0 | Partial | API exists; market screen unreachable |
| FR-05 | Load the stock universe by one documented command | P0 | Partial | See D-07 |
| FR-06 | Live price updates pushed to the UI | P0 | Partial | Update replaces filtered list; portfolio does not refresh |
| FR-07 | Real market data with caching and fallback | P1 | Partial | See D-08 |
| FR-08 | Buy and sell at market price with confirmation | P0 | Partial | Not atomic (D-05); no confirmation step |
| FR-09 | Portfolio with value and P&L per position and total | P0 | Partial | Total P&L wrong (D-03) |
| FR-10 | Watchlist with add, remove, quick buy | P1 | Partial | Search box never returns results; no quick buy |
| FR-11 | Transaction history filtered by type, symbol, date | P1 | Partial | No date filter, no UI filters |
| FR-12 | Leaderboard, all-time | P1 | Partial | Refreshes every 5 minutes; `totalTrades` returns holding count |
| FR-13 | Daily and weekly leaderboard | P2 | Missing | `period` parameter ignored |
| FR-14 | Dashboard: daily P&L, top movers, news | P1 | Partial | Totals and holdings only; `/movers` unreachable (D-06) |
| FR-15 | Price charts and sparklines | P1 | Missing | History is stored (last 100 points) |
| FR-16 | Market events that affect prices and expire | P1 | Partial | No admin check, no expiry, no live notification |
| FR-17 | Administrator tools | P1 | Partial | Command-line script does not run (D-04) |
| FR-18 | Works on phones | P1 | Missing | Fixed sidebar and fixed 3 or 4 column grids |
| FR-19 | Liquidity pool: starting capital and top-ups come only from the pool; fixed amount added every 10 minutes | P2 | Missing | From the original plan in `stock-simulation-game` |
| FR-20 | AI traders and generated news | P2 | Missing | Original plan; "optional" in the v2 spec |
| FR-21 | Challenges, XP, levels, achievements, analytics | P2 | Missing | Prototyped in an earlier mobile app |

## 8. Defects to fix before release

**Update 2026-11-28:** the release blockers D-01, D-02, D-03, D-04, D-06, D-07, D-09 and D-10, and the FR-02 session restore gap, were fixed in pull request 11 and checked against a MongoDB 6 database. D-05 (atomic trades) was fixed afterwards using MongoDB transactions, which require a replica set. The tables in sections 7, 8 and 11 and their line numbers describe the baseline commit, before these fixes. The old signing keys remain in git history, so any deployment that used them needs a new key.

**Update 2026-11-28 (version 2.0):** the work that followed also addresses D-08 and the gaps in live updates, trade confirmation, dashboard, charts, events with expiry, mobile layout, input validation, rate limiting, tests and CI. The requirement tables have not been re-audited line by line. Still open: the decisions in section 13 and the features that depend on them.

"Checked" shows how each was confirmed. The application was not started against a database.

| ID | Severity | Defect | Where | Checked |
|---|---|---|---|---|
| D-01 | Critical | `addToWatchlist` is returned but never defined, so Vue setup throws `ReferenceError` | `frontend/index.html:602` | Script run with a Vue stub |
| D-02 | Critical | Any logged-in user can create events that change prices, and end events. Each event is limited to ±20%, but events can be repeated without limit | `backend/routes/market.js:18,67` | Code read |
| D-03 | Critical | Total P&L is wrong: a new player shows −100,000 | `backend/routes/portfolio.js:39` | Formula evaluated |
| D-04 | High | Syntax error; the admin script cannot run | `backend/scripts/admin.js:13` | `node --check` |
| D-05 | High | User and transaction are saved separately; a failure between them loses history | `backend/routes/portfolio.js:116-117,198-199` | Code read |
| D-06 | Medium | `/:symbol` is declared before `/movers` and captures it | `backend/routes/stocks.js:40,79` | Code read |
| D-07 | High | Seeding: without `data/sp500.json` only one stock loads. The fetch script saves Wikipedia sector names that do not match the schema's allowed list, so seeding is expected to fail after deleting existing stocks. The README does not mention seeding | `backend/scripts/seed.js`, `fetch-sp500.js`, `models/Stock.js` | Code read |
| D-08 | High | Live quotes and random movement overwrite each other on the same symbol. Back-to-back requests hit the 1-second limiter. `data/` may not exist, so the cache cannot be saved | `services/marketSimulator.js`, `marketDataService.js` | Code read |
| D-09 | High | Navigation has no button for the market view, so players cannot find stocks to buy | `frontend/index.html:92-113` | Text search |
| D-10 | High | Signing key is committed in `docker-compose.yml`; `.env.example` ships a usable default | repo root, `backend/` | Code read |
| D-11 | Medium | No rate limiting, open CORS, raw error messages returned, search input used as a regular expression | `server.js`, routes | Code read |
| D-12 | Medium | Every tick saves each stock one by one every 5 seconds; with about 500 stocks ticks can overlap | `services/marketSimulator.js` | Code read, not load tested |
| D-13 | Medium | CI hides failures (`lint \|\| true`, `build \|\| true`, container test cannot fail on a crashed app). No tests exist | `.github/workflows/ci.yml` | Code read |

The latest CI runs on `main` pass despite D-01, D-03 and D-04.

## 9. Non-functional requirements (proposed targets)

| ID | Area | Requirement |
|---|---|---|
| NFR-1 | Performance | 95% of API requests under 300 ms with 500 concurrent players |
| NFR-2 | Real-time | A price tick for 500 stocks completes and reaches clients within 2 s |
| NFR-3 | Integrity | Trades are atomic and safe under concurrent requests; a repeated request does not trade twice |
| NFR-4 | Security | Secrets only from environment; rate-limited login; role checks; restricted CORS |
| NFR-5 | Quality | Automated tests cover all trading and money rules; CI fails on any error |
| NFR-6 | Operability | Health check reports database state; structured logs; documented backup and restore |
| NFR-7 | Privacy | Store only username, email, password hash; support account deletion |
| NFR-8 | Compatibility | Current browsers, screens from 360 px wide |
| NFR-9 | Platform | A supported Node.js LTS release (the repo pins Node 18, which is past end of life) |

## 10. Technology choice: Node.js, Go or Rust

| Criterion | Node.js + TypeScript | Go | Rust |
|---|---|---|---|
| Reuse of current code | High | None (rewrite) | None (rewrite) |
| Fit for API plus WebSocket, mostly waiting on I/O | Good | Very good | Very good |
| CPU-heavy simulation (many AI traders, order matching) | Weak on one thread; needs workers | Strong, simple concurrency | Strongest |
| Shared language with the Vue frontend | Yes | No | No |
| Development speed for a solo developer | Fast | Fast after setup | Slowest |
| Deployment size and memory | Larger | Small single binary | Smallest |

**Recommendation: Node.js with TypeScript.**

- The defects are logic, security and UI errors. Changing language fixes none of them.
- At the proposed scale (500 players, 500 stocks, 5-second ticks) the work is mainly database and network I/O. This is a judgement from the design; nothing has been load tested.
- The spec and the original plans already assume JavaScript.

**Move the market engine to Go if** release 3 adds order matching or thousands of AI traders and profiling shows the Node process cannot meet NFR-2. Keep the engine in its own module with no web framework code so that it can be moved. Go is also reasonable if learning Go is itself a goal; that is a personal choice, not a technical need.

**Rust is not recommended.** Its strengths are very low latency and tight memory control, which a game ticking every 5 seconds does not need.

**Database (separate decision):** move from MongoDB to PostgreSQL during the TypeScript conversion. Trades, balances and the liquidity pool are ledger data that benefit from transactions and constraints. MongoDB can also do transactions on a replica set, so staying is possible; the current single-container setup would need to change either way.

**Frontend:** keep Vue 3, but build it with Vite as components instead of one HTML file loading scripts from public CDNs. Keep one frontend.

## 11. Documentation review

| Document | Findings |
|---|---|
| `SPEC.md` | Best statement of intent. Differs from code: search is `/search/:query` not `?q=`; event `impact` is a number not an object; charts, daily/weekly boards, news, AI traders not built. No non-functional requirements, roles or trading rules. "Responsive UI" is not met |
| `README.md` | Setup omits seeding and the Finnhub key; claims 20 default stocks (code falls back to 1); lists 4 of the route groups' endpoints, leaving out watchlist, transactions and market |
| `API.md` | Missing `/stocks/movers`, `/stocks/meta/sectors`, `/stocks/prices/all`, `/leaderboard/my-rank`, `/transactions/summary`, `/portfolio/:symbol`, event create and delete, `/health`, `market-event` socket event |
| `CHANGELOG.md` | Stops at 1.0.0; the four September fixes are not recorded |
| `CONTRIBUTING.md` and `Makefile` | Refer to `npm test`, which does not exist |
| `.env.example` | No `FINNHUB_API_KEY`; `FRONTEND_URL` is not used by the code |
| `Dockerfile`, compose | Frontend not served; compose volume replaces the image's `data/` folder |
| Planning notes (`stock-simulation-game` repository) | Three files describing a MEAN stack, rupee amounts and a liquidity pool. Not carried into the v2 spec |

Missing documents: architecture overview, data model with constraints, deployment guide, test plan, security notes.

## 12. Roadmap

| Phase | Content | Exit criteria |
|---|---|---|
| 0. Make it work | D-01, D-02, D-03, D-04, D-06, D-07, D-09, D-10 | A new player can register, buy, sell and see correct P&L from a clean setup |
| 1. Solid core | TypeScript, database decision, atomic trades, tests, honest CI, D-05, D-08, D-11 to D-13 | NFR-3 to NFR-5 met |
| 2. Complete release 1 | Charts, dashboard, filters, events with expiry, admin tools, mobile layout, updated documents | All P0 and P1 requirements accepted |
| 3. Game depth | Liquidity pool, AI traders, challenges and XP, periodic leaderboards, mobile wrapper | Pool total always reconciles with player cash plus pool balance plus scheduled additions |

## 13. Open decisions

1. Is the liquidity pool economy (FR-19) part of the product? It changes the money model, so decide before the database work. If trades also move money into or out of the pool, define that flow.
2. Currency: dollars (v2) or rupees (original plan)?
3. Market: real prices, fully simulated, or a player-selectable mode? Check the data provider's terms before showing real quotes to other users.
4. Database: PostgreSQL (recommended) or MongoDB?
5. Is a mobile app required, and if so, a web wrapper or a native app?

## 14. Risks

| Risk | Mitigation |
|---|---|
| Rewrite stalls the project | Fix in place first (phase 0); convert module by module |
| Data provider limits or terms | Simulated mode works without any provider |
| Work spread across several prototypes | Treat this repository as the only baseline |
| Players mistake the game for advice | State that it is a simulation with no real money |

## 15. Release 1 acceptance criteria

1. A player can register and log in, and stays logged in after reload.
2. A new player has 100,000 virtual cash and zero P&L.
3. Prices update on screen without reload.
4. Buy and sell follow BR-2 to BR-6, including under concurrent requests.
5. Portfolio, history and leaderboard agree with each other.
6. A non-administrator cannot change market state.
7. The layout is usable at 360 px.
8. A clean checkout runs by following the README, and CI tests pass.
