-- Safe to run again: the server applies this at every start.
--
-- Money in columns named *_cents (and cash, savings, loans, shorts, accounts) is whole integer
-- cents. Share quantities are exact, to thousandths. Prices are dollars a share.
-- Text that is sorted or compared by code points uses the "C" collation.

CREATE TABLE IF NOT EXISTS users (
  id          text COLLATE "C" PRIMARY KEY,
  seq         bigserial,
  username    text COLLATE "C" NOT NULL UNIQUE CHECK (char_length(username) >= 3),
  email       text COLLATE "C" NOT NULL UNIQUE,
  password    text NOT NULL,
  role        text NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'admin', 'bot')),
  cash        bigint NOT NULL DEFAULT 0 CHECK (cash >= 0),
  money_due   boolean,
  lessons_done text[] NOT NULL DEFAULT '{}',
  lesson_day  text,
  lesson_cents bigint NOT NULL DEFAULT 0,
  watchlist   text[] NOT NULL DEFAULT '{}',
  achievements jsonb NOT NULL DEFAULT '[]',
  challenges  jsonb NOT NULL DEFAULT '[]',
  resets      integer NOT NULL DEFAULT 0,
  last_reset_at timestamptz(3),
  bust_at     timestamptz(3),
  gone_at     timestamptz(3),
  created_at  timestamptz(3) NOT NULL,
  -- Accounts of version 2, waiting for "npm run migrate"
  legacy_balance double precision,
  legacy_portfolio jsonb
);
CREATE INDEX IF NOT EXISTS users_bots ON users (role) WHERE role = 'bot';

CREATE TABLE IF NOT EXISTS stocks (
  id             text COLLATE "C" PRIMARY KEY,
  seq            bigserial,
  symbol         text COLLATE "C" NOT NULL UNIQUE,
  name           text COLLATE "C" NOT NULL,
  price          double precision NOT NULL CHECK (price >= 0),
  ref            double precision,
  k              double precision,
  -- Not checked for sign: it can dip while a failed company's shares are written off
  issued         numeric(20,3),
  maker_shares   numeric(20,3) CHECK (maker_shares >= 0),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'distressed')),
  distress_days  integer NOT NULL DEFAULT 0,
  listed_at      timestamptz(3),
  bank           text,
  previous_price double precision NOT NULL DEFAULT 0,
  change         double precision NOT NULL DEFAULT 0,
  change_percent double precision NOT NULL DEFAULT 0,
  day_open       double precision NOT NULL DEFAULT 0,
  dividend_period integer,
  results        jsonb,
  total_return   double precision NOT NULL DEFAULT 1,
  day_date       text NOT NULL DEFAULT '',
  volume         bigint NOT NULL DEFAULT 0,
  sector         text COLLATE "C" NOT NULL,
  market_cap     text NOT NULL DEFAULT 'N/A',
  description    text NOT NULL DEFAULT '',
  price_history  jsonb NOT NULL DEFAULT '[]',
  last_updated   timestamptz(3) NOT NULL
);

-- The central bank's rules and the commercial banks
CREATE TABLE IF NOT EXISTS banks (
  id            text COLLATE "C" PRIMARY KEY,
  seq           bigserial,
  name          text COLLATE "C" NOT NULL,
  symbol        text COLLATE "C" NOT NULL UNIQUE,
  style         text NOT NULL,
  deposit_margin double precision NOT NULL,
  loan_margin   double precision NOT NULL,
  lends_up_to   double precision NOT NULL,
  opened_at     timestamptz(3) NOT NULL,
  failed_at     timestamptz(3),
  owed          bigint NOT NULL DEFAULT 0 CHECK (owed >= 0),
  owed_day      text,
  repriced_day  text
);

CREATE TABLE IF NOT EXISTS holdings (
  user_id  text COLLATE "C" NOT NULL REFERENCES users ON DELETE CASCADE,
  symbol   text COLLATE "C" NOT NULL REFERENCES stocks (symbol),
  name     text NOT NULL,
  quantity numeric(20,3) NOT NULL CHECK (quantity > 0),
  cost     bigint NOT NULL CHECK (cost >= 0),
  pos      integer NOT NULL,
  PRIMARY KEY (user_id, symbol)
);
CREATE INDEX IF NOT EXISTS holdings_symbol ON holdings (symbol);

CREATE TABLE IF NOT EXISTS savings (
  user_id text COLLATE "C" NOT NULL REFERENCES users ON DELETE CASCADE,
  bank    text COLLATE "C" NOT NULL REFERENCES banks,
  cents   bigint NOT NULL CHECK (cents >= 0),
  settled bigint NOT NULL CHECK (settled >= 0),
  carry   double precision NOT NULL DEFAULT 0,
  day     text,
  pos     integer NOT NULL,
  PRIMARY KEY (user_id, bank)
);
CREATE INDEX IF NOT EXISTS savings_bank ON savings (bank);

