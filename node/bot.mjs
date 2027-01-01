import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { api, credentials, items, root } from './api.mjs';
import { accountId, validate } from './bind.mjs';
import { quotes } from './feed.mjs';
import { end, initial, isSpot, plan, reconcile, reserve, start, tag } from './strategy.mjs';

const live = process.env.LIVE === '1';
const once = process.env.ONCE === '1';
const commit = process.env.RACE_COMMIT8?.toLowerCase();
const lock = new URL('.predicted-lock/', root);
const file = new URL('.predicted-state.json', root);

export function save(state, target = file) {
  const tmp = new URL('.predicted-state.tmp-' + randomUUID(), target);
  try {
    writeFileSync(tmp, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(tmp, target);
  } catch (cause) {
    if (cause.code !== 'EEXIST') {
      try { unlinkSync(tmp); } catch { /* Preserve the original failure. */ }
    }
    throw Object.assign(Error('Cannot persist trading state', { cause }), { code: 'ESTATE' });
  }
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function restore(agent, bindId, target = file) {
  let state;
  try {
    state = JSON.parse(readFileSync(target, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { ...initial(), agent, bindId };
    throw error;
  }
  if (state?.agent !== agent || state.bindId !== bindId) throw Error('State belongs to another agent or binding');
  if (!Number.isSafeInteger(state.seq) || state.seq < 0 ||
      !Number.isSafeInteger(state.fills) || state.fills < 0 || state.fills > state.seq ||
      !Number.isFinite(state.peak) || state.peak < 0 ||
      !record(state.cooldown) || !Object.values(state.cooldown).every(Number.isFinite) ||
      !record(state.history) || !Object.values(state.history).every(series =>
        Array.isArray(series) && series.length <= 12 && series.every(p =>
          [p?.stamp, p?.time, p?.mid].every(Number.isFinite)))) {
    throw Error('Invalid trading state');
  }
  if (state.pending !== null) {
    const pending = state.pending;
    const match = /^mf1\.([a-f0-9]{8})\.\d+$/.exec(pending?.client_order_id);
    if (!match || pending.client_order_id !== tag(match[1], state.seq) ||
        !isSpot(pending) ||
        !['buy', 'sell'].includes(pending.side) || !(quantity(pending.qty) > 0)) {
      throw Error('Invalid pending order');
    }
  }
  return state;
}

function quantity(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return NaN;
  return Number.isFinite(Number(value)) ? Number(value) : NaN;
}

export async function snapshot(agent, bindId, request = api) {
  const key = agent.api_key;
  const [positions, account, open] = await Promise.all([
    Array.fromAsync(items('/v1/positions', key, request)),
    request('/v1/account', key),
    Array.fromAsync(items('/v1/orders?status=open', key, request)),
  ]);
  if (account?.agent_id !== agent.agent_id || open.length > 1 ||
      open.some(o => !bindId || o?.client_order_id !== bindId || quantity(o.filled_qty) !== 0)) {
    throw Error('Check account or outstanding orders');
  }
  return { positions, account };
}

function confirm(state, order, persist) {
  const pending = state.pending;
  const filled = quantity(order?.filled_qty);
  if (!(filled >= 0 && filled <= quantity(pending.qty)) ||
      (order.status === 'filled' && filled !== quantity(pending.qty)) ||
      (order.agent_id !== undefined && order.agent_id !== state.agent) ||
      (order.symbol !== undefined && order.symbol !== pending.symbol) ||
      (order.side !== undefined && order.side !== pending.side)) throw Error('Invalid order response');
  const updated = { ...state };
  reconcile(updated, order);
  persist(updated);
  Object.assign(state, updated);
}

export async function tick(state, agent, cache, {
  request = api, prices = quotes, now = Date.now, persist = live ? save : null, revision = commit,
} = {}) {
  const key = agent.api_key;
  if (state.pending) {
    const path = '/v1/orders?client_order_id=' + encodeURIComponent(state.pending.client_order_id);
    const orders = await Array.fromAsync(items(path, key, request));
    if (orders.length !== 1) throw Error('Unconfirmed order, check venue before resuming');
    confirm(state, orders[0], persist);
    if (state.pending) return;
  }
  const { positions, account } = await snapshot(agent, state.bindId, request);
  const books = await prices(key, positions, cache);
  const time = now();
  if (time >= end || !(Math.abs(time - Date.parse(account.as_of)) <= 90000)) throw Error('Expired snapshot');
  const next = plan(state, time, account, positions, books);
  console.log(new Date().toISOString(), { equity: account.equity, positions: positions.length,
    books: books.length, confirmedOrdersWithFills: state.fills, target: 10 });
  if (!persist || !next) {
    if (next) console.log('Simulation', next);
    persist?.(state);
    return;
  }
  const reserved = { ...state, cooldown: { ...state.cooldown } };
  const orderRequest = reserve(reserved, next.order, revision, now());
  // Persist before sending. On an ambiguous timeout only look up this id, never duplicate it.
  persist(reserved);
  if (now() >= end) {
    persist(state);
    throw Error('Trading window closed before submission');
  }
  Object.assign(state, reserved);
  console.log(next.reason, orderRequest);
  const { order } = await request('/v1/orders', key, 'POST', orderRequest);
  confirm(state, order, persist);
  console.log(order.status, order.filled_qty);
}

async function main() {
  if (!existsSync(new URL('.predicted-secret.json', root))) throw Error('Run node node/setup.mjs first');
  const agent = credentials();
  const cache = { refresh: 0 };
  let state = initial();
  {
    const receipt = JSON.parse(readFileSync(new URL('PREDICTED.json', root), 'utf8'));
    if (live || receipt.handle !== '<your-agent-handle>') {
      validate(receipt, agent, accountId());
      state.bindId = receipt.order.client_order_id;
    }
  }
  if (live) {
    tag(commit, 1);
    mkdirSync(lock);
    process.on('exit', () => rmdirSync(lock));
    state = restore(agent.agent_id, state.bindId);
  }
  console.log(live ? 'LIVE paper trading' : 'Read only', agent.handle);
  while (Date.now() >= start && Date.now() < end) {
    try {
      await tick(state, agent, cache);
    } catch (error) {
      console.error(new Date().toISOString(), error.message);
      if (once || error.code?.startsWith('E')) throw error;
    }
    if (once) break;
    await pause(60000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
