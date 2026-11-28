/* global Vue, io */
const { createApp, ref, reactive, computed, watch, nextTick, onMounted, h } = Vue;

const money = (value) => {
  const n = Number(value) || 0;
  const text = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 && text !== '0.00' ? '−$' : '$') + text;
};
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

const linePath = (values, width, height, pad = 2) => {
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const step = (width - pad * 2) / (values.length - 1);
  return values
    .map((v, i) => `${i ? 'L' : 'M'}${(pad + i * step).toFixed(1)},${(height - pad - ((v - min) / span) * (height - pad * 2)).toFixed(1)}`)
    .join('');
};

const SparkLine = {
  props: { values: { type: Array, default: () => [] } },
  setup: (props) => () => {
    if (props.values.length < 2) return h('svg', { class: 'spark', 'aria-hidden': 'true' });
    const direction = trend(props.values[props.values.length - 1] - props.values[0]);
    return h('svg', { class: ['spark', direction], viewBox: '0 0 120 36', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      [h('path', { d: linePath(props.values, 120, 36) })]);
  }
};

const PriceChart = {
  props: { points: { type: Array, default: () => [] } },
  setup(props) {
    const hover = ref(null);
    return () => {
      const points = props.points;
      if (points.length < 2) return h('p', { class: 'muted chart-empty' }, 'Price history will appear as the market moves.');
      const values = points.map((p) => p.price);
      const low = Math.min(...values);
      const high = Math.max(...values);
      const path = linePath(values, 600, 200, 4);
      const direction = trend(values[values.length - 1] - values[0]);
      const index = hover.value === null ? values.length - 1 : Math.min(hover.value, values.length - 1);
      const x = 4 + (index * 592) / (values.length - 1);
      const time = (p) => new Date(p.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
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
        h('svg', {
          viewBox: '0 0 600 200', preserveAspectRatio: 'none', role: 'img',
          'aria-label': `Price from ${money(values[0])} to ${money(values[values.length - 1])}`,
          onPointermove: track, onPointerdown: track, onPointerleave: () => { hover.value = null; }
        }, [
          h('path', { class: 'area', d: `${path}L596,200L4,200Z` }),
          h('path', { class: 'line', d: path }),
          hover.value === null ? null : h('line', { class: 'cursor', x1: x, x2: x, y1: 0, y2: 200 })
        ]),
        h('div', { class: 'chart-axis' }, [h('span', time(points[0])), h('span', time(points[points.length - 1]))])
      ]);
    };
  }
};

const VIEWS = [
  { id: 'dashboard', label: 'Home', icon: '⌂', primary: true },
  { id: 'market', label: 'Market', icon: '↗', primary: true },
  { id: 'portfolio', label: 'Portfolio', icon: '▦', primary: true },
  { id: 'leaderboard', label: 'Ranks', icon: '♛', primary: true },
  { id: 'watchlist', label: 'Watchlist', icon: '★' },
  { id: 'history', label: 'History', icon: '☰' },
  { id: 'news', label: 'News', icon: '✉' },
  { id: 'awards', label: 'Awards', icon: '✪' },
  { id: 'admin', label: 'Admin', icon: '⚙', admin: true }
];

