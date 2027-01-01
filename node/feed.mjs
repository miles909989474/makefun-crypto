import { instruments, items } from './api.mjs';
import { isSpot } from './strategy.mjs';

async function publicBook(instrument) {
  const url = 'https://api.exchange.coinbase.com/products/' + instrument.symbol + '/book?level=1';
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error('Spot book HTTP ' + response.status);
  const book = await response.json();
  return {
    symbol: instrument.symbol, asset_class: instrument.asset_class,
    open: instrument.tradable === true && !instrument.close_only,
    min: Number(instrument.min_qty), step: Number(instrument.qty_increment),
    bid: Number(book.bids?.[0]?.[0]), ask: Number(book.asks?.[0]?.[0]),
    depth: Math.min(Number(book.bids?.[0]?.[1]), Number(book.asks?.[0]?.[1])),
    stamp: Date.parse(book.time),
  };
}

export async function quotes(key, positions, cache) {
  if (!cache.selected || Date.now() >= cache.refresh) {
    const selected = [];
    for await (const instrument of items(instruments, key)) {
      if (isSpot(instrument) && instrument.tradable === true) selected.push(instrument);
    }
    cache.selected = selected;
    cache.refresh = Date.now() + 60000;
  }
  const held = new Set(positions.map(p => p.symbol));
  const results = await Promise.allSettled(cache.selected
    .filter(i => !i.close_only || held.has(i.symbol)).map(publicBook));
  return results.filter(r => r.status === 'fulfilled').map(r => r.value);
}
