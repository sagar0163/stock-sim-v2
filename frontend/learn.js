/* global Vue */
// Plain-language help: what terms mean, and what just happened
window.Learn = (() => {
  const { h } = Vue;

  const TERMS = {
    netWorth: ['Net worth', 'Your cash plus what all your shares would fetch if you sold them now.'],
    fee: ['Fee', 'A small charge on every buy and every sale.'],
    spread: ['Spread', 'You buy for slightly more than the shown price and sell for slightly less. The gap is a cost of trading.'],
    impact: ['Price impact', 'Buying pushes a price up and selling pushes it down. The bigger the order, the further it moves.'],
    averageCost: ['Average cost', 'What you paid for each share you hold, on average, including buying costs.'],
    sellsFor: ['Sells for', 'The money you would receive if you sold this holding now, after costs.'],
    profit: ['Profit or loss', 'What your shares would fetch now, minus what you paid. It can still change until you sell.'],
    realised: ['Realised profit or loss', 'The gain or loss locked in by shares you have already sold.'],
    comparison: ['Holding every company', 'What you would have if you had split your money equally across all companies and done nothing. Investors often compare themselves with the whole market like this.'],
    diversification: ['Spreading your money', 'Money in one company rises and falls with that company alone. Spreading it over several means one bad fall hurts less.'],
    maker: ['Market maker', 'The dealer on the other side of every trade here. It always quotes a price to buy and to sell.'],
    sector: ['Sector', 'A group of companies in the same line of business, such as Energy or Healthcare.'],
    limit: ['Limit order', 'Waits until you can buy at your price or lower, or sell at your price or higher. You control the price, but it may never happen.'],
    stop: ['Stop-loss order', 'Sells if the price falls to the level you set, to cap a loss. It sells at whatever is offered then, which can be lower if the price jumps.']
  };

  let count = 0;
  // A word with a dotted underline that opens its explanation
  const Term = {
    props: { name: { type: String, required: true } },
    setup(props, { slots }) {
      const id = `term-${++count}`;
      return () => {
        const [title, text] = TERMS[props.name];
        return h('span', [
          h('button', { type: 'button', class: 'term', popovertarget: id }, slots.default ? slots.default() : title),
          h('div', { id, class: 'popover card', popover: 'auto' }, [
            h('strong', title),
            h('p', text),
            h('button', { type: 'button', class: 'btn', popovertarget: id, popovertargetaction: 'hide' }, 'Got it')
          ])
        ]);
      };
    }
  };

  // What an order did and why it matters, as short sentences
  const tradeNote = ({ side, transaction: t, priceBefore, priceAfter, costs, averageCost, sellBack, share, money }) => {
    const buying = side === 'buy';
    const lines = [];
    if (buying) {
      const usual = (costs.spread + 2 * costs.feeRate) * 100;
      // Worked out for this order: rounding to whole cents weighs heavily on a very small one
      const lost = ((t.total - sellBack) / t.total) * 100;
      lines.push(`You paid ${money(t.total)}, including a ${money(t.fee)} fee.`);
      if (usual && lost > 0) {
        lines.push(`Selling straight back would lose about ${lost.toFixed(1)}%, so the price has to rise by about that much before you are ahead.`);
        if (lost > usual * 2) lines.push(`A larger order loses about ${usual.toFixed(1)}%. On one this small, rounding takes the rest.`);
      }
    } else {
      const each = t.total / t.quantity;
      const result = t.realizedPnl >= 0 ? `a gain of ${money(t.realizedPnl)}` : `a loss of ${money(-t.realizedPnl)}`;
      lines.push(`You received ${money(t.total)}, ${result}.`);
      if (averageCost) lines.push(`You got ${money(each)} a share after the fee, for shares that cost you ${money(averageCost)} each.`);
    }
    if (costs.spread && priceBefore && money(priceBefore) !== money(priceAfter)) {
      lines.push(`Your order moved the price from about ${money(priceBefore)} to ${money(priceAfter)}.`);
    }
    if (buying && share >= 25) {
      lines.push(`${t.symbol} is now about ${Math.round(share)}% of your money. If it fell 10%, you would lose about ${(share / 10).toFixed(1)}% of everything.`);
    }
    return { title: `${buying ? 'Bought' : 'Sold'} ${t.quantity} ${t.symbol} at ${money(t.price)}`, lines };
  };

  // What a headline did to prices
  const newsNote = (event, mode, held) => {
    const moves = event.moves?.length ? event.moves
      : event.sectors.map((sector) => ({ sector, percent: event.impact })).filter((m) => m.percent);
    if (mode !== 'simulated' || !moves.length) return 'This headline did not move any prices.';
    const said = moves.map((m) => `${m.symbol || m.sector} ${m.percent > 0 ? 'rose' : 'fell'} by up to ${Math.abs(m.percent).toFixed(2)}%`);
    const yours = held.filter((p) => moves.some((m) => (m.symbol ? m.symbol === p.symbol : m.sector === p.sector))).map((p) => p.symbol);
    return `${said.join(', ')} as this was published, before anyone could trade. Trading on it now does not catch that move.`
      + (yours.length ? ` You hold ${yours.join(', ')}.` : '');
  };

  return { Term, tradeNote, newsNote };
})();