createApp({
  components: { SparkLine, PriceChart },
  setup() {
    const token = ref(localStorage.getItem('token'));
    const user = ref(null);
    const booting = ref(Boolean(token.value));
    const view = ref('dashboard');
    const menuOpen = ref(false);
    const connected = ref(false);
    const market = reactive({ mode: 'simulated', sectors: [] });
    const quotes = reactive({});
    const loading = reactive({});
    const toasts = ref([]);

    // ---------- feedback and requests ----------
    let toastId = 0;
    const toast = (message, kind = 'info') => {
      const id = ++toastId;
      toasts.value.push({ id, message, kind });
      setTimeout(() => { toasts.value = toasts.value.filter((t) => t.id !== id); }, kind === 'error' ? 7000 : 4500);
    };

    const logout = () => {
      token.value = null;
      user.value = null;
      localStorage.removeItem('token');
      trade.symbol = null;
      portfolio.value = null;
      watchlist.value = [];
      history.items = [];
      awards.value = [];
      menuOpen.value = false;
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
        throw Object.assign(new Error(data.message || 'Request failed'), { status: response.status });
      }
      return data;
    };

    const report = (error) => { if (!error.silent) toast(error.message, 'error'); };
    const run = async (key, task) => {
      loading[key] = true;
      try {
        await task();
      } catch (error) {
        report(error);
      } finally {
        loading[key] = false;
      }
    };

    // ---------- sign in ----------
    const auth = reactive({ register: false, username: '', email: '', password: '', error: '', busy: false });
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
        auth.password = '';
        refresh();
      } catch (error) {
        auth.error = error.message;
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
    const gainers = computed(() => Object.values(quotes).filter((s) => s.changePercent > 0)
      .sort((a, b) => b.changePercent - a.changePercent).slice(0, 4));
    const losers = computed(() => Object.values(quotes).filter((s) => s.changePercent < 0)
      .sort((a, b) => a.changePercent - b.changePercent).slice(0, 4));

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
        if (changed && trade.symbol === update.symbol) {
          trade.history = [...trade.history, { price: update.price, timestamp: Date.now() }].slice(-360);
        }
      }
    };

    // ---------- portfolio ----------
    const portfolio = ref(null);
    const loadPortfolio = () => run('portfolio', async () => { portfolio.value = await api('/portfolio'); });

    // Values follow live prices between server loads
    const holdings = computed(() => (portfolio.value?.portfolio || []).map((item) => {
      const price = quotes[item.symbol]?.price ?? item.currentPrice;
      const value = round(price * item.quantity);
      const pnl = round(value - item.invested);
      return {
        ...item, currentPrice: price, currentValue: value, pnl,
        pnlPercent: item.invested ? (pnl / item.invested) * 100 : 0,
        dayChangePercent: quotes[item.symbol]?.changePercent ?? item.dayChangePercent
      };
    }).sort((a, b) => b.currentValue - a.currentValue));

    const totals = computed(() => {
      const data = portfolio.value;
      if (!data) return null;
      const value = round(holdings.value.reduce((sum, p) => sum + p.currentValue, data.balance));
      const startOfDay = data.totalValue - data.dailyPnL;
      const pnl = round(value - data.initialBalance);
      const daily = round(value - startOfDay);
      return {
        value, cash: data.balance, pnl, daily,
        pnlPercent: (pnl / data.initialBalance) * 100,
        dailyPercent: startOfDay ? (daily / startOfDay) * 100 : 0,
        canReset: value < data.resetThreshold,
        resetThreshold: data.resetThreshold
      };
    });

    const PALETTE = ['#38bdf8', '#a78bfa', '#fbbf24', '#34d399', '#f472b6', '#fb923c', '#94a3b8'];
    const allocation = computed(() => {
      if (!totals.value?.value) return [];
      const top = holdings.value.slice(0, 5).map((p) => ({ label: p.symbol, value: p.currentValue }));
      const rest = holdings.value.slice(5).reduce((sum, p) => sum + p.currentValue, 0);
      if (rest) top.push({ label: 'Others', value: rest });
      top.push({ label: 'Cash', value: totals.value.cash });
      return top.map((part, i) => ({
        ...part,
        color: part.label === 'Cash' ? PALETTE[6] : PALETTE[i],
        percent: (part.value / totals.value.value) * 100
      }));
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
    const loadRanks = (period = ranks.period) => run('ranks', async () => {
      ranks.period = period;
      const [board, mine] = await Promise.all([
        api('/leaderboard?period=' + period),
        api('/leaderboard/my-rank?period=' + period)
      ]);
      // Ignore a slow reply for a tab the player has already left
      if (ranks.period !== period) return;
      Object.assign(ranks, { entries: board.leaderboard, players: board.players, mine });
    });

    const awards = ref([]);
    const earnedCount = computed(() => awards.value.filter((a) => a.earnedAt).length);
    const loadAwards = (announce = false) => run('awards', async () => {
      const before = new Set(awards.value.filter((a) => a.earnedAt).map((a) => a.id));
      const known = awards.value.length > 0;
      awards.value = (await api('/account/achievements')).achievements;
      if (announce && known) {
        for (const a of awards.value) {
          if (a.earnedAt && !before.has(a.id)) toast(`${a.icon} Award earned: ${a.title}`, 'success');
        }
      }
    });

    const news = ref([]);
    const loadNews = () => run('news', async () => { news.value = await api('/market/news'); });
    const isRunning = (event) => event.active && new Date(event.endTime) > new Date();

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
    const trade = reactive({ symbol: null, side: 'buy', quantity: 1, review: null, busy: false, error: '', history: [] });
    const dialog = ref(null);
    const selected = computed(() => quotes[trade.symbol] || null);
    const held = computed(() => holdings.value.find((p) => p.symbol === trade.symbol)?.quantity || 0);
    const maxQuantity = computed(() => {
      if (!selected.value || !portfolio.value) return 0;
      return trade.side === 'sell' ? held.value : Math.floor(portfolio.value.balance / selected.value.price);
    });
    const estimate = computed(() => round((selected.value?.price || 0) * (Number(trade.quantity) || 0)));
    const tradeProblem = computed(() => {
      if (!Number.isInteger(trade.quantity) || trade.quantity < 1) return 'Enter a whole number of shares.';
      if (!portfolio.value) return '';
      if (trade.quantity > maxQuantity.value) {
        return trade.side === 'buy' ? 'Not enough cash for this order.' : `You hold ${held.value} shares.`;
      }
      return '';
    });
    watch(() => [trade.side, trade.quantity], () => { trade.review = null; trade.error = ''; });

    const openTrade = async (symbol, side = 'buy') => {
      if (!quotes[symbol]) return toast('This stock is no longer listed', 'error');
      Object.assign(trade, { symbol, side, quantity: 1, review: null, error: '', history: [] });
      await nextTick();
      if (!dialog.value.open) dialog.value.showModal();
      loadPortfolio();
      try {
        const stock = await api('/stocks/' + encodeURIComponent(symbol));
        if (trade.symbol === symbol) trade.history = stock.priceHistory;
      } catch (error) {
        report(error);
      }
    };
    const closeTrade = () => { dialog.value?.close(); trade.symbol = null; };

    // The request id stays the same for retries of one confirmed order
    const reviewOrder = () => {
      trade.review = { price: selected.value.price, requestId: newRequestId() };
      trade.error = '';
    };
    const confirmOrder = async () => {
      if (trade.busy || !trade.review) return;
      trade.busy = true;
      trade.error = '';
      const { side, symbol, quantity, review } = trade;
      try {
        const data = await api('/portfolio/' + side, { method: 'POST', body: { symbol, quantity, requestId: review.requestId } });
        user.value.balance = data.balance;
        // The player may have closed this panel and opened another while waiting
        if (trade.review === review) closeTrade();
        const t = data.transaction;
        const result = side === 'sell' ? ` (${signedMoney(t.realizedPnl)})` : '';
        toast(`${side === 'buy' ? 'Bought' : 'Sold'} ${t.quantity} ${t.symbol} at ${money(t.price)}, total ${money(t.total)}${result}`, 'success');
        await loadPortfolio();
        refreshView();
        loadAwards(true);
      } catch (error) {
        if (!error.silent) trade.error = error.message;
        // A refused order starts afresh. After a lost reply or a server fault the id is kept,
        // so that trying again cannot trade twice.
        if (error.status < 500) trade.review = null;
      } finally {
        trade.busy = false;
      }
    };

    // ---------- navigation ----------
    const views = computed(() => VIEWS.filter((v) => !v.admin || user.value?.role === 'admin'));
    const loaders = {
      dashboard: () => { loadPortfolio(); loadNews(); loadAwards(); },
      market: loadStocks,
      portfolio: loadPortfolio,
      leaderboard: () => loadRanks(),
      watchlist: loadWatchlist,
      history: () => loadHistory(),
      news: loadNews,
      awards: () => loadAwards(),
      admin: loadNews
    };
    const refreshView = () => { if (token.value) loaders[view.value]?.(); };
    const refresh = () => {
      loadStocks();
      loadPortfolio();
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
      refreshView();
      window.scrollTo(0, 0);
    });

    window.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') menuOpen.value = false;
    });

    onMounted(async () => {
      api('/market/status').then((data) => Object.assign(market, data)).catch(report);

      if (typeof io === 'function') {
        const socket = io();
        let seen = false;
        socket.on('connect', () => {
          connected.value = true;
          // Catch up on anything missed while disconnected
          if (seen && token.value) refresh();
          seen = true;
        });
        socket.on('disconnect', () => { connected.value = false; });
        socket.on('market-update', applyUpdate);
        socket.on('market-event', (event) => {
          news.value = [event, ...news.value].slice(0, 20);
          if (token.value) toast(`News: ${event.title}`);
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
      token, user, booting, view, views, go, menuOpen, connected, market, loading, toasts,
      auth, submitAuth, logout,
      filters, stockList, shownCount, sectorOptions, quotes, gainers, losers,
      portfolio, holdings, totals, allocation, confirmReset, resetAccount,
      watched, watchSymbols, watchSearch, watchMatches, addWatch, toggleWatch,
      history, loadHistory, clearHistoryFilters,
      ranks, loadRanks, awards, earnedCount, news, isRunning,
      eventForm, createEvent, endEvent,
      trade, dialog, selected, held, maxQuantity, estimate, tradeProblem, openTrade, closeTrade, reviewOrder, confirmOrder,
      money, signedMoney, signedPercent, trend, arrow, when
    };
  }
}).mount('#app');