CREATE TABLE IF NOT EXISTS shorts (
  user_id  text COLLATE "C" NOT NULL REFERENCES users ON DELETE CASCADE,
  symbol   text COLLATE "C" NOT NULL REFERENCES stocks (symbol),
  name     text NOT NULL,
  quantity numeric(20,3) NOT NULL CHECK (quantity > 0),
  margin   bigint NOT NULL CHECK (margin >= 0),
  -- Charges and dividends come out of this, so it has no lower limit
  held     bigint NOT NULL,
  carry    double precision NOT NULL DEFAULT 0,
  day      text,
  pos      integer NOT NULL,
  PRIMARY KEY (user_id, symbol)
);
CREATE INDEX IF NOT EXISTS shorts_symbol ON shorts (symbol);

-- At most one loan each. Its company may fail while the debt remains.
CREATE TABLE IF NOT EXISTS loans (
  user_id   text COLLATE "C" PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  bank      text COLLATE "C" NOT NULL REFERENCES banks,
  symbol    text COLLATE "C" NOT NULL,
  quantity  numeric(20,3) NOT NULL CHECK (quantity >= 0),
  cents     bigint NOT NULL CHECK (cents > 0),
  carry     double precision NOT NULL DEFAULT 0,
  day       text,
  warned_at timestamptz(3)
);
CREATE INDEX IF NOT EXISTS loans_bank ON loans (bank);
CREATE INDEX IF NOT EXISTS loans_symbol ON loans (symbol);

-- The game's own accounts. Only 'supply' (all money ever made) and the old 'treasury' may be negative.
CREATE TABLE IF NOT EXISTS accounts (
  id    text COLLATE "C" PRIMARY KEY CHECK (id ~ '^(treasury|maker|bank|supply|lender:[a-z]+)$'),
  cents bigint NOT NULL DEFAULT 0,
  fees  bigint NOT NULL DEFAULT 0,
  CONSTRAINT accounts_not_negative CHECK (id IN ('supply', 'treasury') OR cents >= 0)
);

