/* global Vue, io, Floor, Learn */
const { createApp, ref, reactive, computed, watch, nextTick, onMounted, h } = Vue;

const { money, realMoney } = Currency;
const signedMoney = (value) => (Number(value) > 0 ? '+' : '') + money(value);
const signedPercent = (value) => {
  const n = Number(value) || 0;
  return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(2) + '%';
};
// Colour is never the only signal: figures also carry a sign and, where shown, an arrow
const trend = (value) => (Number(value) > 0 ? 'up' : Number(value) < 0 ? 'down' : 'flat');
const arrow = (value) => (Number(value) > 0 ? '▲' : Number(value) < 0 ? '▼' : '•');
const when = (value) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const round = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
const newRequestId = () => (crypto.randomUUID
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);

const linePath = (values, width, height, pad = 2, bounds = values) => {
  const min = Math.min(...bounds);
  const span = Math.max(...bounds) - min || 1;
  const step = (width - pad * 2) / (values.length - 1);
  return values
    .map((v, i) => `${i ? 'L' : 'M'}${(pad + i * step).toFixed(1)},${(height - pad - ((v - min) / span) * (height - pad * 2)).toFixed(1)}`)
    .join('');
};

// The range a chart of prices covers: at least 1% of the price, around the middle
const flatEnough = (values) => {
  const middle = (Math.max(...values) + Math.min(...values)) / 2;
  return [...values, middle * 0.995, middle * 1.005];
};
// The part of a full order's cost that comes back out of it: the spread once, the fee twice
const roundTripPercent = (costs) => (costs.spread + 2 * costs.feeRate) * 100;
// Short enough for the side of a chart; the currency is shown beside the main price
const axisPrice = (price) => {
  const n = Currency.shown(price);
  return n.toFixed(n >= 10000 ? 0 : n >= 1000 ? 1 : 2);
};
const SparkLine = {
  props: { values: { type: Array, default: () => [] } },
  setup: (props) => () => {
    if (props.values.length < 2) return h('svg', { class: 'spark', 'aria-hidden': 'true' });
    // Drawn in a neutral colour: it covers the last few minutes, and the figure beside it covers the day
    return h('svg', { class: 'spark', viewBox: '0 0 120 36', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      // A price that moved by a cent or two is drawn nearly flat, not stretched to fill the height
      [h('path', { d: linePath(props.values, 120, 36, 2, flatEnough(props.values)) })]);
  }
};

const LoadingBlock = { setup: () => () => h('div', { class: 'skeleton tall', role: 'status' }, [h('span', { class: 'sr' }, 'Loading…')]) };

// Points are { price, timestamp }; daily ones also carry the average of all companies
const PriceChart = {
  // `cost` is what buying and then selling loses, in percent; `empty` says why there is no chart yet
  props: {
    points: { type: Array, default: () => [] }, daily: Boolean, cost: { type: Number, default: 0 },
    empty: { type: String, default: 'Price history will appear as the market moves.' }
  },
  setup(props) {
    const hover = ref(null);
    return () => {
      const points = props.points;
      if (points.length < 2) return h('p', { class: 'muted chart-empty', role: 'status' }, props.empty);
      const values = points.map((p) => p.price);
      const low = Math.min(...values);
      const high = Math.max(...values);
      // The average is drawn from the same starting point, so the two can be compared
      const market = props.daily && points.every((p) => p.market > 0)
        ? points.map((p) => (values[0] * p.market) / points[0].market)
        : null;
      // A move of a fraction of a percent is drawn as the small thing it is
      const bounds = flatEnough(market ? [...values, ...market] : values);
      const path = linePath(values, 600, 200, 4, bounds);
      const bottom = Math.min(...bounds);
      const marks = [5 / 6, 1 / 2, 1 / 6].map((part) => ({
        y: 196 - part * 192, price: bottom + part * (Math.max(...bounds) - bottom)
      }));
      const moved = Math.abs(values[values.length - 1] / values[0] - 1) * 100;
      const change = (list) => signedPercent((list[list.length - 1] / list[0] - 1) * 100);
      const direction = trend(values[values.length - 1] - values[0]);
      const index = hover.value === null ? values.length - 1 : Math.min(hover.value, values.length - 1);
      const x = 4 + (index * 592) / (values.length - 1);
      const time = (p) => (props.daily
        ? new Date(p.timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' })
        : new Date(p.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      const track = (event) => {
        const box = event.currentTarget.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
        hover.value = Math.round(ratio * (values.length - 1));
      };
      return h('figure', { class: ['chart', direction] }, [
        h('figcaption', { class: 'chart-meta' }, [
          h('span', `${time(points[index])} · ${money(values[index])}`),
          h('span', `Low ${money(low)} · High ${money(high)}`)
        ]),
        h('div', { class: 'chart-plot' }, [h('svg', {
          viewBox: '0 0 600 200', preserveAspectRatio: 'none', role: 'img',
          'aria-label': `Price from ${money(values[0])} to ${money(values[values.length - 1])}, ${change(values)}. Low ${money(low)}, high ${money(high)}.`,
          onPointermove: track, onPointerdown: track, onPointerleave: () => { hover.value = null; }
        }, [
          ...marks.map(({ y }) => h('line', { class: 'rule', x1: 0, x2: 600, y1: y, y2: y })),
          h('path', { class: 'area', d: `${path}L596,200L4,200Z` }),
          h('path', { class: 'line', d: path }),
          market ? h('path', { class: 'market-line', d: linePath(market, 600, 200, 4, bounds) }) : null,
          hover.value === null ? null : h('line', { class: 'cursor', x1: x, x2: x, y1: 0, y2: 200 })
        ]), h('div', { class: 'chart-prices', 'aria-hidden': 'true' },
          marks.map(({ y, price }) => h('span', { style: { top: `${y / 2}%` } }, axisPrice(price))))]),
        h('div', { class: 'chart-axis' }, [
          h('span', time(points[0])),
          // The line is coloured by this, which can differ from the day's change shown above it
          market ? null : h('span', { class: direction }, `${change(values)} over this period`),
          h('span', time(points[points.length - 1]))
        ]),
        market ? h('div', { class: 'chart-meta' }, [
          h('span', `This company ${change(values)}`),
          h('span', `All companies (dashed) ${change(market)}`)
        ]) : null,
        moved < props.cost
          ? h('small', { class: 'muted' }, `A small move: less than the ${props.cost.toFixed(1)}% it costs to buy and then sell.`)
          : null
      ]);
    };
  }
};

const VIEWS = [
  { id: 'dashboard', label: 'Floor', icon: '◉', primary: true },
  { id: 'market', label: 'Market', icon: '↗', primary: true },
  { id: 'portfolio', label: 'Portfolio', icon: '▦', primary: true },
  { id: 'leaderboard', label: 'Ranks', icon: '♛', primary: true },
  { id: 'awards', label: 'Learn', icon: '✪' },
  { id: 'watchlist', label: 'Watchlist', icon: '★' },
  { id: 'history', label: 'History', icon: '☰' },
  { id: 'news', label: 'News', icon: '✉' },
  { id: 'bank', label: 'Banks', icon: '⌂' },
  { id: 'shop', label: 'Shop', icon: '＄' },
  { id: 'admin', label: 'Admin', icon: '⚙', admin: true }
];

createApp({
  components: { SparkLine, PriceChart, LoadingBlock, FloorMap: Floor.FloorMap, CallChart: Floor.CallChart, HoldButton: Floor.HoldButton, Term: Learn.Term, MoneyInput: Currency.MoneyInput },
  setup() {
    const token = ref(localStorage.getItem('token'));
    const user = ref(null);
    const booting = ref(Boolean(token.value));
    const view = ref('dashboard');
    const menuOpen = ref(false);
    const connected = ref(false);
    const market = reactive({ mode: 'simulated', sectors: [], costs: { spread: 0, feeRate: 0 }, startingBalance: 0, gameYearDays: 28 });
    const quotes = reactive({});
    const loading = reactive({});
    const toasts = ref([]);

    // ---------- feedback and requests ----------
    let toastId = 0;
    const toast = (message, kind = 'info') => {
      const id = ++toastId;
      // The same message again takes the place of the first, rather than piling up
      toasts.value = [...toasts.value.filter((t) => t.message !== message || t.kind !== kind), { id, message, kind }];
      setTimeout(() => { toasts.value = toasts.value.filter((t) => t.id !== id); }, kind === 'error' ? 7000 : 4500);
    };

    const logout = () => {
      token.value = null;
      user.value = null;
      localStorage.removeItem('token');
      trade.symbol = null;
      Object.assign(stage, { symbol: null, history: [], open: false });
      wave.value = null;
      note.value = null;
      portfolio.value = null;
      watchlist.value = [];
      Object.assign(orders, { open: [], closed: [] });
      history.items = [];
      awards.value = [];
      Object.assign(lessons, { data: null, result: null });
      menuOpen.value = false;
      for (const key of Object.keys(errors)) delete errors[key];
    };

    const api = async (path, { method = 'GET', body } = {}) => {
      const sentToken = token.value;
      let response;
      try {
        response = await fetch('/api' + path, {
          method,
          headers: {
            ...(body && { 'Content-Type': 'application/json' }),
            ...(sentToken && { Authorization: `Bearer ${sentToken}` })
          },
          body: body && JSON.stringify(body)
        });
      } catch {
        throw new Error('Cannot reach the server. Check your connection and try again.');
      }
      const data = await response.json().catch(() => ({}));
      // A reply to a request made before the player signed out is no longer wanted
      if (sentToken !== token.value) throw Object.assign(new Error('Signed out'), { silent: true });
      if (response.status === 401 && sentToken) {
        logout();
        throw Object.assign(new Error('Your session has ended. Please sign in again.'), { status: 401 });
      }
      if (!response.ok) {
        throw Object.assign(new Error(Currency.localize(data.message || 'Request failed')), { status: response.status });
      }
      return data;
    };

    const report = (error) => { if (!error.silent) toast(error.message, 'error'); };
    // What each screen loads. When one of these fails the screen says so and offers to try again;
    // anything else is reported in a message.
    const SECTIONS = {
      dashboard: ['stocks', 'portfolio', 'news', 'awards', 'lessons'],
      market: ['stocks'],
      portfolio: ['portfolio', 'orders', 'short'],
      leaderboard: ['ranks', 'economy'],
      watchlist: ['stocks', 'watchlist'],
      history: ['history', 'reasons'],
      news: ['news', 'calendar'],
      awards: ['lessons', 'awards'],
      bank: ['bank', 'portfolio'],
      shop: ['shop'],
      admin: ['stocks', 'news']
    };
    const errors = reactive({});
    const failed = computed(() => SECTIONS[view.value].filter((key) => errors[key]));
    const turns = {};
    const run = async (key, task) => {
      const turn = turns[key] = (turns[key] || 0) + 1;
      loading[key] = true;
      try {
        await task();
        if (turn === turns[key]) delete errors[key];
      } catch (error) {
        const onScreen = SECTIONS[view.value].includes(key);
        if (!error.silent && error.status !== 401 && turn === turns[key]) errors[key] = error.message;
        if (!onScreen || error.status === 401) report(error);
      } finally {
        if (turn === turns[key]) loading[key] = false;
      }
    };

    // ---------- sign in ----------
    const auth = reactive({ register: false, username: '', email: '', password: '', show: false, error: '', busy: false });
    const authError = ref(null);
    const submitAuth = async () => {
      auth.busy = true;
      auth.error = '';
      try {
        const body = { email: auth.email, password: auth.password };
        if (auth.register) body.username = auth.username;
        const data = await api(auth.register ? '/auth/register' : '/auth/login', { method: 'POST', body });
        token.value = data.token;
        localStorage.setItem('token', data.token);
        user.value = data.user;
        Object.assign(auth, { password: '', show: false });
        refresh();
      } catch (error) {
        auth.error = error.message;
        nextTick(() => authError.value?.focus());
      } finally {
        auth.busy = false;
      }
    };

    // ---------- market data ----------
    const filters = reactive({ search: '', sector: '', sort: 'symbol' });
    const stockList = computed(() => {
      const query = filters.search.trim().toLowerCase();
      const sorters = {
        symbol: (a, b) => a.symbol.localeCompare(b.symbol),
        gainers: (a, b) => b.changePercent - a.changePercent,
        losers: (a, b) => a.changePercent - b.changePercent,
        price_desc: (a, b) => b.price - a.price,
        price_asc: (a, b) => a.price - b.price
      };
      return Object.values(quotes)
        .filter((s) => (!filters.sector || s.sector === filters.sector)
          && (!query || s.symbol.toLowerCase().includes(query) || s.name.toLowerCase().includes(query)))
        .sort(sorters[filters.sort]);
    });
    const shownCount = ref(60);
    watch(() => [filters.search, filters.sector, filters.sort], () => { shownCount.value = 60; });
    const sectorOptions = computed(() => [...new Set(Object.values(quotes).map((s) => s.sector))].sort());

    const loadStocks = () => run('stocks', async () => {
      const data = await api('/stocks?limit=600');
      for (const stock of data.stocks) quotes[stock.symbol] = stock;
    });

    // Prices are updated in place, so searches, filters and open panels are left alone
    const applyUpdate = (updates) => {
      for (const update of updates) {
        const current = quotes[update.symbol];
        const changed = current && current.price !== update.price;
        const spark = current?.spark || [];
        quotes[update.symbol] = { ...current, ...update, spark: changed ? [...spark, update.price].slice(-30) : spark };
        if (changed) {
          const point = { price: update.price, timestamp: Date.now() };
          if (trade.symbol === update.symbol) trade.history = [...trade.history, point].slice(-360);
          if (stage.symbol === update.symbol) stage.history = [...stage.history, point].slice(-360);
        }
        predictions.record(update.symbol, update.price);
      }
    };

    // ---------- portfolio ----------
    const portfolio = ref(null);
    const loadPortfolio = () => run('portfolio', async () => { portfolio.value = await api('/portfolio'); });

    // Values follow live prices between server loads
    const holdings = computed(() => (portfolio.value?.portfolio || []).map((item) => {
      const price = quotes[item.symbol]?.price ?? item.currentPrice;
      // The server's figure is what selling now would pay; it moves in step with the price
      const value = round((item.currentValue * price) / item.currentPrice);
      const pnl = round(value - item.invested);
      return {
        ...item, currentPrice: price, currentValue: value, pnl,
        pnlPercent: item.invested ? (pnl / item.invested) * 100 : 0,
        dayChangePercent: quotes[item.symbol]?.changePercent ?? item.dayChangePercent
      };
    }).sort((a, b) => b.currentValue - a.currentValue));

    // What buying back would leave, moving in step with the live price
    const shorts = computed(() => (portfolio.value?.shorts || []).map((item) => {
      const price = quotes[item.symbol]?.price ?? item.currentPrice;
      const value = round(item.locked - ((item.locked - item.value) * price) / (item.currentPrice || price));
      const pnl = round(value - item.putUp);
      return { ...item, currentPrice: price, value, pnl, pnlPercent: item.putUp ? (pnl / item.putUp) * 100 : 0 };
    }));

    const short = reactive({ data: null, symbol: '', quantity: null, accept: false });
    const loadShorts = () => run('short', async () => { short.data = await api('/short'); });
    const shortSale = computed(() => {
      const price = quotes[short.symbol]?.price;
      if (!price || !(short.quantity > 0)) return null;
      const amount = price * short.quantity;
      return { amount, putUp: (amount * (short.data?.marginPercent || 0)) / 100 };
    });
    const sendShort = (path, body, done) => run('shortOrder', async () => {
      const data = await api('/short/' + path, { method: 'POST', body: { ...body, requestId: newRequestId() } });
      user.value.balance = data.balance;
      done(data.transaction);
      await refreshAfterTrade();
      loadShorts();
    });
    const openShort = () => sendShort('open', { symbol: short.symbol, quantity: short.quantity, acceptRisk: short.accept }, (t) => {
      Object.assign(short, { quantity: null, accept: false });
      toast(`Sold ${t.quantity} ${t.symbol} short at ${money(t.price)}`);
    });
    const coverShort = (symbol) => sendShort('cover', { symbol }, (t) => {
      toast(`Bought back ${t.symbol}: ${signedMoney(t.realizedPnl)}`);
    });

    const totals = computed(() => {
      const data = portfolio.value;
      if (!data) return null;
      const invested = holdings.value.reduce((sum, p) => sum + p.currentValue, data.balance);
      // Savings are still the player's, and a debt is not
      const value = round(shorts.value.reduce((sum, s) => sum + s.value, invested) + (data.savings || 0) - (data.debt || 0));
      const startOfDay = data.totalValue - data.dailyPnL;
      const pnl = round(value - data.initialBalance);
      const daily = round(value - startOfDay);
      return {
        value, cash: data.balance, pnl, daily, savings: data.savings || 0, debt: data.debt || 0,
        // What closing the short positions now would give back. It can fall below nothing.
        locked: round(shorts.value.reduce((sum, s) => sum + s.value, 0)),
        pnlPercent: (pnl / data.initialBalance) * 100,
        dailyPercent: startOfDay ? (daily / startOfDay) * 100 : 0,
        canReset: value < data.resetThreshold && !data.nextResetAt,
        nextResetAt: data.nextResetAt,
        resetThreshold: data.resetThreshold
      };
    });

    const PALETTE = ['#ffc247', '#5ee6a0', '#6cc4d6', '#ff9d6b', '#c9d86a', '#e6a1b8', '#7d8c84'];
    const allocation = computed(() => {
      if (!totals.value) return [];
      const { cash, savings, locked } = totals.value;
      const top = holdings.value.slice(0, 5).map((p) => ({ label: p.symbol, value: p.currentValue }));
      const rest = holdings.value.slice(5).reduce((sum, p) => sum + p.currentValue, 0);
      if (rest) top.push({ label: 'Others', value: rest });
      const parts = top.map((part, i) => ({ ...part, fill: { background: PALETTE[i] } }));
      parts.push({ label: 'Cash', value: cash, fill: { background: PALETTE[6] } });
      // Money put aside has the colour of cash, with stripes
      const stripes = (angle) => ({ background: `repeating-linear-gradient(${angle}deg, ${PALETTE[6]} 0 3px, var(--surface-2) 3px 6px)` });
      if (savings > 0) parts.push({ label: 'Savings', value: savings, fill: stripes(45) });
      if (locked > 0) parts.push({ label: 'Locked for shorts', value: locked, fill: stripes(90) });
      // Shares of everything the player has, so that the bar is always full. What is owed is listed under it.
      const whole = parts.reduce((sum, part) => sum + part.value, 0);
      return whole > 0 ? parts.map((part) => ({ ...part, percent: (part.value / whole) * 100 })) : [];
    });
    const owed = computed(() => round((totals.value?.debt || 0) + Math.max(0, -(totals.value?.locked || 0))));
    // Under a tenth of a percent apart is a tie
    const verdict = computed(() => {
      const c = portfolio.value?.comparison;
      if (!c) return '';
      const ahead = c.yourPercent - c.marketPercent;
      if (Math.abs(ahead) < 0.1) return 'About the same as doing nothing so far.';
      return ahead > 0 ? 'You are ahead of doing nothing.' : 'Doing nothing would have done better so far.';
    });

    const confirmReset = ref(false);
    const resetAccount = () => run('reset', async () => {
      const data = await api('/account/reset', { method: 'POST', body: { confirm: 'RESET' } });
      confirmReset.value = false;
      user.value.balance = data.balance;
      history.items = [];
      toast(data.message, 'success');
      await loadPortfolio();
    });

    // ---------- waiting orders ----------
    const orders = reactive({ open: [], closed: [] });
    const orderText = (o) => (o.type === 'stop'
      ? `Stop-loss: sell ${o.quantity} ${o.symbol} if it falls to ${money(o.price)}`
      : `Limit: ${o.side} ${o.quantity} ${o.symbol} at ${money(o.price)} or ${o.side === 'buy' ? 'less' : 'more'}`);
    // Tells the player about orders that finished since the last load
    const loadOrders = () => run('orders', async () => {
      const waiting = new Set(orders.open.map((o) => o._id));
      const data = await api('/orders');
      const finished = data.closed.filter((o) => waiting.has(o._id) && o.status !== 'cancelled');
      Object.assign(orders, data);
      for (const o of finished) {
        if (o.status === 'filled') toast(`Order done: ${o.side === 'buy' ? 'bought' : 'sold'} ${o.quantity} ${o.symbol} at ${money(o.filledPrice)}`, 'success');
        else toast(`Order for ${o.symbol} was not carried out: ${o.reason}`, 'error');
      }
      if (finished.length) refreshAfterTrade();
    });
    const cancelOrder = (id) => run('cancel', async () => {
      await api('/orders/' + id, { method: 'DELETE' });
      toast('Order cancelled');
      await loadOrders();
    });

    // ---------- watchlist ----------
    const watchlist = ref([]);
    const watchSymbols = computed(() => new Set(watchlist.value));
    const watched = computed(() => watchlist.value.map((s) => quotes[s]).filter(Boolean));
    const loadWatchlist = () => run('watchlist', async () => {
      watchlist.value = (await api('/watchlist')).watchlist.map((s) => s.symbol);
    });
    const toggleWatch = (symbol) => run('watch', async () => {
      const removing = watchSymbols.value.has(symbol);
      const data = await api('/watchlist/' + encodeURIComponent(symbol), { method: removing ? 'DELETE' : 'POST' });
      watchlist.value = data.watchlist;
      toast(removing ? `${symbol} removed from your watchlist` : `${symbol} added to your watchlist`);
    });
    const watchSearch = ref('');
    const watchMatches = computed(() => {
      const query = watchSearch.value.trim().toLowerCase();
      if (!query) return [];
      return Object.values(quotes)
        .filter((s) => !watchSymbols.value.has(s.symbol)
          && (s.symbol.toLowerCase().includes(query) || s.name.toLowerCase().includes(query)))
        .sort((a, b) => (b.symbol.toLowerCase() === query) - (a.symbol.toLowerCase() === query) || a.symbol.localeCompare(b.symbol))
        .slice(0, 6);
    });
    const addWatch = async (symbol) => {
      if (!symbol) return;
      await toggleWatch(symbol);
      watchSearch.value = '';
    };

    // ---------- history ----------
    const history = reactive({ items: [], page: 1, pages: 1, total: 0, summary: null, type: '', symbol: '', from: '', to: '' });
    const REASONS = { news: 'News', results: 'Company results', trend: 'The price trend', value: 'Looked cheap for its profit', guess: 'A guess', none: 'No reason given' };
    const reasons = ref([]);
    const loadReasons = () => run('reasons', async () => { reasons.value = (await api('/transactions/reasons')).reasons; });
    const loadHistory = (page = 1) => run('history', async () => {
      const query = new URLSearchParams({ page, limit: 20 });
      for (const key of ['type', 'symbol', 'from', 'to']) if (history[key].trim()) query.set(key, history[key].trim());
      const [data, summary] = await Promise.all([api('/transactions?' + query), api('/transactions/summary')]);
      Object.assign(history, { items: data.transactions, page: data.currentPage, pages: data.totalPages, total: data.total, summary });
    });
    const clearHistoryFilters = () => {
      Object.assign(history, { type: '', symbol: '', from: '', to: '' });
      loadHistory();
    };

    // ---------- leaderboard, awards, news ----------
    const ranks = reactive({ period: 'all', entries: [], players: 0, mine: null });
    const allRanks = ref(false);
    const economy = ref(null);
    const centralRate = ref(null);
    const loadEconomy = () => run('economy', async () => {
      economy.value = await api('/market/economy');
      centralRate.value = (await api('/market/central-bank')).policyRate;
    });

    const loadRanks = (period = ranks.period) => run('ranks', async () => {
      // One period's list is never shown under another's name
      if (period !== ranks.period) Object.assign(ranks, { period, entries: [], mine: null });
      const [board, mine] = await Promise.all([
        api('/leaderboard?period=' + period),
        api('/leaderboard/my-rank?period=' + period)
      ]);
      // Ignore a slow reply for a tab the player has already left
      if (ranks.period !== period) return;
      Object.assign(ranks, { entries: board.leaderboard, players: board.players, mine });
    });

    const awards = ref([]);
    const awardsTab = ref('lessons');
    const lessons = reactive({ data: null, result: null, busy: false });
    const loadLessons = () => run('lessons', async () => { lessons.data = await api('/lessons'); });
    const answerLesson = async (choice) => {
      lessons.busy = true;
      try {
        lessons.result = await api('/lessons/answer', { method: 'POST', body: { lesson: lessons.data.lesson.id, choice } });
        await Promise.all([loadLessons(), loadPortfolio()]);
      } catch (error) {
        report(error);
      } finally {
        lessons.busy = false;
      }
    };
    const earnedCount = computed(() => awards.value.filter((a) => a.earnedAt).length);
    const challenges = ref(null);
    const loadAwards = (announce = false) => run('awards', async () => {
      const before = new Set(awards.value.filter((a) => a.earnedAt).map((a) => a.id));
      const known = awards.value.length > 0;
      awards.value = (await api('/account/achievements')).achievements;
      const wasDone = challenges.value && new Set(challenges.value.challenges.filter((c) => c.done).map((c) => c.id));
      challenges.value = await api('/account/challenges');
      if (announce && wasDone) {
        for (const c of challenges.value.challenges) {
          if (c.done && !wasDone.has(c.id)) toast(`Challenge done: ${c.title}`, 'success');
        }
      }
      if (announce && known) {
        for (const a of awards.value) {
          if (a.earnedAt && !before.has(a.id)) toast(`${a.icon} Award earned: ${a.title}`, 'success');
        }
      }
    });

    const news = ref([]);
    // ---------- banks: saving and borrowing ----------
    const bank = reactive({ banks: [], limits: null, mine: null, chosen: '', save: null, borrow: null, pledge: '', quantity: null, repay: null, problem: '', busy: false });
    const loadBank = () => run('bank', async () => {
      const [list, mine] = await Promise.all([api('/bank'), api('/bank/me'), loadPortfolio()]);
      Object.assign(bank, { banks: list.banks, limits: list.loanLimits, mine });
      if (!list.banks.some((b) => b.id === bank.chosen)) bank.chosen = list.banks[0]?.id || '';
    });
    const bankName = (id) => bank.banks.find((b) => b.id === id)?.name || id;
    const savedAt = (id) => bank.mine?.savings.find((s) => s.bank === id)?.amount || 0;
    const bankAction = async (action, body) => {
      bank.busy = true;
      bank.problem = '';
      try {
        bank.mine = await api('/bank/' + action, { method: 'POST', body });
        Object.assign(bank, { save: null, borrow: null, quantity: null, repay: null });
        await loadBank();
      } catch (error) {
        bank.problem = error.message;
        report(error); // The line above the forms can be off screen
      } finally { bank.busy = false; }
    };

    // ---------- recharge shop ----------
    const shop = reactive({ status: null, amount: 0, quote: null, mine: [], busy: false });
    const loadQuote = async () => {
      if (!shop.status || !(shop.amount > 0)) { shop.quote = null; return; }
      try { shop.quote = await api('/recharge/quote?amount=' + shop.amount); } catch (error) { shop.quote = null; shop.problem = error.message; }
    };
    const loadShop = () => run('shop', async () => {
      shop.status = await api('/recharge');
      if (!shop.amount) shop.amount = shop.status.limits.min;
      shop.mine = await api('/recharge/mine');
      await loadQuote();
    });
    watch(() => shop.amount, () => { shop.problem = ''; loadQuote(); });
    const buyCredits = async () => {
      shop.busy = true;
      try {
        await api('/recharge', { method: 'POST', body: { amount: Number(shop.amount) } });
        toast('Purchase started. Game money arrives once the payment is confirmed.');
        await loadShop();
      } catch (error) { report(error); } finally { shop.busy = false; }
    };
    const testPay = async (id) => {
      shop.busy = true;
      try {
        await api('/recharge/' + id + '/test-pay', { method: 'POST' });
        toast('Test payment confirmed. The game money is in your account.');
        await Promise.all([loadShop(), loadPortfolio()]);
      } catch (error) { report(error); } finally { shop.busy = false; }
    };
    const loadNews = () => run('news', async () => { news.value = await api('/market/news'); });
    const isRunning = (event) => event.active && new Date(event.endTime) > new Date();

    // ---------- the floor ----------
    // `open` matters only on phones, where the company's panel is a sheet over the map
    const stage = reactive({ symbol: null, history: [], busy: false, open: false, loading: false, problem: '' });
    const stageClose = ref(null);
    const openStage = async () => {
      if (!window.matchMedia('(max-width: 800px)').matches) return;
      stage.open = true;
      await nextTick();
      stageClose.value?.focus({ preventScroll: true });
    };
    const wave = ref(null);
    const stagePrices = computed(() => stage.history.map((p) => p.price));
    const focused = computed(() => quotes[stage.symbol] || null);
    const heldShares = (symbol) => holdings.value.find((p) => p.symbol === symbol)?.quantity || 0;
    const mapStocks = computed(() => Floor.pickForMap(Object.values(quotes),
      new Set([stage.symbol, ...holdings.value.map((p) => p.symbol), ...watchlist.value])));
    const mapShares = computed(() => Object.fromEntries(holdings.value
      .map((p) => [p.symbol, totals.value?.value ? p.currentValue / totals.value.value : 0])));
    // ---------- what an order comes to ----------
    // The same sum the server does: along the market maker's price curve, with its spread and fee
    const orderValue = (stock, side, quantity) => {
      if (!stock || !(quantity > 0)) return { total: 0, fee: 0, priceAfter: stock?.price || 0 };
      const { spread, feeRate } = market.costs;
      const k = spread ? stock.k || 0 : 0;
      const direction = side === 'buy' ? 1 : -1;
      const units = k ? (direction * Math.expm1(direction * k * quantity)) / k : quantity;
      // In whole cents, rounded against the player as the server does. On a tiny order that is a large part of it.
      const exact = stock.price * units * (1 + (direction * spread) / 2) * 100;
      const gross = direction > 0 ? Math.ceil(exact - 1e-6) : Math.floor(exact + 1e-6);
      const fee = feeRate ? Math.max(0, Math.ceil(gross * feeRate - 1e-6)) : 0;
      return {
        total: (gross + direction * fee) / 100,
        fee: fee / 100,
        priceAfter: round(stock.price * Math.exp(direction * k * quantity))
      };
    };
    const investedIn = (symbol) => holdings.value.find((p) => p.symbol === symbol)?.invested || 0;
    // The most that can be bought: limited by cash and by how much may go into one company.
    // A little is held back for costs and for the price moving.
    const mostToBuy = (stock) => {
      if (!stock || !portfolio.value || stock.halted) return 0;
      const limit = portfolio.value.positionLimit;
      const room = limit ? limit - investedIn(stock.symbol) : Infinity;
      return Math.max(0, Math.floor(((Math.min(portfolio.value.balance, room) * 0.995 - 0.02) / stock.price) * 1000) / 1000);
    };
    // The least a held button orders, in dollars. Under this, rounding to whole cents costs more than the trade teaches.
    // Smaller amounts can still be typed.
    const SMALLEST_HOLD = 5;
    const holdMin = computed(() => (focused.value ? Math.ceil((SMALLEST_HOLD / focused.value.price) * 1000) / 1000 : 0));
    // The worst total the player accepts: half a percent from what they were shown
    const worstFor = (side, total) => round(side === 'buy' ? total * 1.005 + 0.02 : Math.max(0, total * 0.995 - 0.02));

    const buyMax = computed(() => mostToBuy(focused.value));
    const stageCost = (side) => (quantity) => orderValue(focused.value, side, quantity).total;
    const buyCost = stageCost('buy');
    const sellCost = stageCost('sell');

    const loadStage = async () => {
      const { symbol } = stage;
      if (!symbol) return;
      Object.assign(stage, { loading: true, problem: '' });
      try {
        const stock = await api('/stocks/' + encodeURIComponent(symbol));
        if (stage.symbol === symbol) Object.assign(stage, { history: stock.priceHistory.slice(-360), loading: false });
      } catch (error) {
        if (!error.silent && stage.symbol === symbol) Object.assign(stage, { problem: error.message, loading: false });
      }
    };
    const focus = (symbol) => {
      if (!quotes[symbol] || stage.symbol === symbol) return;
      Object.assign(stage, { symbol, history: [] });
      loadStage();
    };
    // Opens on the player's largest holding. A new player starts on a quiet company rather than
    // the day's biggest mover, which is often a crash, and is told why it is there.
    const suggested = ref(null);
    watch(() => [Boolean(portfolio.value), Object.keys(quotes).length], () => {
      if (focused.value || !portfolio.value || !Object.keys(quotes).length) return;
      const held = holdings.value[0]?.symbol;
      if (held && quotes[held]) return focus(held);
      const calm = Object.values(quotes).sort((a, b) => Math.abs(a.changePercent) - Math.abs(b.changePercent));
      const safe = calm.filter((q) => !q.halted && q.status !== 'distressed');
      const pick = safe.find((q) => q.price <= portfolio.value.balance) || safe[0] || calm[0];
      suggested.value = pick.symbol;
      focus(pick.symbol);
    });

    const predictions = Floor.usePredictions(() => user.value?.id || user.value?._id || null, (call) => {
      toast(`Your ${call.symbol} prediction scored ${call.score} out of 100`, call.score > 50 ? 'success' : 'info');
    });
    const prediction = computed(() => predictions.calls[stage.symbol] || null);
    const onPredict = (points) => {
      if (points === null) predictions.dismiss(stage.symbol);
      else if (!points.length) toast('Draw further to the right to make a prediction');
      else predictions.start(stage.symbol, stagePrices.value, points);
    };
    const lean = (direction) => predictions.lean(stage.symbol, stagePrices.value, direction);

    // Letting go of a held button is the confirmation
    const holdOrder = async ({ side, symbol, quantity }) => {
      if (stage.busy) return;
      stage.busy = true;
      const requestId = newRequestId();
      const price = quotes[symbol]?.price;
      const { total } = orderValue(quotes[symbol], side, quantity);
      const worstTotal = worstFor(side, total);
      try {
        await sendOrder({ side, symbol, quantity, requestId, worstTotal });
      } catch (error) {
        // After a lost reply or a server fault, offer a retry that cannot trade twice
        if (!error.silent && !(error.status < 500)) {
          openTrade(symbol, side, { quantity, review: { price, total, worstTotal, requestId }, error: error.message });
        } else {
          report(error);
        }
      } finally {
        stage.busy = false;
      }
    };

    // ---------- administrator ----------
    const eventForm = reactive({ title: '', description: '', type: 'neutral', sectors: [], impact: 0, minutes: 60 });
    const createEvent = () => run('admin', async () => {
      const { minutes, ...fields } = eventForm;
      await api('/market/events', { method: 'POST', body: { ...fields, duration: Math.round(minutes * 60000) } });
      Object.assign(eventForm, { title: '', description: '', type: 'neutral', sectors: [], impact: 0, minutes: 60 });
      toast('Event published', 'success');
      await loadNews();
    });
    const endEvent = (id) => run('admin', async () => {
      await api('/market/events/' + id, { method: 'DELETE' });
      await loadNews();
    });

    // ---------- trading ----------
    const trade = reactive({ symbol: null, side: 'buy', by: 'shares', amount: null, quantity: 1, review: null, unsure: false, busy: false, error: '', history: [], daily: [], days: 0, kind: 'market', target: null, loading: false, problem: '' });
    // days is 0 for the last half hour, which follows live prices
    const chartPoints = computed(() => (trade.days
      ? trade.daily.slice(-trade.days).map((d) => ({ price: d.close, timestamp: d.date, market: d.market }))
      : trade.history));
    const dialog = ref(null);
    const reviewBox = ref(null);
    const selected = computed(() => quotes[trade.symbol] || null);
    const held = computed(() => holdings.value.find((p) => p.symbol === trade.symbol)?.quantity || 0);
    const isShares = (q) => typeof q === 'number' && q >= 0.001 && Math.round(q * 1000) / 1000 === q;
    const maxQuantity = computed(() => {
      if (!selected.value || !portfolio.value) return 0;
      return trade.side === 'sell' ? held.value : mostToBuy(selected.value);
    });
    const estimate = computed(() => orderValue(selected.value, trade.side, Number(trade.quantity) || 0));
    // The most shares whose cost, fee included, stays within an amount of money
    const sharesFor = (stock, side, amount) => {
      if (!stock || !(amount > 0)) return 0;
      let low = 0;
      let high = Math.ceil((amount / stock.price) * 1100) + 1; // in thousandths of a share
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (orderValue(stock, side, middle / 1000).total <= amount + 1e-9) low = middle;
        else high = middle - 1;
      }
      return low / 1000;
    };
    const setAmount = (amount) => {
      trade.amount = amount;
      trade.quantity = sharesFor(selected.value, trade.side, amount);
    };
    const orderBy = (by) => {
      trade.by = by;
      if (by === 'amount') trade.amount = estimate.value.total ? round(estimate.value.total) : null;
    };
    const useMax = () => {
      trade.quantity = maxQuantity.value;
      if (trade.by === 'amount') trade.amount = round(estimate.value.total);
    };
    const tradeProblem = computed(() => {
      if (trade.by === 'amount' && trade.kind === 'market' && !isShares(trade.quantity)) return 'Enter an amount of money large enough for 0.001 of a share.';
      if (!isShares(trade.quantity)) return 'Enter an amount of shares from 0.001, with up to three decimals.';
      if (!portfolio.value) return '';
      if (selected.value?.halted) return 'This price reached today\'s limit, so trading stops until tomorrow.';
      if (trade.side === 'sell') return trade.quantity > held.value ? `You hold ${held.value} shares.` : '';
      if (estimate.value.total > portfolio.value.balance) return 'Not enough cash for this order.';
      const limit = portfolio.value.positionLimit;
      if (limit && investedIn(trade.symbol) + estimate.value.total > limit) {
        return `You can put at most ${money(limit)} into one company.`;
      }
      return '';
    });
    watch(() => [trade.side, trade.quantity, trade.kind, trade.target], () => { trade.review = null; trade.unsure = false; trade.error = ''; });
    watch(() => trade.side, (side) => { if (side === 'buy' && trade.kind === 'stop') trade.kind = 'market'; });
    // A number typed for buying means nothing for selling
    const chooseSide = (side) => {
      if (trade.side === side) return;
      trade.side = side;
      trade.by = side === 'buy' ? 'amount' : 'shares';
      trade.quantity = startingShares(trade.symbol, side);
      if (side === 'buy') trade.amount = round(orderValue(quotes[trade.symbol], side, trade.quantity).total);
    };
    // A stop-loss usually protects the whole holding
    watch(() => trade.kind, (kind) => {
      if (kind !== 'market') trade.by = 'shares';
      if (kind === 'stop' && held.value) trade.quantity = held.value;
    });
    // A starting suggestion: the present price, or 5% under it for a stop-loss
    watch(() => trade.kind, (kind) => {
      if (kind !== 'market' && selected.value) trade.target = round(selected.value.price * (kind === 'stop' ? 0.95 : 1));
    });
    const orderProblem = computed(() => {
      if (!isShares(trade.quantity)) return 'Enter an amount of shares from 0.001, with up to three decimals.';
      if (!(trade.target >= 0.01)) return 'Enter a price.';
      if (trade.side === 'sell' && trade.quantity > held.value) return `You hold ${held.value} shares.`;
      if (trade.kind === 'stop' && trade.target >= selected.value?.price) return 'A stop-loss price must be below the present price.';
      return '';
    });
    // What a waiting order comes to if it happens at the price asked for, fee included
    const orderEstimate = computed(() => {
      const quantity = Number(trade.quantity) || 0;
      const gross = quantity * (Number(trade.target) || 0);
      const fee = gross * market.costs.feeRate;
      return { fee, total: trade.side === 'buy' ? gross + fee : Math.max(0, gross - fee) };
    });
    const reviewPlaced = () => {
      trade.review = { placed: true };
      trade.error = '';
      nextTick(() => reviewBox.value?.focus());
    };
    const placeOrder = async () => {
      if (trade.busy) return;
      trade.busy = true;
      trade.error = '';
      const { symbol, side, kind: type, quantity, target: price } = trade;
      try {
        await api('/orders', { method: 'POST', body: { symbol, side, type, quantity, price } });
        closeTrade();
        toast('Order placed. It is listed under Portfolio.', 'success');
        await loadOrders();
      } catch (error) {
        if (!error.silent) trade.error = error.message;
      } finally {
        trade.busy = false;
      }
    };

    // One share if that is a modest order, otherwise what a quarter of the cash buys
    const startingShares = (symbol, side) => {
      if (side === 'sell') return Math.min(1, heldShares(symbol)) || 1;
      const spend = (user.value?.balance || 0) / 4;
      const { price } = quotes[symbol];
      return price <= spend ? 1 : Math.max(0.001, Math.floor((spend / price) * 1000) / 1000);
    };

    const openTrade = async (symbol, side = 'buy', retry = null) => {
      if (!quotes[symbol]) return toast('This stock is no longer listed', 'error');
      const quantity = retry?.quantity || startingShares(symbol, side);
      const by = side === 'buy' && !retry ? 'amount' : 'shares';
      const amount = by === 'amount' ? round(orderValue(quotes[symbol], side, quantity).total) : null;
      Object.assign(trade, { symbol, side, by, amount, quantity, review: null, unsure: false, error: '', history: [], daily: [], days: 0, kind: 'market', target: null, reason: '', dividend: null, results: null });
      await nextTick();
      // Set after the tick, because changing the side or quantity clears a review
      if (retry) Object.assign(trade, { review: retry.review, error: retry.error, unsure: true });
      if (!dialog.value.open) dialog.value.showModal();
      loadPortfolio();
      loadTrade();
    };
    const loadTrade = async () => {
      const { symbol } = trade;
      Object.assign(trade, { loading: true, problem: '' });
      try {
        const [stock, daily] = await Promise.all([
          api('/stocks/' + encodeURIComponent(symbol)),
          api(`/stocks/${encodeURIComponent(symbol)}/daily`)
        ]);
        if (trade.symbol === symbol) Object.assign(trade, { history: stock.priceHistory, daily, dividend: stock.dividend, results: stock.results, loading: false });
      } catch (error) {
        if (!error.silent && trade.symbol === symbol) Object.assign(trade, { problem: error.message, loading: false });
      }
    };
    const closeTrade = () => { dialog.value?.close(); trade.symbol = null; };
    // The browser reports a closed panel a moment later, when the next company may already be open in it
    const tradeClosed = () => { if (!dialog.value?.open) trade.symbol = null; };

    // The request id stays the same for retries of one confirmed order
    const reviewOrder = () => {
      const { total } = estimate.value;
      trade.review = { price: selected.value.price, total, worstTotal: worstFor(trade.side, total), requestId: newRequestId() };
      trade.unsure = false;
      trade.error = '';
      // The button that was pressed is gone, so the keyboard continues from the summary
      nextTick(() => reviewBox.value?.focus());
    };
    // Stays until closed or the next trade, so there is time to read it
    const note = ref(null);
    const calendar = ref([]);
    const loadCalendar = () => run('calendar', async () => { calendar.value = (await api('/market/calendar')).calendar; });
    const allResults = ref(false);
    const shortThis = () => {
      short.symbol = trade.symbol;
      closeTrade();
      go('portfolio');
      // The section is far down the page
      setTimeout(() => document.getElementById('short')?.scrollIntoView({ block: 'start' }), 150);
    };
    const newsNote = (event) => Learn.newsNote(event, market.mode, holdings.value);
    // The largest holding, as a share of everything the player has
    const concentration = computed(() => {
      const top = holdings.value[0];
      if (!top || !totals.value?.value) return null;
      return { symbol: top.symbol, share: (top.currentValue / totals.value.value) * 100 };
    });

    const sendOrder = async ({ side, symbol, quantity, requestId, worstTotal, reason }, onFilled) => {
      const before = quotes[symbol];
      const priceBefore = before?.price;
      const { priceAfter } = orderValue(before, side, quantity);
      const sellBack = orderValue(before && { ...before, price: priceAfter }, 'sell', quantity).total;
      const averageCost = holdings.value.find((p) => p.symbol === symbol)?.avgPrice;
      const data = await api('/portfolio/' + side, { method: 'POST', body: { symbol, quantity, requestId, worstTotal, reason: side === 'buy' ? reason : undefined } });
      user.value.balance = data.balance;
      onFilled?.();
      await refreshAfterTrade();
      const held = holdings.value.find((p) => p.symbol === symbol);
      note.value = Learn.tradeNote({
        side, transaction: data.transaction, priceBefore, priceAfter, averageCost, sellBack, money,
        costs: market.costs,
        share: held && totals.value?.value ? (held.currentValue / totals.value.value) * 100 : 0
      });
    };
    const refreshAfterTrade = async () => {
      await loadPortfolio();
      refreshView();
      loadAwards(true);
      loadLessons();
    };
    const confirmOrder = async () => {
      if (trade.busy || !trade.review) return;
      trade.busy = true;
      trade.error = '';
      const { side, symbol, quantity, review, reason } = trade;
      try {
        await sendOrder({ side, symbol, quantity, reason, requestId: review.requestId, worstTotal: review.worstTotal }, () => {
          // The player may have closed this panel and opened another while waiting
          if (trade.review === review) closeTrade();
        });
      } catch (error) {
        if (!error.silent) trade.error = error.message;
        // A refused order starts afresh. After a lost reply or a server fault the id is kept,
        // so that trying again cannot trade twice.
        if (error.status < 500) trade.review = null;
        else trade.unsure = true;
      } finally {
        trade.busy = false;
      }
    };

    // ---------- navigation ----------
    const views = computed(() => VIEWS.filter((v) => !v.admin || user.value?.role === 'admin'));

    // The menu takes the keyboard when it opens and hands it back when it closes
    const moreButton = ref(null);
    const menuSheet = ref(null);
    watch(menuOpen, (open) => {
      if (open) nextTick(() => menuSheet.value?.querySelector('button')?.focus());
      // Runs before the menu is taken away, while it still holds the focus
      else if (menuSheet.value?.contains(document.activeElement)) moreButton.value?.focus();
    });
    watch(() => [user.value?.username, view.value], () => {
      document.title = user.value ? `${VIEWS.find((v) => v.id === view.value)?.label} · Stock Sim` : 'Sign in · Stock Sim';
    }, { immediate: true });
    const viewLabel = computed(() => VIEWS.find((v) => v.id === view.value)?.label);

    // ---------- first-time walkthrough ----------
    const guide = reactive({ step: 0 });
    const guideDialog = ref(null);
    const guideKey = () => `floor-guide:${user.value?.id || user.value?._id}`;
    // Remembered in memory too, for browsers that block storage
    const guided = new Set();
    const showGuide = () => {
      menuOpen.value = false;
      guide.step = 0;
      if (guideDialog.value && !guideDialog.value.open) guideDialog.value.showModal();
    };
    const endGuide = () => {
      if (!user.value) return;
      guided.add(guideKey());
      try { localStorage.setItem(guideKey(), 'seen'); } catch { /* Shown again next visit */ }
    };
    const seenGuide = () => {
      if (guided.has(guideKey())) return true;
      try { return localStorage.getItem(guideKey()) === 'seen'; } catch { return false; }
    };
    watch(() => [user.value?.id || user.value?._id, view.value], () => {
      if (user.value && view.value === 'dashboard' && !seenGuide()) showGuide();
    }, { flush: 'post' });
    const loaders = {
      dashboard: () => { loadPortfolio(); loadNews(); loadAwards(); loadStage(); loadLessons(); },
      market: loadStocks,
      portfolio: () => { loadPortfolio(); loadOrders(); loadShorts(); },
      leaderboard: () => { loadRanks(); loadEconomy(); },
      watchlist: loadWatchlist,
      history: () => { loadHistory(); loadReasons(); },
      news: () => { loadNews(); loadCalendar(); },
      awards: () => { lessons.result = null; loadAwards(); loadLessons(); },
      bank: loadBank,
      shop: loadShop,
      admin: loadNews
    };
    const refreshView = () => { if (token.value) loaders[view.value]?.(); };
    // Also loads what the screen shows but does not itself ask for
    const retry = () => {
      if (errors.stocks && view.value !== 'market') loadStocks();
      refreshView();
    };
    const refresh = () => {
      loadStocks();
      loadPortfolio();
      loadOrders();
      loadWatchlist();
      loadAwards();
      refreshView();
    };
    const readHash = () => {
      const id = location.hash.slice(1);
      view.value = views.value.some((v) => v.id === id) ? id : 'dashboard';
    };
    const go = (id) => {
      menuOpen.value = false;
      if (location.hash === '#' + id) refreshView();
      else location.hash = id;
    };
    window.addEventListener('hashchange', () => {
      readHash();
      menuOpen.value = false;
      stage.open = false;
      note.value = null;
      refreshView();
      window.scrollTo(0, 0);
    });

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        menuOpen.value = false;
        stage.open = false;
      }
    });

    onMounted(async () => {
      api('/market/status').then((data) => {
        Object.assign(market, data);
        if (data.usdInr > 0) Currency.state.usdInr = data.usdInr;
      }).catch(report);

      if (typeof io === 'function') {
        const socket = io();
        let seen = false;
        socket.on('connect', () => {
          connected.value = true;
          // Catch up on anything missed while disconnected
          if (seen && token.value) refresh();
          seen = true;
        });
        socket.on('disconnect', () => {
          connected.value = false;
          predictions.voidAll();
        });
        socket.on('market-update', (updates) => {
          applyUpdate(updates);
          if (token.value && orders.open.length && !loading.orders) loadOrders();
        });
        socket.on('market-event', (event) => {
          news.value = [event, ...news.value].slice(0, 20);
          if (event.impact) {
            // In a story, sectors can move opposite ways: show the direction of the biggest move
            const sectors = event.moves?.length
              ? event.moves.filter((m) => (m.percent > 0) === (event.impact > 0)).map((m) => m.sector)
              : event.sectors;
            wave.value = {
              id: event._id, up: event.impact > 0,
              sectors: sectors.length ? sectors : sectorOptions.value
            };
          }
          // The floor shows headlines itself
          if (token.value && view.value !== 'dashboard') toast(`News: ${event.title}`);
        });
      }

      if (token.value) {
        try {
          user.value = await api('/auth/me');
          readHash();
          refresh();
        } catch (error) {
          report(error);
        }
      }
      booting.value = false;
    });

    return {
      token, user, booting, view, views, go, menuOpen, connected, market, loading, errors, failed, retry, toasts,
      auth, authError, submitAuth, logout, moreButton, menuSheet, viewLabel, suggested,
      setAmount, orderBy, useMax, orderEstimate, reviewPlaced, chooseSide,
      filters, stockList, shownCount, sectorOptions, quotes,
      stage, wave, stagePrices, focused, heldShares, mapStocks, mapShares, buyMax, holdMin, buyCost, sellCost, focus, loadStage, economy, centralRate,
      predictions, prediction, onPredict, lean, holdOrder,
      stageClose, openStage, guide, guideDialog, showGuide, endGuide,
      portfolio, holdings, shorts, short, shortSale, openShort, coverShort, totals, allocation, owed, verdict, confirmReset, resetAccount,
      watched, watchSymbols, watchSearch, watchMatches, addWatch, toggleWatch,
      history, loadHistory, clearHistoryFilters, reasons, REASONS, shop, buyCredits, testPay, bank, bankName, savedAt, bankAction,
      ranks, loadRanks, allRanks, awards, awardsTab, earnedCount, challenges, lessons, answerLesson, news, isRunning,
      eventForm, createEvent, endEvent,
      trade, dialog, reviewBox, selected, held, maxQuantity, estimate, tradeProblem, openTrade, loadTrade, closeTrade, tradeClosed, reviewOrder, confirmOrder,
      note, newsNote, calendar, allResults, shortThis, concentration, chartPoints, roundTripPercent,
      orders, orderText, cancelOrder, orderProblem, placeOrder,
      money, realMoney, currency: Currency.state, chooseCurrency: Currency.choose, localize: Currency.localize, signedMoney, signedPercent, trend, arrow, when
    };
  }
}).mount('#app');
