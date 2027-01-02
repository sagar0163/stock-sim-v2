const db = require('../db');
const User = require('../models/User');
const Stock = require('../models/Stock');
const Account = require('../models/Account');
const Transaction = require('../models/Transaction');
const ledger = require('./ledger');
const pricing = require('./pricing');
const marketData = require('./marketDataService');
const economy = require('./economyService');
const { ECONOMY, STARTING_BALANCE, NEW_PLAYER_TRADES } = require('../config/game');
const { exclusive } = require('../utils/queue');
const { HttpError } = require('../utils/errors');
const { roundMoney, toCents, fromCents } = require('../utils/money');
const { roundShares } = require('../utils/shares');

const dollars = (amount) => `$${amount.toLocaleString('en-US')}`;

// Why this order cannot be placed, or the terms on which it can
const review = (user, stock, side, quantity, forced = false) => {
  if (!pricing.isListed(stock)) throw new HttpError(503, 'This stock is not open for trading yet');
  if (pricing.isHalted(stock)) {
    throw new HttpError(409, `${stock.symbol} reached today's price limit, so trading in it stops until tomorrow`);
  }
  const holding = user.portfolio.find((p) => p.symbol === stock.symbol);
  if (side === 'buy' && user.shorts?.some((s) => s.symbol === stock.symbol)) {
    throw new HttpError(400, `You have sold ${stock.symbol} short. Buy it back from your short positions first.`);
  }
  if (side === 'sell' && !(roundShares(holding?.quantity || 0) >= quantity)) throw new HttpError(400, 'Insufficient shares');
  // Shares pledged to a loan are sold only by the bank
  const pledged = !forced && user.loan?.symbol === stock.symbol ? user.loan.quantity : 0;
  if (side === 'sell' && pledged && quantity > roundShares(holding.quantity - pledged)) {
    throw new HttpError(400, `${pledged} of your ${stock.symbol} shares are pledged to your loan. Repay it to sell them.`);
  }

  // A debt with nothing left behind it is paid before anything new is bought
  if (side === 'buy' && user.loan?.bank && !user.portfolio.some((p) => p.symbol === user.loan.symbol)) {
    throw new HttpError(400, 'Repay your loan before buying more: the shares behind it are gone');
  }

  const terms = pricing.quote(stock, side, quantity);
  // A leftover worth under a cent can still be cleared away, or it could never be got rid of
  if (terms.gross < 1 && !(side === 'sell' && quantity === roundShares(holding.quantity))) {
    throw new HttpError(400, 'This order is worth less than one cent. Try more shares.');
  }
  if (side === 'buy') {
    if (user.cash < terms.total) throw new HttpError(400, 'Insufficient funds');
    if (!pricing.isLive()) {
      if ((holding?.cost || 0) + terms.total > toCents(ECONOMY.positionLimit)) {
        throw new HttpError(400, `You can put at most ${dollars(ECONOMY.positionLimit)} into one company`);
      }
      if (roundShares(stock.makerShares) < quantity) throw new HttpError(400, 'Not enough shares are for sale');
    }
  }
  if (!pricing.isLive()) {
    const { upper, lower } = pricing.limits(pricing.openOf(stock));
    const after = pricing.priceOf(terms.midAfter);
    if (side === 'buy' ? after > upper : after < lower) {
      throw new HttpError(409, `This order would move ${stock.symbol} past today's price limit. Try fewer shares.`);
    }
  }
  return terms;
};

// A new player who has started trading brings their starting money with them: it is created in
// the bank's vault, so that more players do not drain it. Happens once for each account.
const fundNewPlayer = async (user) => {
  if (!user.moneyDue) return;
  // The order being saved is not counted yet
  const made = await tradesMade(user._id);
  if (made + 1 < NEW_PLAYER_TRADES) return;
  const cents = toCents(STARTING_BALANCE);
  await ledger.post({
    kind: 'supply',
    userId: user._id,
    postings: [{ account: 'supply', cents: -cents }, { account: 'bank', cents }]
  });
  user.moneyDue = undefined;
};

// Makes sure the market maker has what an order needs from it
const supplyMaker = async (stock, side, quantity, terms) => {
  const { symbol } = stock;
  const buying = side === 'buy';
  const maker = await Account.get('maker');
  // Real prices have no supply limit, so the treasury issues any shares that are missing
  if (buying && stock.makerShares < quantity) {
    const shares = roundShares(quantity - stock.makerShares);
    await ledger.post({
      kind: 'topup',
      postings: [{ account: 'treasury', symbol, shares: -shares }, { account: 'maker', symbol, shares }]
    });
    stock.makerShares = roundShares(stock.makerShares + shares);
    stock.issued = roundShares(stock.issued + shares);
  }
  // A player's sale is never refused because the market maker is short of cash
  if (!buying && (maker?.cents || 0) < terms.gross) {
    const cents = terms.gross - (maker?.cents || 0);
    await ledger.post({
      kind: 'topup',
      postings: [{ account: 'bank', cents: -cents }, { account: 'maker', cents }]
    });
  }
};

// The order moves the price
const movePrice = async (stock, side, quantity, terms) => {
  const direction = side === 'buy' ? 1 : -1;
  const after = { ...stock, makerShares: roundShares(stock.makerShares - direction * quantity) };
  const date = pricing.dayKey();
  if (pricing.isLive()) {
    // The real price stays put; the reference price absorbs the change in shares sold
    await Stock.updateById(stock._id, { price: stock.price, ref: pricing.refFor(stock.price, stock.k, pricing.netSold(after)) });
  } else {
    const price = pricing.priceOf(terms.midAfter);
    const dayOpen = pricing.openOf(stock, date);
    const change = roundMoney(price - dayOpen);
    await Stock.updateById(stock._id, {
      price,
      previousPrice: stock.price,
      dayOpen,
      dayDate: date,
      change,
      changePercent: roundMoney((change / dayOpen) * 100),
      lastUpdated: new Date()
    });
  }
};