-- Only ever added to. Each entry balances (services/ledger.js). No foreign key on the player:
-- the books are kept even if an account is removed.
CREATE TABLE IF NOT EXISTS ledger_entries (
  id         text COLLATE "C" PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('issue', 'grant', 'trade', 'topup', 'reset', 'convert', 'supply', 'delist',
    'recharge', 'capital', 'deposit', 'withdraw', 'loan', 'repay', 'interest', 'loss', 'protect', 'dividend', 'wage')),
  postings   jsonb NOT NULL CHECK (jsonb_array_length(postings) > 0),
  user_id    text COLLATE "C",
  request_id text,
  created_at timestamptz(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_entries_user ON ledger_entries (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS transactions (
  id            text COLLATE "C" PRIMARY KEY,
  user_id       text COLLATE "C" NOT NULL REFERENCES users ON DELETE CASCADE,
  symbol        text COLLATE "C" NOT NULL,
  name          text NOT NULL,
  type          text NOT NULL CHECK (type IN ('buy', 'sell', 'writeoff', 'dividend', 'short', 'cover')),
  quantity      numeric(20,3) NOT NULL CHECK (quantity >= 0.001),
  price         double precision NOT NULL,
  fee           bigint NOT NULL DEFAULT 0,
  total         bigint NOT NULL,
  balance_after bigint NOT NULL,
  realized_pnl  bigint,
  reason        text,
  request_id    text,
  "timestamp"   timestamptz(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS transactions_history ON transactions (user_id, "timestamp" DESC, id DESC);
CREATE INDEX IF NOT EXISTS transactions_symbol ON transactions (user_id, symbol);
CREATE UNIQUE INDEX IF NOT EXISTS transactions_request ON transactions (user_id, request_id) WHERE request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS orders (
  id           text COLLATE "C" PRIMARY KEY,
  user_id      text COLLATE "C" NOT NULL REFERENCES users ON DELETE CASCADE,
  symbol       text COLLATE "C" NOT NULL,
  name         text NOT NULL,
  side         text NOT NULL CHECK (side IN ('buy', 'sell')),
  type         text NOT NULL CHECK (type IN ('limit', 'stop')),
  quantity     numeric(20,3) NOT NULL CHECK (quantity >= 0.001),
  price        double precision NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'filled', 'cancelled', 'failed')),
  reason       text,
  filled_price double precision,
  created_at   timestamptz(3) NOT NULL,
  closed_at    timestamptz(3)
);
CREATE INDEX IF NOT EXISTS orders_waiting ON orders (status, created_at);
CREATE INDEX IF NOT EXISTS orders_user ON orders (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS snapshots (
  user_id text COLLATE "C" NOT NULL REFERENCES users ON DELETE CASCADE,
  date    text COLLATE "C" NOT NULL,
  value   bigint NOT NULL,
  PRIMARY KEY (user_id, date)
);
CREATE INDEX IF NOT EXISTS snapshots_date ON snapshots (date, user_id);

CREATE TABLE IF NOT EXISTS benchmarks (
  user_id text COLLATE "C" PRIMARY KEY REFERENCES users ON DELETE CASCADE,
  since   timestamptz(3) NOT NULL,
  value   bigint NOT NULL,
  prices  jsonb NOT NULL DEFAULT '[]'
);

-- Purchases with real money are never removed along with an account
CREATE TABLE IF NOT EXISTS recharges (
  id            text COLLATE "C" PRIMARY KEY,
  user_id       text COLLATE "C" NOT NULL REFERENCES users,
  game_cents    bigint NOT NULL CHECK (game_cents > 0),
  real_cents    bigint NOT NULL CHECK (real_cents >= 0),
  currency      text NOT NULL,
  factor        double precision NOT NULL,
  payment_id    text NOT NULL UNIQUE,
  status        text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'failed', 'expired', 'refund_due', 'refunded')),
  expires_at    timestamptz(3) NOT NULL,
  paid_at       timestamptz(3),
  refunded_at   timestamptz(3),
  clawed_cents  bigint NOT NULL DEFAULT 0,
  shortfall_cents bigint NOT NULL DEFAULT 0,
  created_at    timestamptz(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS recharges_user ON recharges (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS market_events (
  id          text COLLATE "C" PRIMARY KEY,
  title       text NOT NULL,
  description text NOT NULL,
  type        text NOT NULL DEFAULT 'neutral' CHECK (type IN ('positive', 'negative', 'neutral')),
  sectors     text[] NOT NULL DEFAULT '{}',
  impact      double precision NOT NULL DEFAULT 0 CHECK (impact BETWEEN -20 AND 20),
  start_time  timestamptz(3) NOT NULL,
  end_time    timestamptz(3),
  moves       jsonb,
  source      text NOT NULL DEFAULT 'admin' CHECK (source IN ('admin', 'auto', 'story')),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS market_events_latest ON market_events (start_time DESC);
CREATE INDEX IF NOT EXISTS market_events_running ON market_events (active, end_time);

CREATE TABLE IF NOT EXISTS stories (
  id         text COLLATE "C" PRIMARY KEY,
  template   text NOT NULL,
  targets    jsonb NOT NULL DEFAULT '[]',
  bank       text,
  name       text,
  outcome    text NOT NULL,
  signal     text NOT NULL CHECK (signal IN ('strong', 'weak')),
  step       integer NOT NULL DEFAULT 0,
  next_at    timestamptz(3) NOT NULL,
  done       boolean NOT NULL DEFAULT false,
  created_at timestamptz(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS stories_due ON stories (done, next_at);

CREATE TABLE IF NOT EXISTS daily_bars (
  symbol text COLLATE "C" NOT NULL,
  date   text COLLATE "C" NOT NULL,
  open   double precision,
  high   double precision,
  low    double precision,
  close  double precision,
  PRIMARY KEY (symbol, date)
);

CREATE TABLE IF NOT EXISTS market_index (
  id     text PRIMARY KEY,
  level  double precision NOT NULL,
  prices jsonb NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS delistings (
  id        text COLLATE "C" PRIMARY KEY,
  symbol    text COLLATE "C" NOT NULL UNIQUE,
  name      text NOT NULL,
  sector    text,
  reason    text NOT NULL DEFAULT 'bankruptcy' CHECK (reason IN ('bankruptcy')),
  last_price double precision,
  holders   integer NOT NULL DEFAULT 0,
  shares_written_off numeric(20,3) NOT NULL DEFAULT 0,
  at        timestamptz(3) NOT NULL
);

-- Single rows, each with the id 'state'
CREATE TABLE IF NOT EXISTS lifecycle_state (id text PRIMARY KEY, day text NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS growth_state (
  id text PRIMARY KEY,
  rate_percent double precision NOT NULL,
  source text NOT NULL DEFAULT '',
  set_at timestamptz(3) NOT NULL,
  last_issued_day text NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS central_bank (id text PRIMARY KEY, rate double precision NOT NULL, history jsonb NOT NULL DEFAULT '[]');
