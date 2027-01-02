/* global Vue */
// The Floor: a live market map, a chart you can draw predictions on, and hold-to-trade buttons.
window.Floor = (() => {
  const { h, ref, reactive, watch, onMounted, onUnmounted } = Vue;

  const MAP_LIMIT = 36; // Most bubbles that stay readable
  const PREDICTION_MS = 60 * 1000;
  const PREDICTION_STEPS = 12;
  const PAST_POINTS = 70;
  const MIN_SAMPLES = 8; // A minute normally brings about twelve price updates
  const HOLD_MS = 2200;
  const TAP_MS = 250;

  const theme = () => {
    const style = getComputedStyle(document.documentElement);
    const get = (name) => style.getPropertyValue(name).trim();
    return { bg: get('--bg'), up: get('--up'), down: get('--down'), you: get('--primary'), muted: get('--muted'), line: get('--line'), text: get('--text') };
  };

  // Sizes a canvas for the screen and returns a context measured in CSS pixels
  const fit = (canvas) => {
    const ratio = window.devicePixelRatio || 1;
    const { clientWidth: width, clientHeight: height } = canvas;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const g = canvas.getContext('2d');
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, width, height);
    return { g, width, height };
  };

  const percent = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n || 0).toFixed(2) + '%';

  // Which companies the map shows: those that matter to the player, then the biggest movers
  const pickForMap = (stocks, preferred) => {
    if (stocks.length <= MAP_LIMIT) return stocks;
    const chosen = new Set(stocks.filter((s) => preferred.has(s.symbol)).slice(0, MAP_LIMIT));
    for (const stock of [...stocks].sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent))) {
      if (chosen.size >= MAP_LIMIT) break;
      chosen.add(stock);
    }
    return [...chosen].sort((a, b) => a.symbol.localeCompare(b.symbol));
  };

  // Bubble positions are kept while the player visits other screens
  const bodies = new Map();

  const FloorMap = {
    props: {
      stocks: { type: Array, required: true },
      selected: { type: String, default: null },
      shares: { type: Object, default: () => ({}) }, // symbol -> part of the player's total value
      wave: { type: Object, default: null }
    },
    // `select` chooses a company; `open` says the player asked to see it
    emits: ['select', 'open'],
    setup(props, { emit }) {
      const canvas = ref(null);
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
      let waves = [];
      let frame = null;
      let layout = '';

      watch(() => props.wave?.id, () => {
        if (props.wave) waves.push({ ...props.wave, at: performance.now() });
      });

      const draw = (time) => {
        frame = requestAnimationFrame(draw);
        if (!canvas.value?.clientWidth) return;
        const { g, width, height } = fit(canvas.value);
        const colors = theme();
        const stocks = props.stocks;
        const sectors = [...new Set(stocks.map((s) => s.sector))].sort();
        const columns = Math.max(1, Math.min(sectors.length, Math.round(Math.sqrt(sectors.length * (width / height) * 1.1))));
        const rows = Math.ceil(sectors.length / columns);
        const anchor = (sector) => {
          const i = Math.max(0, sectors.indexOf(sector));
          return [((i % columns) + 0.5) * (width / columns), (Math.floor(i / columns) + 0.5) * (height / rows)];
        };
        const unit = Math.min(1.5, Math.sqrt((width * height) / (Math.max(stocks.length, 8) * 14000)));

        // After a change of size, start everyone near their sector again
        const key = `${width}x${height}x${sectors.length}`;
        const moved = key !== layout;
        layout = key;

        const items = stocks.map((stock, i) => {
          const target = unit * (27 + Math.min(26, Math.sqrt(Math.abs(stock.changePercent)) * 9));
          let body = bodies.get(stock.symbol);
          if (!body || moved) {
            const [x, y] = anchor(stock.sector);
            body = { x: x + Math.cos(i * 2.4) * 30, y: y + Math.sin(i * 2.4) * 30, vx: 0, vy: 0, r: target };
            bodies.set(stock.symbol, body);
          }
          body.r += (target - body.r) * 0.08;
          const [ax, ay] = anchor(stock.sector);
          body.vx += (ax - body.x) * 0.004;
          body.vy += (ay - body.y) * 0.004;
          if (!calm.matches) {
            body.vx += Math.sin(time / 900 + i) * 0.015;
            body.vy += Math.cos(time / 1100 + i * 2) * 0.015;
          }
          return { stock, body };
        });

        for (let i = 0; i < items.length; i++) {
          for (let j = i + 1; j < items.length; j++) {
            const a = items[i].body;
            const b = items[j].body;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const distance = Math.hypot(dx, dy) || 1;
            const overlap = a.r + b.r + 4 - distance;
            if (overlap > 0) {
              const px = (dx / distance) * overlap * 0.06;
              const py = (dy / distance) * overlap * 0.06;
              a.vx -= px; a.vy -= py; b.vx += px; b.vy += py;
            }
          }
        }

        // Each sector's name sits above its bubbles, and other sectors' bubbles move off it
        g.font = '12px Ubuntu, system-ui, sans-serif';
        const labels = () => sectors.map((sector) => {
          const members = items.filter((item) => item.stock.sector === sector);
          return {
            sector,
            x: members.reduce((sum, item) => sum + item.body.x, 0) / members.length,
            y: Math.max(14, Math.min(...members.map((item) => item.body.y - item.body.r)) - 9),
            half: g.measureText(sector).width / 2 + 6
          };
        });
        // Calls `push` with how far, and which way, each bubble lies over another sector's name
        const offNames = (push) => {
          for (const label of labels()) {
            for (const { stock, body } of items) {
              if (stock.sector === label.sector) continue;
              const dx = body.x - Math.max(label.x - label.half, Math.min(label.x + label.half, body.x));
              const dy = body.y - Math.max(label.y - 12, Math.min(label.y + 5, body.y));
              const distance = Math.hypot(dx, dy);
              const overlap = body.r + 3 - distance;
              if (overlap > 0) push(body, distance ? (dx / distance) * overlap : 0, distance ? (dy / distance) * overlap : -overlap);
            }
          }
        };
        offNames((body, x, y) => { body.vx += x * 0.1; body.vy += y * 0.1; });

        // The frame clock can trail performance.now(), so ages are never negative
        waves = waves.filter((w) => time - w.at < 1500);
        for (const wave of waves) {
          const age = Math.max(0, time - wave.at) / 1500;
          for (const sector of wave.sectors.filter((s) => sectors.includes(s))) {
            const [x, y] = anchor(sector);
            g.beginPath();
            g.arc(x, y, age * Math.max(width, height) * 0.5, 0, Math.PI * 2);
            g.strokeStyle = wave.up ? colors.up : colors.down;
            g.lineWidth = 3;
            g.globalAlpha = 1 - age;
            if (!calm.matches) g.stroke();
            g.globalAlpha = 1;
          }
          if (!wave.pushed) {
            for (const { stock, body } of items) if (wave.sectors.includes(stock.sector) && !calm.matches) body.vy += wave.up ? -9 : 9;
            wave.pushed = true;
          }
        }

        const inside = (body) => {
          body.x = Math.max(body.r + 4, Math.min(width - body.r - 4, body.x));
          body.y = Math.max(body.r + 24, Math.min(height - body.r - 4, body.y));
        };
        for (const { body } of items) {
          body.vx *= 0.86; body.vy *= 0.86;
          body.x += body.vx; body.y += body.vy;
          inside(body);
        }
        // The pushes above are gentle. What still overlaps is moved apart, so names stay readable.
        for (let pass = 0; pass < 4; pass++) {
          offNames((body, x, y) => { body.x += x / 2; body.y += y / 2; inside(body); });
          for (let i = 0; i < items.length; i++) {
            for (let j = i + 1; j < items.length; j++) {
              const a = items[i].body;
              const b = items[j].body;
              const dx = b.x - a.x;
              const dy = b.y - a.y;
              const distance = Math.hypot(dx, dy) || 1;
              const half = (a.r + b.r + 2 - distance) / 2;
              if (half <= 0) continue;
              a.x -= (dx / distance) * half; a.y -= (dy / distance) * half;
              b.x += (dx / distance) * half; b.y += (dy / distance) * half;
              inside(a); inside(b);
            }
          }
        }

        g.textAlign = 'center';
        // Names first, so that they never cover a company's figures
        g.font = '12px Ubuntu, system-ui, sans-serif';
        g.fillStyle = colors.muted;
        for (const { sector, x, y } of labels()) g.fillText(sector, x, y);
        for (const { stock, body } of items) {
          const change = stock.changePercent || 0;
          const color = change > 0 ? colors.up : change < 0 ? colors.down : colors.muted;
          g.beginPath();
          g.arc(body.x, body.y, body.r, 0, Math.PI * 2);
          g.fillStyle = color;
          g.globalAlpha = 0.1 + Math.min(0.35, Math.abs(change) / 6);
          g.fill();
          g.globalAlpha = 1;
          g.strokeStyle = stock.symbol === props.selected ? colors.text : color;
          g.lineWidth = stock.symbol === props.selected ? 3 : 1;
          g.stroke();
          const part = props.shares[stock.symbol];
          if (part) {
            g.beginPath();
            g.arc(body.x, body.y, body.r + 5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0.04, Math.min(1, part)));
            g.strokeStyle = colors.you;
            g.lineWidth = 4;
            g.stroke();
          }
          g.fillStyle = colors.text;
          g.font = `700 ${Math.max(11, body.r * 0.42)}px Ubuntu, system-ui, sans-serif`;
          g.fillText(stock.symbol, body.x, body.y);
          g.font = `${Math.max(10, body.r * 0.3)}px ui-monospace, monospace`;
          g.fillText(percent(change), body.x, body.y + Math.max(13, body.r * 0.42));
        }
      };

      onMounted(() => { frame = requestAnimationFrame(draw); });
      onUnmounted(() => cancelAnimationFrame(frame));

      const press = (event) => {
        const hit = props.stocks.find((s) => {
          const body = bodies.get(s.symbol);
          return body && Math.hypot(body.x - event.offsetX, body.y - event.offsetY) <= body.r;
        });
        if (!hit) return;
        emit('select', hit.symbol);
        emit('open', hit.symbol);
      };
      const key = (event) => {
        if ((event.key === 'Enter' || event.key === ' ') && props.selected) {
          event.preventDefault();
          return emit('open', props.selected);
        }
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
        if (!step || !props.stocks.length) return;
        event.preventDefault();
        const at = props.stocks.findIndex((s) => s.symbol === props.selected);
        emit('select', props.stocks[(at + step + props.stocks.length) % props.stocks.length].symbol);
      };

      return () => h('canvas', {
        ref: canvas, class: 'floor-map', tabindex: 0, role: 'application',
        'aria-label': `Market map of ${props.stocks.length} companies. Use the arrow keys to choose a company and Enter to trade it. The Market screen has the same companies as a list.`,
        onClick: press, onKeydown: key
      });
    }
  };

  // The price a prediction expects at a given part (0 to 1) of its minute
  const predictedAt = (call, part) => {
    const line = [call.start, ...call.points];
    const at = Math.max(0, Math.min(1, part)) * (line.length - 1);
    const low = Math.floor(at);
    const high = Math.min(line.length - 1, low + 1);
    return line[low] + (line[high] - line[low]) * (at - low);
  };

  // 50 points matches guessing that nothing moves; closer than that earns more
  const scorePrediction = (call) => {
    if (call.actual.length < MIN_SAMPLES) return null;
    const noise = call.start * 0.00006;
    let mine = noise;
    let flat = noise;
    for (const { part, price } of call.actual) {
      mine += Math.abs(price - predictedAt(call, part)) / call.actual.length;
      flat += Math.abs(price - call.start) / call.actual.length;
    }
    return Math.round(50 + (50 * (flat - mine)) / Math.max(flat, mine));
  };

  const CallChart = {
    props: {
      history: { type: Array, required: true }, // recent prices, oldest first
      call: { type: Object, default: null },
      empty: { type: String, default: 'Price history will appear as the market moves.' } // shown while there is no chart
    },
    emits: ['predict'],
    setup(props, { emit }) {
      const canvas = ref(null);
      const zone = ref(null);
      const draft = ref(null);
      let scale = null;
      let last = null;
      let observer = null;

      const geometry = (width, height) => {
        const call = props.call;
        const past = call ? call.base : props.history.slice(-PAST_POINTS);
        // The stylesheet places the drawing area, and the chart follows it
        const split = zone.value.offsetLeft;
        const right = split + zone.value.offsetWidth;
        return {
          past, split, right,
          x: (i) => (past.length > 1 ? (i / (past.length - 1)) * split : split),
          future: (part) => split + part * (right - split),
          y: (price) => height - 8 - ((price - scale.low) / (scale.high - scale.low)) * (height - 16),
          price: (y) => scale.low + ((height - 8 - y) / (height - 16)) * (scale.high - scale.low)
        };
      };

      const draw = () => {
        if (!canvas.value?.clientWidth) return;
        const { g, width, height } = fit(canvas.value);
        const colors = theme();
        const past = props.call ? props.call.base : props.history.slice(-PAST_POINTS);
        if (past.length < 2) {
          g.fillStyle = colors.muted;
          g.font = '13px Ubuntu, system-ui, sans-serif';
          g.textAlign = 'left';
          g.fillText(props.empty, 8, 24);
          return;
        }
        const actual = props.call ? props.call.actual.map((a) => a.price) : [];
        const values = past.concat(actual, props.call ? props.call.points : []);
        const low = Math.min(...values);
        const high = Math.max(...values);
        // A window of at least 1.5% keeps small wiggles looking small
        const pad = Math.max((high - low) * 0.15, (past[past.length - 1] * 0.015 - (high - low)) / 2);
        // The scale holds still while the player draws on it
        if (!scale || (!draft.value && (low < scale.low || high > scale.high || (!props.call && high - low < (scale.high - scale.low) / 3)))) {
          scale = { low: low - pad, high: high + pad };
        }
        const shape = geometry(width, height);
        const path = (points, color, thickness, dash = []) => {
          g.beginPath();
          points.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
          g.strokeStyle = color;
          g.lineWidth = thickness;
          g.lineJoin = 'round';
          g.setLineDash(dash);
          g.stroke();
          g.setLineDash([]);
        };

        g.fillStyle = colors.you;
        g.globalAlpha = 0.07;
        g.fillRect(shape.split, 0, shape.right - shape.split, height);
        g.globalAlpha = 1;
        g.font = '11px ui-monospace, monospace';
        g.textAlign = 'left';
        for (let i = 0; i < 5; i++) {
          const price = scale.low + (scale.high - scale.low) * ((i + 0.5) / 5);
          path([[0, shape.y(price)], [shape.right, shape.y(price)]], colors.line, 1);
          g.fillStyle = colors.muted;
          g.fillText(Currency.shown(price).toFixed(Currency.shown(price) >= 10000 ? 0 : Currency.shown(price) >= 1000 ? 1 : 2), shape.right + 6, shape.y(price) + 4);
        }

        const current = actual.length ? actual[actual.length - 1] : props.history[props.history.length - 1] ?? past[past.length - 1];
        const from = past[past.length - 1];
        // Neutral, because these few minutes can go the other way from the day's figure above the chart
        const color = colors.text;
        path(past.map((price, i) => [shape.x(i), shape.y(price)]), colors.muted, 2.5);

        const points = draft.value || props.call?.points;
        if (points) {
          const start = props.call ? props.call.start : from;
          path([[shape.split, shape.y(start)]].concat(points
            .map((price, i) => (price === null ? null : [shape.future((i + 1) / points.length), shape.y(price)]))
            .filter(Boolean)), colors.you, 2.5, [6, 5]);
        } else {
          g.fillStyle = colors.you;
          g.textAlign = 'center';
          g.font = '13px Ubuntu, system-ui, sans-serif';
          g.fillText('Draw the', (shape.split + shape.right) / 2, 20);
          g.fillText('next minute', (shape.split + shape.right) / 2, 37);
        }
        if (props.call) {
          path([[shape.split, shape.y(props.call.start)]]
            .concat(props.call.actual.map((a) => [shape.future(a.part), shape.y(a.price)])), color, 2.5);
        }
        const lastPart = props.call?.actual.at(-1)?.part;
        g.beginPath();
        g.arc(lastPart ? shape.future(lastPart) : shape.split, shape.y(current), 5, 0, Math.PI * 2);
        g.fillStyle = color;
        g.fill();
      };

      watch(() => [props.history, props.call, props.call?.actual.length, draft.value, props.empty], draw, { flush: 'post' });
      const light = window.matchMedia('(prefers-color-scheme: light)');

      const sketch = (event) => {
        const box = canvas.value.getBoundingClientRect();
        const shape = geometry(box.width, box.height);
        const ratio = (event.clientX - box.left - shape.split) / (shape.right - shape.split);
        const i = Math.max(0, Math.min(PREDICTION_STEPS - 1, Math.round(ratio * PREDICTION_STEPS) - 1));
        const price = Math.max(0.01, shape.price(event.clientY - box.top));
        const points = [...draft.value];
        // Fill any steps the pointer skipped over
        if (last && last.i !== i) {
          for (let k = Math.min(i, last.i); k <= Math.max(i, last.i); k++) points[k] = last.price + ((price - last.price) * (k - last.i)) / (i - last.i);
        }
        points[i] = price;
        last = { i, price };
        draft.value = points;
      };
      const begin = (event) => {
        if (props.history.length < 2 || (props.call && props.call.score === undefined) || event.button > 0) return;
        if (props.call) return emit('predict', null);
        zone.value.setPointerCapture(event.pointerId);
        last = null;
        draft.value = Array(PREDICTION_STEPS).fill(null);
        sketch(event);
      };
      const finish = () => {
        const points = draft.value;
        if (!points) return;
        const drawn = points.map((p, i) => (p === null ? -1 : i)).filter((i) => i >= 0);
        const start = props.history[props.history.length - 1];
        draft.value = null;
        // A line that stops short of halfway is treated as a slip
        if (drawn.length < 2 || drawn[drawn.length - 1] < PREDICTION_STEPS / 2) return emit('predict', []);
        let previous = start;
        let from = -1;
        for (const i of drawn) {
          for (let k = from + 1; k < i; k++) points[k] = previous + ((points[i] - previous) * (k - from)) / (i - from);
          previous = points[i];
          from = i;
        }
        points.fill(previous, from + 1);
        emit('predict', points);
      };

      onMounted(() => {
        observer = new ResizeObserver(() => { scale = null; draw(); });
        observer.observe(canvas.value);
        light.addEventListener('change', draw);
      });
      onUnmounted(() => { observer?.disconnect(); light.removeEventListener('change', draw); });

      return () => h('div', { class: 'call-chart' }, [
        h('canvas', { ref: canvas, role: 'img', 'aria-label': 'Recent prices, with room on the right for your prediction' }),
        h('div', {
          ref: zone, class: 'draw-zone', 'aria-hidden': 'true',
          onPointerdown: begin,
          onPointermove: (event) => { if (draft.value) sketch(event); },
          onPointerup: finish,
          onPointercancel: () => { draft.value = null; }
        })
      ]);
    }
  };

  // Hold to size an order, let go to place it, slide away to cancel.
  // A short press (or a screen reader's click) asks for the exact-amount form instead.
  const HoldButton = {
    props: {
      side: { type: String, required: true },
      symbol: { type: String, required: true },
      max: { type: Number, required: true },
      min: { type: Number, default: 0.001 }, // where the amount starts; never more than max
      // What an order for a number of shares comes to, fee included
      cost: { type: Function, required: true },
      // Why trading is not possible at all just now
      blocked: { type: String, default: '' },
      worth: { type: Number, default: 0 }, // everything the player has, to say how much of it this is
      disabled: Boolean
    },
    emits: ['order', 'exact'],
    setup(props, { emit }) {
      const progress = ref(0);
      const amount = ref(0);
      const holding = ref(false);
      let started = 0;
      let frame = null;
      let pressed = false;

      const step = () => {
        progress.value = Math.min(1, (performance.now() - started) / HOLD_MS);
        const least = Math.min(props.max, Math.max(0.001, props.min));
        amount.value = Math.min(props.max, Math.floor((least + (props.max - least) * progress.value ** 1.7) * 1000 + 1e-6) / 1000);
        frame = requestAnimationFrame(step);
      };
      const cancel = () => {
        cancelAnimationFrame(frame);
        holding.value = false;
        progress.value = 0;
      };
      const start = () => {
        if (holding.value || props.disabled || props.max < 0.001) return;
        holding.value = true;
        started = performance.now();
        step();
      };
      const release = () => {
        if (!holding.value) return;
        const short = performance.now() - started < TAP_MS;
        const quantity = Math.min(amount.value, props.max);
        cancel();
        if (short) emit('exact', props.side);
        else if (quantity >= 0.001) {
          navigator.vibrate?.(25);
          emit('order', { side: props.side, symbol: props.symbol, quantity });
        }
      };
      watch([() => props.symbol, () => props.disabled], cancel);
      onMounted(() => document.addEventListener('visibilitychange', cancel));
      onUnmounted(() => { cancel(); document.removeEventListener('visibilitychange', cancel); });

      const { money } = Currency;
      return () => {
        const verb = props.side === 'buy' ? 'buy' : 'sell';
        const idle = props.blocked || (props.max < 0.001
          ? (verb === 'buy' ? 'not enough cash' : 'you own none')
          : (verb === 'buy' ? `up to ${props.max} shares` : `you own ${props.max}`));
        return h('button', {
          type: 'button', class: ['hold', verb], disabled: props.disabled || props.max < 0.001,
          'aria-description': 'Hold to choose the amount and let go to trade. Press briefly to type an exact amount.',
          onPointerdown: (event) => {
            if (event.button !== 0) return;
            pressed = true;
            event.currentTarget.setPointerCapture(event.pointerId);
            start();
          },
          onPointermove: (event) => {
            if (!holding.value) return;
            const box = event.currentTarget.getBoundingClientRect();
            const away = event.clientX < box.left - 30 || event.clientX > box.right + 30
              || event.clientY < box.top - 30 || event.clientY > box.bottom + 30;
            if (away) cancel();
          },
          onPointerup: release,
          onPointercancel: cancel,
          onBlur: cancel,
          onContextmenu: (event) => event.preventDefault(),
          onKeydown: (event) => {
            if (event.key === 'Escape') return cancel();
            if (event.key !== ' ' && event.key !== 'Enter') return;
            event.preventDefault();
            if (!event.repeat) start();
          },
          onKeyup: (event) => {
            if (event.key !== ' ' && event.key !== 'Enter') return;
            event.preventDefault();
            release();
          },
          // Only clicks with no pointer behind them, such as from assistive technology
          onClick: () => {
            if (!pressed) emit('exact', props.side);
            pressed = false;
          }
        }, [
          h('i', { style: { transform: `scaleX(${progress.value})` } }),
          h('span', holding.value ? `${amount.value} shares` : `Hold to ${verb}`),
          h('small', holding.value ? `${money(props.cost(amount.value))} · let go to ${verb}` : idle),
          // Said while the amount can still be changed, not only after the order
          holding.value && props.side === 'buy' && props.worth && props.cost(amount.value) >= props.worth * 0.25
            ? h('small', { class: 'warn-text' }, `${Math.min(100, Math.round((props.cost(amount.value) / props.worth) * 100))}% of your money in one company`)
            : null
        ]);
      };
    }
  };

  // One-minute predictions, one per company. They earn points only, and the tally stays on this device.
  const usePredictions = (userId, onScored) => {
    const calls = reactive({});
    const tally = reactive({ count: 0, total: 0 });
    const now = ref(Date.now());
    const storageKey = () => `floor-predictions:${userId()}`;

    watch(userId, (id) => {
      for (const symbol of Object.keys(calls)) delete calls[symbol];
      Object.assign(tally, { count: 0, total: 0 });
      if (!id) return;
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey()));
        if (Number.isFinite(saved?.count) && Number.isFinite(saved?.total)) Object.assign(tally, saved);
      } catch { /* A damaged or blocked store starts again from nothing */ }
    });

    const running = (call) => Boolean(call) && call.score === undefined;
    const start = (symbol, history, points) => {
      if (history.length < 2 || running(calls[symbol])) return;
      calls[symbol] = {
        symbol, points, base: history.slice(-PAST_POINTS), start: history[history.length - 1],
        startedAt: Date.now(), actual: [], score: undefined
      };
      now.value = Date.now();
    };
    // A straight call up or down, for players who cannot or would rather not draw
    const lean = (symbol, history, direction) => {
      const from = history[history.length - 1];
      start(symbol, history, Array.from({ length: PREDICTION_STEPS },
        (_, i) => from * (1 + (direction * 0.001 * (i + 1)) / PREDICTION_STEPS)));
    };
    const record = (symbol, price) => {
      const call = calls[symbol];
      if (!running(call)) return;
      const part = (Date.now() - call.startedAt) / PREDICTION_MS;
      if (part <= 1) call.actual.push({ part, price });
    };
    // Prices missed while disconnected cannot be scored fairly
    const voidAll = () => {
      for (const call of Object.values(calls)) if (running(call)) call.score = null;
    };
    const dismiss = (symbol) => { if (!running(calls[symbol])) delete calls[symbol]; };
    const secondsLeft = (call) => Math.max(0, Math.ceil((call.startedAt + PREDICTION_MS - now.value) / 1000));

    const timer = setInterval(() => {
      const open = Object.values(calls).filter(running);
      if (!open.length) return;
      now.value = Date.now();
      for (const call of open) {
        if (now.value < call.startedAt + PREDICTION_MS) continue;
        call.score = scorePrediction(call);
        if (call.score === null) continue;
        tally.count += 1;
        tally.total += call.score;
        try {
          localStorage.setItem(storageKey(), JSON.stringify(tally));
        } catch { /* The score still counts until the page is closed */ }
        onScored(call);
      }
    }, 500);
    onUnmounted(() => clearInterval(timer));

    return { calls, tally, start, lean, record, voidAll, dismiss, secondsLeft };
  };

  return { FloorMap, CallChart, HoldButton, pickForMap, usePredictions };
})();
