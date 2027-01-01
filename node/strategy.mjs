export const start = Date.parse('2026-12-28T21:54:00Z');
export const end = Date.parse('2027-01-04T21:54:00Z');
const minute = 60000;
const hour = 60 * minute;

export function initial() {
  return { peak: 0, seq: 0, fills: 0, history: {}, cooldown: {}, pending: null };
}

export function tag(commit, n) {
  if (!/^[0-9a-f]{8}$/.test(commit) || !Number.isSafeInteger(n) || n <= 0) throw Error('Invalid commit8 or sequence');
  return `mf1.${commit}.${n}`;
}

function numeric(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim()) return Number(value);
  return NaN;
}

const symbols = new Set(['BTC-USD', 'ETH-USD', 'SOL-USD', 'LTC-USD', 'LINK-USD', 'AVAX-USD']);
export const isSpot = item => item?.asset_class === 'crypto' && symbols.has(item.symbol);

function portfolio(positions) {
  const held = new Map();
  for (const position of positions) {
    const qty = numeric(position?.qty);
    if (!isSpot(position) || held.has(position.symbol) || !Number.isFinite(qty) || qty <= 0 ||
        !(numeric(position.avg_cost) > 0) || !Number.isFinite(numeric(position.avg_cost))) {
      throw Error('Unexpected position');
    }
    held.set(position.symbol, position);
  }
  return held;
}

function latestBooks(quotes, now) {
  const books = new Map();
  for (const q of quotes) {
    if (!isSpot(q) || ![q.bid, q.ask, q.stamp].every(Number.isFinite)) continue;
    if (q.bid <= 0 || q.bid > q.ask || Math.abs(now - q.stamp) >= 120000) continue;
    if (!books.has(q.symbol) || books.get(q.symbol).stamp < q.stamp) books.set(q.symbol, q);
  }
  return books;
}

function momentum(history, q, now) {
  const series = history[q.symbol] ??= [];
  const last = series.at(-1);
  if (last && (now - last.time > 150000 || q.stamp - last.stamp > 150000)) series.length = 0;
  series.push({ time: now, stamp: q.stamp, mid: (q.bid + q.ask) / 2 });
  if (series.length > 3) series.shift();
  return series.length === 3 ? series[2].mid / series[0].mid - 1 : null;
}

function orderQuantity(book, budget, price, availableQty = Infinity) {
  const { depth, step, min } = book;
  if (![depth, step, min, budget].every(value => Number.isFinite(value) && value > 0)) return;
  const cap = Math.min(budget / price, depth, availableQty);
  if (cap < min) return;

  // Compute in the same eight decimal places that we send to the venue.
  const scale = 100_000_000;
  const increment = Math.round(step * scale);
  const rounded = Math.round(cap * scale);
  const available = rounded / scale <= cap ? rounded : rounded - 1;
  if (!Number.isSafeInteger(available) || !Number.isSafeInteger(increment) ||
      increment === 0 || increment / scale !== step) return;
  const units = available - available % increment;
  const qty = units / scale;
  if (qty < min || qty > cap) return;
  return qty.toFixed(8).replace(/\.?0+$/, '');
}

function exitReason(now, drawdown, book, position, trend) {
  if (drawdown >= 0.02) return 'drawdown';
  if (now >= end - hour) return 'time exit';
  const cost = numeric(position.avg_cost);
  if (Number.isFinite(cost) && cost > 0) {
    const change = book.bid / cost - 1;
    if (change <= -0.004) return 'stop';
    if (change >= 0.006) return 'take profit';
  }
  if (trend !== null && trend <= -0.001) return 'reversal';
}

function command(book, side, qty, reason) {
  return { reason, order: {
    asset_class: 'crypto', symbol: book.symbol, side, qty, type: 'limit', time_in_force: 'ioc',
    limit_price: String(side === 'buy' ? book.ask : book.bid),
  } };
}

// One instruction per account snapshot. Exits take priority over every new entry.
export function plan(state, now, account, positions, quotes) {
  if (!Number.isFinite(now) || now < start || now >= end || state.pending) return;
  const equity = numeric(account?.equity);
  const cash = numeric(account?.cash);
  if (!Number.isFinite(equity) || equity <= 0 || !Number.isFinite(cash)) {
    throw Error('Invalid equity or cash');
  }
  const held = portfolio(positions);
  const books = latestBooks(quotes, now);
  state.peak = Math.max(state.peak, equity);
  const drawdown = (state.peak - equity) / state.peak;
  const budget = Math.min(equity * 0.04, cash);
  const allowEntry = held.size < 6 && budget > 0 && drawdown < 0.01 && now < end - hour;

  let exit;
  let best;
  for (const q of books.values()) {
    const last = state.history[q.symbol]?.at(-1);
    if (last && q.stamp < last.stamp) continue;
    // A new account snapshot can require a risk exit even on an unchanged book.
    const repeated = last?.stamp === q.stamp;
    const trend = repeated ? null : momentum(state.history, q, now);
    const pos = held.get(q.symbol);
    if (pos) {
      const reason = exitReason(now, drawdown, q, pos, trend);
      if (reason && !exit) {
        const qty = orderQuantity(q, equity * 0.05, q.bid, numeric(pos.qty));
        if (qty) exit = command(q, 'sell', qty, reason);
      }
      continue;
    }
    if (!allowEntry || repeated || q.open !== true || now < state.cooldown[q.symbol]) continue;
    const spread = (q.ask - q.bid) / q.bid;
    if (spread > 0.0025 || trend === null || trend < 0.0003) continue;
    const qty = orderQuantity(q, budget, q.ask);
    const score = trend - spread;
    if (qty && (!best || score > best.score)) best = { ...command(q, 'buy', qty, 'momentum'), score };
  }
  return exit ?? best;
}

export function reserve(state, order, commit, now) {
  if (state.pending) throw Error('Pending order requires reconciliation');
  if (!isSpot(order)) throw Error('Unexpected instrument');
  const sequence = state.seq + 1;
  const client_order_id = tag(commit, sequence);
  state.seq = sequence;
  state.pending = { ...order, client_order_id };
  state.cooldown[order.symbol] = now + 2 * minute;
  return state.pending;
}

export function reconcile(state, order) {
  if (!state.pending || order?.client_order_id !== state.pending.client_order_id) throw Error('Order mismatch');
  if (!['filled', 'cancelled', 'rejected', 'expired'].includes(order.status)) return;
  if (Number(order.filled_qty) > 0) state.fills++;
  state.pending = null;
}