// Moves the money and shares of one reviewed order. Changes the user object, which the
// caller saves in the same database transaction; returns the transaction record.
const fill = async ({ user, stock, side, quantity, terms, requestId, reason }) => {
  const { symbol, name } = stock;
  const player = String(user._id);
  const buying = side === 'buy';
  const direction = buying ? 1 : -1;
  const holding = user.portfolio.find((p) => p.symbol === symbol);
  const record = { type: side, total: fromCents(terms.total), fee: fromCents(terms.fee) };

  await supplyMaker(stock, side, quantity, terms);

  user.cash -= direction * terms.total;
  if (buying) {
    if (holding) {
      holding.quantity = roundShares(holding.quantity + quantity);
      holding.cost += terms.total;
    } else {
      user.portfolio.push({ symbol, name, quantity, cost: terms.total });
    }
  } else {
    const cost = Math.round((holding.cost * quantity) / holding.quantity);
    record.realizedPnl = fromCents(terms.total - cost);
    holding.quantity = roundShares(holding.quantity - quantity);
    holding.cost -= cost;
    if (holding.quantity <= 0) user.portfolio = user.portfolio.filter((p) => p.symbol !== symbol);
  }

  await ledger.post({
    kind: 'trade',
    userId: user._id,
    requestId,
    postings: [
      { account: player, cents: -direction * terms.total, symbol, shares: direction * quantity },
      { account: 'maker', cents: direction * terms.gross, symbol, shares: -direction * quantity },
      { account: 'bank', cents: terms.fee }
    ]
  });
  if (terms.fee) await addFees(terms.fee);

  await movePrice(stock, side, quantity, terms);

  return {
    ...record,
    requestId,
    reason: buying ? reason : undefined,
    userId: user._id,
    symbol,
    name,
    quantity,
    price: roundMoney(fromCents(terms.gross) / quantity),
    balanceAfter: fromCents(user.cash)
  };
};

const addFees = (cents) => db.query("UPDATE accounts SET fees = fees + $1 WHERE id = 'bank'", [cents]);

// Purchases and sales a player has made
const tradesMade = (userId) => Transaction.count("user_id = $1 AND type IN ('buy', 'sell')", [userId]);

const findRequest = (userId, requestId) => Transaction.findOne('user_id = $1 AND request_id = $2', [userId, requestId]);

const loadStock = async (symbol) => {
  const stock = await Stock.findOne('symbol = $1', [symbol], { fields: Stock.withoutHistory });
  if (!stock) throw new HttpError(404, 'Stock not found');
  return stock;
};

const replay = (transaction, order) => {
  if (transaction.symbol !== order.symbol || transaction.type !== order.side || transaction.quantity !== order.quantity) {
    throw new HttpError(409, 'This request id was already used for a different order');
  }
  return { transaction, balance: transaction.balanceAfter, replayed: true };
};

// Saves the cash, shares, price, ledger entry and history of one order together, or none
// of them. The database may ask for the whole transaction again after a conflict, so it only
// changes what it loads itself: no responses, events or other side effects.
//
// order: { symbol, side, quantity, requestId, worstTotal, accept, onFill }
// accept(terms) can refuse the price of a waiting order; onFill(transaction) saves
// something else together with the trade.
// worstTotal is the most a buyer will pay, or the least a seller will accept, in dollars.
const executeTrade = async (userId, order) => {
  // Asked for before joining the queue, which must not wait for the network
  let quote = null;
  // A repeat of a finished order needs no price
  if (pricing.isLive() && !(order.requestId && await findRequest(userId, order.requestId))) {
    quote = await marketData.freshQuote(order.symbol);
    if (!quote) {
      throw new HttpError(503, `There is no current price for ${order.symbol}. The exchange may be closed. Try again later.`);
    }
  }
  return trade(userId, order, quote);
};

const trade = (userId, order, quote) => exclusive(async () => {
  const { symbol, side, quantity, requestId, reason, worstTotal, accept, onFill, forced } = order;
  let result;

  const attempt = () => db.transaction(async () => {
    if (requestId) {
      const earlier = await findRequest(userId, requestId);
      if (earlier) {
        result = replay(earlier, order);
        return;
      }
    }

    economy.assertSound();
    const user = await User.findById(userId);
    if (!user) throw new HttpError(404, 'User not found');
    const stock = await loadStock(symbol);
    if (quote) stock.price = roundMoney(quote.price);

    const terms = review(user, stock, side, quantity, forced);
    if (accept && !accept(terms)) throw new HttpError(409, 'The price is not good enough for this order');
    if (worstTotal !== undefined) {
      const worst = toCents(worstTotal);
      if (side === 'buy' ? terms.total > worst : terms.total < worst) {
        throw new HttpError(409, `The price moved. This order now comes to ${dollars(fromCents(terms.total))}.`);
      }
    }
    const record = await fill({ user, stock, side, quantity, terms, requestId, reason });

    await fundNewPlayer(user);
    await User.save(user);
    const transaction = await Transaction.insert(record);
    if (onFill) await onFill(transaction);

    result = { transaction, balance: fromCents(user.cash), replayed: false };
  });

  try {
    await attempt();
  } catch (error) {
    // Two copies of one request arrived together and the other one won
    if (error.code !== '23505' || !requestId) throw error;
    await attempt();
  }

  return result;
});

module.exports = { executeTrade, review, fill, loadStock, supplyMaker, movePrice, addFees, tradesMade, findRequest };
